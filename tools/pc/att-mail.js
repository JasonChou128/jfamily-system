// ══════════════════════════════════════════════
// J Family v2.12 — 差勤寄信與自動處理（24 小時 PC，每 5 分鐘由 run-att.bat 執行）
// 1. 寄出 att/outbox 佇列：請假通知（附個人年度假卡）、待核准、退回協商、取消、加班單
// 2. 事前假單逾時（att/pending 的 autoAt 已到）→ 標記「主管未核」、同步休假登記、寄出通知
// 3. 每月 25 日 08:00 提醒主管確認上一期加班；27 日 08:00 自動把加班單寄給管理部（1 月期附上一年度特休結算，並寄個人結算通知；v2.17.0 起差勤年度為曆年）
// 4. 11/1、12/1 08:00 寄特休與補休餘額提醒給每位同仁（副本主管）
// 需要：att-core.mjs、att-xlsx.mjs（與網站 js/att-core.js、js/att-xlsx.js 內容相同）、digest.config.json 的 SMTP 設定
// 用法：node att-mail.js [--dry]   --dry 只列出要做的事，不寄信、不寫資料庫
// 執行紀錄：att-mail.log；本機狀態：att-mail.state.json
// ══════════════════════════════════════════════
const fs = require('fs'), path = require('path');
const admin = require('firebase-admin'), nodemailer = require('nodemailer'), ExcelJS = require('exceljs');
const D = __dirname, DRY = process.argv.includes('--dry');
const log = m => { const line = `[${new Date().toLocaleString('zh-TW', { hour12: false })}] ${DRY ? '（dry）' : ''}${m}`; console.log(line); try { fs.appendFileSync(path.join(D, 'att-mail.log'), line + '\n'); } catch {} };
const STATE_F = path.join(D, 'att-mail.state.json');
const state = (() => { try { return JSON.parse(fs.readFileSync(STATE_F, 'utf8')); } catch { return {}; } })();
const saveState = () => { if (!DRY) fs.writeFileSync(STATE_F, JSON.stringify(state, null, 1)); };

async function main() {
  const A = await import('file:///' + path.join(D, 'att-core.mjs').replace(/\\/g, '/'));
  const XL = await import('file:///' + path.join(D, 'att-xlsx.mjs').replace(/\\/g, '/'));
  const now = new Date(), today = A.dstr(now), hour = now.getHours();
  // 先判斷這次有沒有排程工作，沒有就只讀佇列與待核准索引（省流量）
  const ck = A.cycleOf(A.addDays(today, -3)).key;                 // 25～27 日時，剛結束的那一期
  const due = {
    remind25: now.getDate() >= 25 && hour >= 8 && today > A.cycleByKey(ck).to && !state['r25_' + ck],
    send27: now.getDate() >= 27 && hour >= 8 && today > A.cycleByKey(ck).to && !state['s27_' + ck] && ck >= A.cycleOf(A.OT_START).key,
    bal: ['11-01', '12-01'].some(md => today.slice(5) >= md && today.slice(5) < (md === '11-01' ? '11-08' : '12-08')) && hour >= 8 && !state['bal_' + today.slice(0, 7)] && today >= A.LEAVE_START,
  };
  const keyFile = fs.readdirSync(D).find(f => /^jfamily-system-firebase-adminsdk-.*\.json$/.test(f));
  if (!keyFile) throw new Error('找不到 Firebase 金鑰檔');
  admin.initializeApp({ credential: admin.credential.cert(require(path.join(D, keyFile))), databaseURL: 'https://jfamily-system-default-rtdb.asia-southeast1.firebasedatabase.app' });
  const db = admin.database(), get = async p => (await db.ref(p).get()).val();
  const [outbox, pending] = await Promise.all([get('att/outbox'), get('att/pending')]);
  const autoDue = Object.entries(pending || {}).filter(([, p]) => p && p.autoAt && p.autoAt <= Date.now());
  const work = Object.keys(outbox || {}).length || autoDue.length || due.remind25 || due.send27 || due.bal;
  if (!work) return;                                                // 沒事就結束（不寫紀錄）

  // ── 載入資料 ──
  const [users, att, holidays, workdays, closures, customers] = await Promise.all(['users', 'att', 'holidays', 'workdays', 'closures', 'master/customers'].map(async p => (await get(p)) || {}));   // v2.13.0 加讀客戶主檔判斷台積
  const leavesList = Object.entries(att.leaves || {}).flatMap(([uid, o]) => Object.entries(o || {}).map(([id, l]) => ({ id, ...l, uid: l.uid || uid })));
  const tierNum = uid => { const u = users[uid] || {}, t = Number(u.tier); return t >= 1 && t <= 4 ? t : (u.role === 'admin' ? 4 : 1); };
  const members = Object.keys(users).filter(uid => users[uid] && (users[uid].role === 'admin' || users[uid].role === 'eng') && ![2, 3].includes(tierNum(uid)));
  const bossUid = members.find(uid => tierNum(uid) === 4) || '';
  const repCache = {};
  const reportsFor = async (from, to) => { const out = []; let y = +from.slice(0, 4), m = +from.slice(5, 7);
    while (`${y}-${A.pad(m)}` <= to.slice(0, 7)) { const k = `${y}-${A.pad(m)}`; if (!repCache[k]) repCache[k] = Object.values((await get('reports/' + k)) || {}); out.push(...repCache[k]); m++; if (m > 12) { m = 1; y++; } } return out; };
  const X = XL.makeCtx({ users, staff: att.staff || {}, leavesList, picks: att.ot || {}, cal: { holidays, workdays, closures }, bossUid, today: () => today, reportsFor, customers });
  const email = uid => (users[uid] && users[uid].email) || '';
  const split = v => String(v || '').split(/[,，;；\s]+/).map(x => x.trim()).filter(x => x.includes('@'));
  const phyllis = (Object.values(users).find(u => /翁婕芸|phyllis/i.test(`${u.cname || ''} ${u.name || ''} ${u.email || ''}`)) || {}).email;
  const M = { to: split((att.mail && att.mail.to) || A.MAIL.to.join(',')), cc: split((att.mail && att.mail.cc) || [...A.MAIL.cc, email(bossUid), phyllis].filter(Boolean).join(',')) };

  // ── SMTP ──
  const cfg = JSON.parse(fs.readFileSync(path.join(D, 'digest.config.json'), 'utf8'));
  const transport = nodemailer.createTransport({ host: cfg.smtp.host, port: cfg.smtp.port, secure: cfg.smtp.port === 465, auth: { user: cfg.smtp.user, pass: cfg.smtp.pass } });
  const send = async (m, attachments = []) => {
    m = { ...m, cc: (m.cc || []).filter(x => x && !m.to.includes(x)) };
    if (DRY) { log(`將寄出：${m.subject}｜收件 ${m.to.join(', ')}｜副本 ${(m.cc || []).join(', ') || '無'}｜附件 ${attachments.map(a => a.filename).join(', ') || '無'}`); return; }
    await transport.sendMail({ from: `"J Family 差勤" <${cfg.smtp.user}>`, to: m.to.join(', '), cc: (m.cc || []).join(', ') || undefined, subject: m.subject, text: m.text, attachments });
    log(`已寄出：${m.subject}｜收件 ${m.to.join(', ')}${m.cc && m.cc.length ? '｜副本 ' + m.cc.join(', ') : ''}`);
  };
  const xbuf = async build => { const wb = new ExcelJS.Workbook(); await build(wb); return Buffer.from(await wb.xlsx.writeBuffer()); };
  const cardFile = async (uid, L) => { const Y = Math.max(A.FIRST_YEAR, A.attYearOf((L ? L.start : today).slice(0, 10))); return { filename: `${Y}_請假卡_${X.cn(uid)}.xlsx`, content: await xbuf(wb => XL.buildCardSheet(wb, X, uid, Y, L)) }; };
  const ups = {};

  // ── 1. 逾時自動寄出 ──
  for (const [id, p] of autoDue) {
    const L = leavesList.find(l => l.id === id);
    ups[`att/pending/${id}`] = null;
    if (!L || L.status !== 'pending') continue;
    ups[`att/leaves/${L.uid}/${id}/status`] = 'auto'; ups[`att/leaves/${L.uid}/${id}/decidedAt`] = Date.now(); L.status = 'auto';
    const mir = A.mirrorOf(L, id, d => X.isWorkdayFor(L.uid, d), 'system'); if (mir) ups[`leave/${id}`] = mir;
    await send(A.composeMail(L, 'auto', { who: X.cn(L.uid), selfEmail: email(L.uid), agentName: L.agent ? X.cn(L.agent) : '', to: M.to, cc: M.cc, bossEmail: email(bossUid) }), [await cardFile(L.uid, L)]);
  }

  // ── 2. 寄信佇列 ──
  for (const [oid, o] of Object.entries(outbox || {})) {
    try {
      if (o.type === 'leave') {
        const L = leavesList.find(l => l.id === o.leaveId && l.uid === o.uid);
        if (!L) { log(`略過：找不到假單 ${o.uid}/${o.leaveId}`); ups[`att/outbox/${oid}`] = null; continue; }
        // v2.15.0：差勤管理者（users/{uid}/attMgr，例如 Phyllis）可代填與取消；不能核准或退回，所以「寄出」只限已生效的假單
        const isMgr = !!(users[o.by] && users[o.by].attMgr === true);
        const lst = L.status || L.st;
        const okMgr = isMgr && o.mode !== 'return' && (o.mode !== 'send' || ['sent', 'approved', 'auto'].includes(lst));
        if (o.by !== bossUid && o.by !== L.uid && !okMgr) { log(`略過：佇列 ${oid} 不是本人或主管送出`); ups[`att/outbox/${oid}`] = null; continue; }
        const info = { who: X.cn(L.uid), selfEmail: email(L.uid), agentName: L.agent ? X.cn(L.agent) : '', to: M.to, cc: M.cc, bossEmail: email(bossUid), autoAtText: L.autoAt ? new Date(L.autoAt).toLocaleString('zh-TW', { hour12: false }) : '' };
        const m = A.composeMail(L, o.mode, info);
        await send(m, ['send', 'auto'].includes(o.mode) ? [await cardFile(L.uid, L)] : []);
      } else if (o.type === 'ot') {
        if (o.by !== bossUid && !(users[o.by] && users[o.by].attMgr === true)) { log(`略過：加班單佇列 ${oid} 不是主管或差勤管理者送出`); ups[`att/outbox/${oid}`] = null; continue; }
        await sendCycle(o.key, true);
      }
      ups[`att/outbox/${oid}`] = null;
      ups[`att/maillog/${today}/${oid}`] = { type: o.type, mode: o.mode || '', uid: o.uid || '', leaveId: o.leaveId || '', key: o.key || '', at: Date.now() };
    } catch (e) {
      const n = (o.tries || 0) + 1; log(`寄送失敗（第 ${n} 次）：${oid}：${e.message}`);
      ups[`att/outbox/${oid}/tries`] = n; if (n >= 5) { ups[`att/outbox/${oid}/failed`] = e.message; }
    }
  }

  // ── 3. 加班週期 ──
  async function sendCycle(key, manual) {
    const P = A.cycleByKey(key), cy = (att.cycles || {})[key] || {}, Y = A.attYearOf(P.from);   // v2.17.0 曆年制：1 月期（12/25～1/24）含 12/31 年度終結，附上一年度特休結算
    const views = []; for (const uid of members) { const v = await X.otView(uid, P); if (v.rows.length || v.T.comp.convH) views.push(v); }
    const unconf = members.filter(uid => !(cy[uid] && cy[uid].confirmedAt));
    const files = [];
    files.push({ filename: `${P.from.replace(/-/g, '')}-${P.to.replace(/-/g, '')}_加班單_售後服務部.xlsx`, content: await xbuf(wb => { if (!views.length) { const ws = wb.addWorksheet('加班單'); ws.getCell(1, 1).value = `${P.label} 無人加班`; } views.forEach(v => XL.buildOtSheet(wb, X, v, X.cn(v.uid))); }) });
    const yearEnd = key.endsWith('-01') && Y >= A.FIRST_YEAR;
    if (yearEnd) files.push({ filename: `${Y}_特休結算_售後服務部.xlsx`, content: await xbuf(wb => XL.buildSettleSheet(wb, X, members, Y)) });
    const lines = views.map(v => `${X.cn(v.uid)}：加班 ${v.T.total} 小時，加權時數 ${v.T.weighted}${v.T.D ? `，台積電假日進場 ${v.T.D} 次（${v.T.tsmcH.join('、')} 小時，每次 2000 元與時數×2×時薪取高）` : ''}${v.T.comp.convH ? `，未休補休轉加班費 ${v.T.comp.convH} 小時` : ''}${unconf.includes(v.uid) ? '（主管未確認）' : ''}`);
    await send({ to: M.to, cc: M.cc, subject: `【J Family】加班單 ${P.label}${yearEnd ? '＋年度特休結算' : ''}`,
      text: [`本期（${P.label}）加班單如附件，每人一個工作表；請依各工作表填入時薪即可算出加班費。`, '', ...(lines.length ? lines : ['本期無人加班。']), '', yearEnd ? `另附 ${Y} 差勤年度（${A.attYear(Y).label}）特休結算：未休時數 × 月薪 ÷ 30 ÷ 8，請依公司薪資作業發給。` : '', '本信由 J Family 差勤系統自動寄出。'].filter(x => x !== null).join('\n') }, files);
    if (yearEnd) for (const uid of members) {
      const b = X.balances(uid, Y); if (!X.hireOf(uid) || !email(uid)) continue;
      await send({ to: [email(uid)], cc: [email(bossUid)], subject: `【J Family】${Y} 年度特休結算通知（${X.cn(uid)}）`,
        text: `${X.cn(uid)} 您好：\n\n${Y} 差勤年度（${A.attYear(Y).label}）特休：核給 ${b.ent.hours} 小時，已休 ${b.used['特休'] || 0} 小時，未休 ${Math.max(0, b.annual)} 小時。\n未休時數將依勞動基準法第 38 條折發工資，依公司薪資作業發給。\n新年度特休已依年資更新，請到 J Family「差勤」頁籤查看。\n\n本信由 J Family 差勤系統自動寄出，作為書面通知。` });
    }
    ups[`att/cycles/${key}/_sent`] = Date.now(); ups[`att/cycles/${key}/_queued`] = null; state['s27_' + key] = 1; state['r25_' + key] = 1;
    log(`${manual ? '手動' : '自動'}寄出加班單 ${P.label}，${views.length} 人有加班${unconf.length ? `，主管未確認 ${unconf.length} 人` : ''}`);
  }
  if (due.remind25 && !due.send27 && !state['s27_' + ck] && !((att.cycles || {})[ck] || {})._sent) {
    const P = A.cycleByKey(ck), lines = [];
    for (const uid of members) { const v = await X.otView(uid, P); if (!v.rows.length) continue; lines.push(`${X.cn(uid)}：加班 ${v.T.total} 小時${v.T.unpicked ? `，${v.T.unpicked} 天未選加班費／補休` : ''}${v.T.total > A.OT_CAP ? '，超過 46 小時' : ''}`); }
    await send({ to: [email(bossUid)], cc: [], subject: `【J Family】請確認本期加班（${P.label}）`, text: [`本期加班已結束，請於 27 日 08:00 前到 J Family「差勤」頁籤的「加班週期確認」確認；27 日 08:00 系統會自動寄給管理部。`, '', ...(lines.length ? lines : ['本期無人加班。'])].join('\n') });
    state['r25_' + ck] = 1;
  } else if (due.remind25) state['r25_' + ck] = 1;
  if (due.send27 && !((att.cycles || {})[ck] || {})._sent) await sendCycle(ck, false);
  else if (due.send27) state['s27_' + ck] = 1;

  // ── 4. 11/1、12/1 餘額提醒 ──
  if (due.bal) {
    const Y = A.attYearOf(today), P = A.attYear(Y);
    for (const uid of members) {
      if (!X.hireOf(uid) || !email(uid)) continue;
      const b = X.balances(uid, Y), comp = await X.compAvail(uid, today);
      await send({ to: [email(uid)], cc: [email(bossUid)], subject: `【J Family】特休與補休餘額提醒（${X.cn(uid)}）`,
        text: `${X.cn(uid)} 您好：\n\n本差勤年度（${P.label}）特休核給 ${b.ent.hours} 小時，已休 ${b.used['特休'] || 0} 小時，剩餘 ${b.annual} 小時，請於 ${P.to.replace(/-/g, '/')} 前安排休假。\n本期補休餘額 ${comp} 小時，請於本期 24 日前休完，未休將轉為加班費。\n\n本信由 J Family 差勤系統自動寄出。` });
    }
    state['bal_' + today.slice(0, 7)] = 1;
  }

  if (Object.keys(ups).length && !DRY) await db.ref().update(ups);
  saveState();
}
main().then(() => process.exit(0)).catch(e => { log('錯誤：' + (e.stack || e.message)); process.exit(1); });

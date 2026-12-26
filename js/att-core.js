// J Family v2.12 — 差勤計算核心（純函式，無 Firebase 依賴；網頁與日後 24 小時 PC 共用）
// 規則來源：2026-12 Jason 與人資會議決議＋勞基法第 24、32、32-1、38 條、施行細則第 24-1 條
export const pad = n => String(n).padStart(2, '0');
export const dstr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const addDays = (s0, n) => { const d = new Date(s0 + 'T00:00:00'); d.setDate(d.getDate() + n); return dstr(d); };
const toMin = t => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const r1 = n => Math.round(n * 10) / 10;

// ── 公司參數（測試版寫死；正式版改放設定）──
export const RATES = { A: 1.33, B: 1.66, C: 2, D: 2000 };
export const OT_CAP = 46;
export const OFFICE_HOURS = { tf: { s: '09:00', e: '18:00' }, tn: { s: '08:30', e: '17:30' } };
export const LUNCH = { s: '12:00', e: '13:00' };
export const MAIL = { to: ['joanne.cheng@gbgtek.com.tw'], cc: ['jeff.chen@gbgtek.com.tw'] }; // 另加本人、Jason、Phyllis
export const TYPES = ['特休', '補休', '病假（未住院）', '病假（住院）', '事假', '家庭照顧假', '生理假', '婚假', '喪假', '公假', '產檢假', '陪產檢及陪產假', '產假', '公傷病假'];
// 額度（小時）；null＝依法個案認定或待核對
export const QUOTA = { '病假（未住院）': 240, '事假': 112, '婚假': 112 };
export const QUOTA_NOTE = {
  '特休': '曆年制按比例給假；年度終結未休折發工資', '補休': '每期 25 日至隔月 24 日內休畢，未休轉加班費', '病假（未住院）': '半薪',
  '病假（住院）': '與未住院合計 2 年內 1 年', '事假': '不給薪；含家庭照顧假', '家庭照顧假': '併入事假計算（待核對）', '生理假': '依性平法（待核對）',
  '婚假': '給薪', '喪假': '8／6／3 日依親屬關係', '公假': '依實際需要', '產檢假': '依性平法（待核對）', '陪產檢及陪產假': '依性平法，修法施行待公告',
  '產假': '依性平法，修法施行待公告', '公傷病假': '依勞基法第 59 條',
};

// ── 特休（曆年制按比例）──
const addYM = (s0, y, m) => { const [Y, M, D] = s0.split('-').map(Number); const mm = M - 1 + m; const yy = Y + y + Math.floor(mm / 12); const m2 = ((mm % 12) + 12) % 12 + 1; const last = new Date(yy, m2, 0).getDate(); return `${yy}-${pad(m2)}-${pad(Math.min(D, last))}`; };
const tierDays = yrs => yrs < 2 ? 7 : yrs < 3 ? 10 : yrs < 5 ? 14 : yrs < 10 ? 15 : Math.min(30, 15 + (yrs - 9));
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);
// 依期間 [from, to]（含）按年資比例試算特休；skipSixBefore：滿半年日早於此日則不再給（避免過渡年重複）
export function entitleRange(hire, from, to, skipSixBefore = '') {
  if (!hire) return { days: 0, hours: 0, why: '未設定到職日' };
  const D0 = from, D1n = addDays(to, 1), N = daysBetween(D0, D1n);
  let tot = 0; const parts = [];
  const six = addYM(hire, 0, 6);
  if (six >= D0 && six < D1n && !(skipSixBefore && six < skipSixBefore)) { tot += 3; parts.push(`${six.slice(5).replace('-', '/')} 滿半年 3 天`); }
  const pts = [D0];
  for (let n = 1; n < 45; n++) { const a = addYM(hire, n, 0); if (a > D0 && a < D1n) pts.push(a); }
  pts.push(D1n);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    let yrs = +a.slice(0, 4) - +hire.slice(0, 4); if (a.slice(5) < hire.slice(5)) yrs--;
    if (yrs < 1) continue;
    const span = daysBetween(a, b), d = tierDays(yrs) * span / N; tot += d;
    parts.push(span === N ? `${tierDays(yrs)} 天` : `${tierDays(yrs)} 天×${span}/${N}`);
  }
  return { days: Math.round(tot * 100) / 100, hours: r1(tot * 8), why: parts.join('＋') || '未滿半年' };
}
// 曆年（1/1–12/31）
export const entitle = (hire, Y) => entitleRange(hire, `${Y}-01-01`, `${Y}-12-31`);

// ── 差勤年度（2026-12 決議，方案 B）──
// 加班自 2026/12/25 起算（第一期 12/25～1/24）；請假自 2027/1/1 起計入。
// 差勤年度＝前一年 12/25～當年 12/24，與加班週期一致；過渡年 2027 為 1/1～12/24，特休給足 2027 曆年額度（不少於法定）。
export const OT_START = '2026-12-25', LEAVE_START = '2027-01-01', FIRST_YEAR = 2027;
export function attYear(Y) {
  if (Y <= FIRST_YEAR) return { Y, from: LEAVE_START, to: `${FIRST_YEAR}-12-24`, label: `${FIRST_YEAR}/01/01～${FIRST_YEAR}/12/24` };
  return { Y, from: `${Y - 1}-12-25`, to: `${Y}-12-24`, label: `${Y - 1}/12/25～${Y}/12/24` };
}
export const attYearOf = date => { const y = +date.slice(0, 4); return date.slice(5) >= '12-25' ? y + 1 : y; };
// 差勤年度的特休額度
export function entitleYear(hire, Y) {
  if (Y <= FIRST_YEAR) return entitle(hire, FIRST_YEAR);                     // 過渡年：給足曆年額度
  const P = attYear(Y); return entitleRange(hire, P.from, P.to, Y === FIRST_YEAR + 1 ? `${FIRST_YEAR + 1}-01-01` : '');
}

// ── 請假時數：依辦公室上班時間、扣午休、只算工作日 ──
export function leaveHours(start, end, office, isWorkday) {
  if (!start || !end || end <= start) return 0;
  const oh = OFFICE_HOURS[office] || OFFICE_HOURS.tf, ls = toMin(LUNCH.s), le = toMin(LUNCH.e);
  let mins = 0;
  for (let d = start.slice(0, 10); d <= end.slice(0, 10); d = addDays(d, 1)) {
    if (!isWorkday(d)) continue;
    let a = toMin(oh.s), b = toMin(oh.e);
    if (d === start.slice(0, 10)) a = Math.max(a, toMin(start.slice(11, 16)));
    if (d === end.slice(0, 10)) b = Math.min(b, toMin(end.slice(11, 16)));
    if (b <= a) continue;
    mins += (b - a) - Math.max(0, Math.min(b, le) - Math.max(a, ls));
  }
  return r1(mins / 60);
}
// 事前／當天臨時／補假單
export const leaveKind = (start, todayStr) => start.slice(0, 10) > todayStr ? 'pre' : start.slice(0, 10) === todayStr ? 'same' : 'post';
export const KIND_LABEL = { pre: '事前', same: '當天臨時', post: '補假單' };
// 事前假單自動寄出時間：送出滿 48 小時，或請假開始前一個工作天 18:00，取較早
export function autoSendAt(createdAt, start, isWorkday) {
  let d = addDays(start.slice(0, 10), -1); for (let i = 0; i < 30 && !isWorkday(d); i++) d = addDays(d, -1);
  const prev = new Date(d + 'T18:00:00').getTime();
  return Math.min(createdAt + 48 * 3600e3, prev);
}
// 假單目前狀態（含逾時自動寄出）
export function leaveStatus(L, now) {
  if (L.status === 'pending' && L.autoAt && now >= L.autoAt) return 'auto';
  return L.status;
}
export const STATUS_LABEL = { pending: '待核准', approved: '已核准（已寄出）', sent: '已寄出', auto: '主管未核（已自動寄出）', returned: '退回協商', cancelled: '已取消' };
export const COUNTED = s => !['returned', 'cancelled'].includes(s);

// ── 加班週期：每月 25 日至隔月 24 日，以結束月份命名 ──
export function cycleOf(date) {
  const [Y, M, D] = date.split('-').map(Number);
  const end = D >= 25 ? addYM(`${Y}-${pad(M)}-24`, 0, 1) : `${Y}-${pad(M)}-24`;
  return cycleByKey(end.slice(0, 7));
}
export function cycleByKey(key) { // key＝結束月份 YYYY-MM
  const to = `${key}-24`, from = addDays(addYM(to, 0, -1), 1);
  return { key, from, to, label: `${from.replace(/-/g, '/')}～${to.slice(5).replace('-', '/')}` };
}

// ── 每日加班拆分 ──
// h：當日日報工時合計；workday：是否工作日；tsmc：台積電假日進場
// v2.13.0：台積電假日進場的時數照樣記在 C（補休時用），選加班費時改按「2000 元與 C×2×時薪取高」計，不進加權時數
export function dayOt(h, workday, tsmc) {
  const w = r1(h - (h > 6 ? 1 : 0));
  if (workday) { const ot = r1(Math.max(0, w - 8)); const A = Math.min(2, ot); return { w, ot, A: r1(A), B: r1(ot - A), C: 0, D: 0 }; }
  return { w, ot: w, A: 0, B: 0, C: w, D: tsmc ? 1 : 0 };
}
// 台積電客戶判斷：主檔客戶名稱含 tsmc 或 台積
export const isTsmcName = n => /tsmc|台積/i.test(String(n || ''));
const hoursOf = r => { if (!r.start || !r.end) return 0; const a = toMin(r.start), b = toMin(r.end) + (r.overnight ? 1440 : 0); return Math.max(0, (b - a) / 60); };
// reports：日報陣列；picks：{date:{pick:'pay'|'comp'}}；isTsmc(r)：這張日報是否為台積電外勤（v2.13.0 起系統自動判斷，不再手動勾選）
export function otRows(reports, uid, from, to, isWorkdayFor, picks = {}, isTsmc = null) {
  const by = {};
  reports.filter(r => r && r.uid === uid && r.date >= from && r.date <= to).forEach(r => {
    const o = by[r.date] = by[r.date] || { h: 0, s: [], sites: [], tsmc: false }; o.h += hoursOf(r); o.s.push(`${r.start || '?'}–${r.end || '?'}${r.overnight ? '(+1)' : ''}`); if (r.siteLabel) o.sites.push(r.siteLabel);
    if (isTsmc && r.kind !== 'office' && isTsmc(r)) o.tsmc = true;
  });
  return Object.keys(by).sort().map(date => {
    const wd = isWorkdayFor(uid, date), p = picks[date] || {}, tsmc = !wd && (isTsmc ? by[date].tsmc : !!p.tsmc);
    const x = dayOt(by[date].h, wd, tsmc);
    const dow = new Date(date + 'T00:00:00').getDay();
    return { date, dow, workday: wd, sunday: dow === 0, times: by[date].s.join('、'), sites: [...new Set(by[date].sites)].join('、'), h: r1(by[date].h), ...x, tsmc, pick: p.pick || '', locked: !!p.pick };
  }).filter(r => r.ot > 0);
}
// 補休：本期選補休的時數（依日期先後），扣掉本期已休，剩下的依原類型轉加班費
export function compSettle(rows, usedHours) {
  let left = usedHours; const conv = { A: 0, B: 0, C: 0 }; let earned = 0;
  rows.filter(r => r.pick === 'comp').forEach(r => {
    ['A', 'B', 'C'].forEach(k => { earned += r[k]; const take = Math.min(left, r[k]); left = r1(left - take); conv[k] = r1(conv[k] + r[k] - take); });
  });
  return { earned: r1(earned), used: r1(usedHours), conv, convH: r1(conv.A + conv.B + conv.C), over: r1(Math.max(0, left)) };
}
export function otTotals(rows, used = 0) {
  const pay = rows.filter(r => r.pick !== 'comp'), payN = pay.filter(r => !r.tsmc), payT = pay.filter(r => r.tsmc);
  const s = k => r1(payN.reduce((a, r) => a + r[k], 0));
  const c = compSettle(rows, used);
  const A = r1(s('A') + c.conv.A), B = r1(s('B') + c.conv.B), C = r1(s('C') + c.conv.C), D = payT.length;
  // tsmcH：每次台積電假日進場的時數；金額＝各次 max(2000, 時數×2×時薪)，時薪由管理部填，網頁只顯示下限
  return { total: r1(rows.reduce((a, r) => a + r.ot, 0)), A, B, C, D, tsmcH: payT.map(r => r.C), weighted: Math.round((A * RATES.A + B * RATES.B + C * RATES.C) * 100) / 100, tsmcAmt: D * RATES.D, comp: c, unpicked: rows.filter(r => !r.pick).length };
}
// 台積電進場金額（有時薪時）：每次取 2000 與 時數×2×時薪 的較高者
export const tsmcPay = (hs, wage) => hs.reduce((a, h) => a + Math.max(RATES.D, Math.round(h * RATES.C * wage)), 0);
// 每個日曆月的加班時數（46 小時檢查）
export function monthTotals(rows) { const m = {}; rows.forEach(r => { const k = r.date.slice(0, 7); m[k] = r1((m[k] || 0) + r.ot); }); return m; }

// ── 請假通知信（網頁預覽與 24 小時 PC 寄信共用）──
// mode：ask 待核准（只寄主管）、send 通知（本人＋收件人，副本）、auto 主管未核自動寄出、return 退回協商、cancel 取消
// info：{ who, selfEmail, agentName, to:[], cc:[], bossEmail, autoAtText }
const fmtDTm = s => s ? `${s.slice(0, 10).replace(/-/g, '/')} ${s.slice(11, 16)}` : '';
export function composeMail(L, mode, info) {
  const range = L.start.slice(0, 10) === L.end.slice(0, 10) ? `${fmtDTm(L.start)}–${L.end.slice(11, 16)}` : `${fmtDTm(L.start)}–${fmtDTm(L.end)}`, three = L.hours >= 24 ? '【3 天以上】' : '';
  const uniq = a => [...new Set(a.filter(Boolean))];
  const body = [`${info.who} 申請${L.type}`, `期間：${fmtDTm(L.start)} ～ ${fmtDTm(L.end)}，共 ${L.hours} 小時`, `類型：${KIND_LABEL[L.kind] || ''}`, `代理人：${info.agentName || '（無）'}`, `事由：${L.reason || ''}`];
  const hi = ['Dear Sirs,', ''];
  const full = uniq([info.selfEmail, ...info.to]), cc = uniq(info.cc).filter(x => !full.includes(x));
  if (mode === 'ask') return { to: uniq([info.bossEmail]), cc: [], subject: `[待核准] ${info.who} ${L.type} ${range}（${L.hours} 小時）`,
    text: [...body, '', `請到 J Family「差勤」頁籤核准或退回協商。${info.autoAtText ? `若於 ${info.autoAtText} 前未處理，系統將自動寄出並標示「主管未核」。` : ''}`].join('\n') };
  if (mode === 'return') return { to: full, cc, subject: `[退回協商] ${info.who} ${L.type} ${range}`, text: [...hi, ...body, '', '主管退回協商，請與主管討論調整後重新送出。'].join('\n') };
  if (mode === 'cancel') return { to: full, cc, subject: `[取消請假] ${info.who} ${L.type} ${range}`, text: [...hi, ...body, '', '此假單已取消，請以此通知為準。'].join('\n') };
  const tag = mode === 'auto' ? '【主管未核】' : '';
  return { to: full, cc, subject: `[請假通知]${three}${tag} ${info.who} ${L.type} ${range}（${L.hours} 小時）`, text: [...hi, ...body, '', '附件：個人年度假卡（Excel）', '本信由 J Family 差勤系統自動寄出。'].join('\n') };
}
// 整天假才同步到舊「休假登記」（leave 節點，供日報、週報、每日彙整判斷休假）；半天假不同步，當天仍需填日報
export function mirrorOf(L, id, isWorkdayFn, by) {
  let full = 0; for (let d = L.start.slice(0, 10); d <= L.end.slice(0, 10); d = addDays(d, 1)) if (isWorkdayFn(d)) full += 8;
  if (!full || L.hours < full) return null;
  return { uid: L.uid, from: L.start.slice(0, 10), to: L.end.slice(0, 10), note: L.type, by: by || L.uid, at: new Date().toISOString(), att: id };
}

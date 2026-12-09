// J Family v2.10 測試版 — 差勤（請假＋加班）只有主管（等級 4）看得到
// 資料放在 attBeta/，不影響正式資料；測試版不實際寄信，只顯示信件預覽
import { db, today } from './config.js';
import { ref, get, set, push, update, onValue } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import * as A from './att-core.js?v=2.10.5';

const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtD = s => s ? s.slice(0, 10).replace(/-/g, '/') : '';
const fmtDT = s => s ? `${s.slice(5, 10).replace('-', '/')} ${s.slice(11, 16)}` : '';
const WK = '日一二三四五六';
const HIRE_GUESS = [['吳孟勳', 'rex', '2021-12-01'], ['曾英展', 'roy', '2021-12-01'], ['林堅良', 'evin', '2024-06-16'], ['黃仲康', 'ken', '2022-07-25'], ['leaf', 'leaf', '2026-09-21'], ['kai', 'kai', '2026-04-07'], ['翁婕芸', 'phyllis', '2020-06-08'], ['郭李昱', 'edison', '2025-12-01'], ['周光偉', 'jason', '2023-02-01']];

let me = null, users = {}, cal = { holidays: {}, workdays: {}, closures: {} }, B = { staff: {}, leaves: {}, ot: {} };
let started = false, otView = null;

const members = () => Object.entries(users).filter(([, u]) => u && (u.role === 'admin' || u.role === 'eng')).sort((a, b) => (a[1].name || '').localeCompare(b[1].name || '', 'zh-Hant'));
const uname = uid => (users[uid] && (users[uid].name || users[uid].email)) || '（未知）';
const office = uid => (users[uid] && users[uid].office) === 'tn' ? 'tn' : 'tf';
const cn = uid => (users[uid] && (users[uid].cname || users[uid].name || users[uid].email)) || '（未知）'; // 正式文件用中文姓名
// 簽核欄預填：申請人＝本人中文姓名；工程師（等級 1）的主管＝主管（等級 4）中文姓名；助理與主管本人不預填主管
const tierNum = uid => { const u = users[uid] || {}, t = Number(u.tier); return t >= 1 && t <= 4 ? t : (u.role === 'admin' ? 4 : 1); };
const signOf = uid => ({ '申請人': cn(uid), '主管': tierNum(uid) === 1 ? cn(me.uid) : '' });
const officeName = uid => office(uid) === 'tn' ? '南部' : '北部';
const guessHire = uid => { const n = ((users[uid] && users[uid].name) || '').toLowerCase(), e = ((users[uid] && users[uid].email) || '').toLowerCase(); const g = HIRE_GUESS.find(([zh, en]) => n.includes(zh.toLowerCase()) || n.includes(en) || e.startsWith(en)); return g ? g[2] : ''; };
const hireOf = uid => (B.staff[uid] && B.staff[uid].hire) || '';
const isHoliday = s0 => !!(cal.holidays[s0.slice(0, 4)] && cal.holidays[s0.slice(0, 4)][s0]);
const isWorkday = s0 => { if (cal.workdays[s0.slice(0, 4)] && cal.workdays[s0.slice(0, 4)][s0]) return true; const g = new Date(s0 + 'T00:00:00').getDay(); return g !== 0 && g !== 6 && !isHoliday(s0); };
const isWorkdayFor = (uid, s0) => { if (!isWorkday(s0)) return false; const c = cal.closures[s0]; return !(c && (c.scope === 'all' || c.scope === office(uid) || c.scope === 'uid:' + uid)); };
const leaves = () => Object.entries(B.leaves || {}).map(([id, l]) => ({ id, ...l, st: A.leaveStatus(l, Date.now()) }));
const findUser = keys => { const e = Object.entries(users).find(([, u]) => keys.some(k => ((u.name || '') + ' ' + (u.email || '')).toLowerCase().includes(k))); return e ? e[1].email : ''; };

export function startAttBeta(user) {
  me = user;
  if (started) return; started = true;
  injectUi();
  onValue(ref(db, 'users'), s => { users = s.val() || {}; renderAll(); });
  Promise.all(['holidays', 'workdays', 'closures'].map(k => get(ref(db, k)).then(s => { cal[k] = s.val() || {}; }).catch(() => {}))).then(renderAll);
  onValue(ref(db, 'attBeta'), s => { B = { staff: {}, leaves: {}, ot: {}, ...(s.val() || {}) }; renderAll(); if (otView) loadOt(); },
    e => { $('abErr').hidden = false; $('abErr').textContent = '無法讀取測試資料：' + (e.message || e) + '（請確認資料庫規則已發佈 attBeta 區塊）'; });
}

function injectUi() {
  const st = document.createElement('style');
  st.textContent = `.ab-note{background:#2a2410;border:1px solid #5c4d1a;color:#e8c14a;border-radius:8px;padding:10px 14px;font-size:13px;margin-bottom:16px;line-height:1.7}
.ab-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin:8px 0 14px}.ab-kpi{background:var(--surface2);border-radius:8px;padding:10px}.ab-kpi b{display:block;font-size:20px}.ab-kpi span{font-size:12px;color:var(--text-muted)}
.ab-warn{background:#2a2410;color:#e8c14a;border-radius:8px;padding:8px 12px;font-size:13px;margin:8px 0}.ab-bad{background:#3a1515;color:#ff8a80;border-radius:8px;padding:8px 12px;font-size:13px;margin:8px 0}
.ab-ok{color:#3FB68B}.ab-tag{display:inline-block;font-size:11px;padding:2px 8px;border-radius:10px;background:var(--surface3);margin-left:4px}.ab-tag.y{background:#5c4d1a;color:#ffe08a}.ab-tag.r{background:#5c1a1a;color:#ffb3b3}.ab-tag.g{background:#17402f;color:#8de0b8}
.ab-tbl td,.ab-tbl th{padding:6px 8px;font-size:12px;white-space:nowrap}.ab-tbl tr.sat td{background:rgba(76,141,246,.08)}.ab-tbl tr.sun td{background:rgba(229,72,77,.10)}
.ab-mail{background:var(--surface2);border-radius:8px;padding:12px;font-size:13px;line-height:1.8;white-space:pre-wrap}.ab-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}`;
  document.head.appendChild(st);
  const tab = document.createElement('div');
  tab.className = 'nav-tab'; tab.dataset.tab = 'attbeta'; tab.textContent = '🧪 差勤（測試版）';
  tab.onclick = () => window.switchTab('attbeta', tab);
  const admin = document.getElementById('adminTab'); admin.parentNode.insertBefore(tab, admin);
  const p = document.createElement('div'); p.className = 'panel'; p.id = 'panel-attbeta';
  admin.closest('body').querySelector('#panel-admin').parentNode.appendChild(p);
  p.innerHTML = `
  <div class="ab-note">🧪 <b>差勤測試版</b>：只有您看得到。資料存在獨立的測試區（attBeta），不影響正式資料；<b>不會實際寄信</b>，送出後會顯示信件預覽。加班直接讀取正式日報（只讀不改）。</div>
  <div class="ab-bad" id="abErr" hidden></div>
  <div class="card"><div class="card-title"><span>📝 請假單</span><span class="dr-hint">測試時可代任何同仁填寫</span></div>
    <div class="dr-grid"><div class="form-group"><label>請假人</label><select class="dr-in" id="abWho"></select></div><div class="form-group"><label>假別</label><select class="dr-in" id="abType">${A.TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
    <div class="form-group"><label>代理人</label><select class="dr-in" id="abAgent"></select></div></div>
    <div id="abBal"></div>
    <div class="dr-grid"><div class="form-group"><label>開始</label><input class="dr-in" type="datetime-local" id="abStart"></div><div class="form-group"><label>結束</label><input class="dr-in" type="datetime-local" id="abEnd"></div></div>
    <div class="ab-row" style="margin:-4px 0 6px"><span class="dr-hint">快速帶入（依請假人的上班時間）：</span><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="day">一天</button><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="am">上午</button><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="pm">下午</button></div>
    <div class="dr-hint" id="abCalc" style="margin:6px 0"></div>
    <div class="form-group"><label>事由</label><textarea class="dr-in" id="abReason" rows="2"></textarea></div>
    <div id="abConflict"></div>
    <div class="ab-row" style="justify-content:space-between"><span class="dr-hint" id="abFlow"></span><button class="btn btn-primary" id="abSubmit">送出假單</button></div></div>
  <div class="card"><div class="card-title"><span>✅ 假單與核准</span><span class="ab-row"><select class="dr-in" id="abListYear" style="width:auto"></select><select class="dr-in" id="abListFilter" style="width:auto"><option value="">全部</option><option value="pending">待核准</option></select></span></div><div id="abList"></div></div>
  <div class="card"><div class="card-title"><span>🗂 個人年度假卡</span><button class="btn btn-primary btn-sm" id="abCardXlsx">匯出 Excel</button></div>
    <div class="dr-grid"><div class="form-group"><label>人員</label><select class="dr-in" id="abCardWho"></select></div><div class="form-group"><label>年度</label><select class="dr-in" id="abCardYear"></select></div></div><div id="abCard"></div></div>
  <div class="card"><div class="card-title"><span>⏱ 加班（依日報自動計算）</span><button class="btn btn-primary btn-sm" id="abOtXlsx">匯出加班單 Excel</button></div>
    <div class="dr-grid"><div class="form-group"><label>人員</label><select class="dr-in" id="abOtWho"></select></div><div class="form-group"><label>期間</label><select class="dr-in" id="abOtMode"><option value="cycle">依週期（25 日～隔月 24 日）</option><option value="range">自訂日期區間</option></select></div>
    <div class="form-group" id="abOtCycBox"><label>週期</label><select class="dr-in" id="abOtCyc"></select></div><div class="form-group" id="abOtFromBox" hidden><label>起始日</label><input class="dr-in" type="date" id="abOtFrom"></div><div class="form-group" id="abOtToBox" hidden><label>結束日</label><input class="dr-in" type="date" id="abOtTo"></div></div>
    <div id="abOt"><p class="dr-hint">選擇人員與期間</p></div></div>
  <div class="card"><div class="card-title"><span>📧 請假通知收件人</span><button class="btn btn-primary btn-sm" id="abMailSave">儲存收件人</button></div>
    <div class="form-group"><label>收件人（請假者本人會自動加入；多位以逗號分隔）</label><input class="dr-in" id="abMailTo"></div>
    <div class="form-group"><label>副本</label><input class="dr-in" id="abMailCc"></div>
    <p class="dr-hint">事前請假的「待核准」通知只寄給主管本人。</p></div>
  <div class="card"><div class="card-title"><span>👥 人員到職日（特休計算用）</span><button class="btn btn-primary btn-sm" id="abStaffSave">儲存</button></div><p class="dr-hint" style="margin-bottom:8px">黃色為系統依姓名帶入的建議值，按「儲存」後生效。</p><div id="abStaff"></div></div>
  <div class="modal-overlay" id="abMailModal"><div class="modal" style="max-width:620px"><div class="modal-title">📧 信件預覽（測試版不實際寄出）</div><div id="abMailBody"></div><div class="modal-actions"><button class="btn btn-ghost" onclick="closeModal('abMailModal')">關閉</button></div></div></div>`;
  const yr = new Date().getFullYear(), ys = [yr - 1, yr, yr + 1].map(y => `<option ${y === yr ? 'selected' : ''}>${y}</option>`).join('');
  $('abListYear').innerHTML = ys; $('abCardYear').innerHTML = ys;
  const cyc = []; let k = A.cycleOf(today()).key; for (let i = -6; i <= 2; i++) { const d = new Date(+k.slice(0, 4), +k.slice(5) - 1 + i, 1); cyc.push(A.cycleByKey(`${d.getFullYear()}-${A.pad(d.getMonth() + 1)}`)); }
  $('abOtCyc').innerHTML = cyc.map(c => `<option value="${c.key}" ${c.key === k ? 'selected' : ''}>${c.label}</option>`).join('');
  ['abWho', 'abType', 'abStart', 'abEnd'].forEach(id => $(id).addEventListener('input', renderForm));
  $('abSubmit').onclick = submitLeave;
  ['abListYear', 'abListFilter'].forEach(id => $(id).onchange = renderList);
  ['abCardWho', 'abCardYear'].forEach(id => $(id).onchange = renderCard);
  $('abCardXlsx').onclick = () => exportCard().catch(e => alert('匯出失敗：' + (e.message || e)));
  ['abOtWho', 'abOtCyc', 'abOtFrom', 'abOtTo'].forEach(id => $(id).onchange = loadOt);
  $('abOtMode').onchange = () => { const r = $('abOtMode').value === 'range'; $('abOtCycBox').hidden = r; $('abOtFromBox').hidden = !r; $('abOtToBox').hidden = !r; loadOt(); };
  $('abOtXlsx').onclick = () => exportOt().catch(e => alert('匯出失敗：' + (e.message || e)));
  $('abStaffSave').onclick = saveStaff; $('abMailSave').onclick = saveMailCfg;
  document.querySelectorAll('[data-ab-quick]').forEach(b => b.onclick = () => quick(b.dataset.abQuick));
  $('abWho').addEventListener('change', () => { const d1 = ($('abStart').value || '').slice(0, 10), d2 = ($('abEnd').value || '').slice(0, 10); if (d1 && isDefaultTimes()) setTimes(d1, d2, 'day'); });
  quick('day', A.addDays(today(), 1));
}

function fillSelect(id, withMe) {
  const el = $(id), cur = el.value;
  el.innerHTML = (id === 'abAgent' ? '<option value="">（無）</option>' : '') + members().map(([uid, u]) => `<option value="${uid}">${esc(u.name || u.email)}</option>`).join('');
  el.value = cur && [...el.options].some(o => o.value === cur) ? cur : (withMe ? me.uid : el.options[0]?.value || '');
}
function renderAll() {
  if (!started || !$('abWho')) return;
  ['abWho', 'abCardWho', 'abOtWho'].forEach(id => fillSelect(id, true)); fillSelect('abAgent');
  renderForm(); renderList(); renderCard(); renderStaff(); renderMailCfg();
}

// ── 餘額 ──
function usage(uid, Y) {
  const u = {}; leaves().filter(l => l.uid === uid && A.COUNTED(l.st) && l.start.slice(0, 4) === String(Y)).forEach(l => { u[l.type] = (u[l.type] || 0) + l.hours; });
  Object.keys(u).forEach(k => u[k] = Math.round(u[k] * 10) / 10); return u;
}
function balances(uid, Y) {
  const u = usage(uid, Y), ent = A.entitle(hireOf(uid), Y);
  return { ent, used: u, annual: Math.round((ent.hours - (u['特休'] || 0)) * 10) / 10, sick: 240 - (u['病假（未住院）'] || 0), personal: 112 - (u['事假'] || 0) - (u['家庭照顧假'] || 0) };
}
// ── 請假單 ──
function renderForm() {
  const uid = $('abWho').value; if (!uid) return;
  const s = $('abStart').value, e = $('abEnd').value, Y = (s || today()).slice(0, 4), b = balances(uid, +Y), hire = hireOf(uid);
  $('abBal').innerHTML = `<div class="ab-kpis">
    <div class="ab-kpi"><span>特休剩餘（${Y}）</span><b>${hire ? b.annual + ' h' : '—'}</b><span>${hire ? `核給 ${b.ent.hours} h` : '請先在下方設定到職日'}</span></div>
    <div class="ab-kpi"><span>補休</span><b id="abCompBal">…</b><span>本期內休完</span></div>
    <div class="ab-kpi"><span>病假已用</span><b>${b.used['病假（未住院）'] || 0} h</b><span>上限 240 h</span></div>
    <div class="ab-kpi"><span>事假已用</span><b>${Math.round(((b.used['事假'] || 0) + (b.used['家庭照顧假'] || 0)) * 10) / 10} h</b><span>上限 112 h</span></div></div>`;
  compAvail(uid, s ? s.slice(0, 10) : today()).then(v => { const el = $('abCompBal'); if (el) el.textContent = v + ' h'; });
  const h = A.leaveHours(s, e, office(uid), d => isWorkdayFor(uid, d)), kind = s ? A.leaveKind(s, today()) : 'pre';
  const type = $('abType').value; let after = '';
  if (type === '特休' && hire) after = `・送出後特休剩 ${Math.round((b.annual - h) * 10) / 10} h${b.annual - h < 0 ? '（<b style="color:#ff8a80">超過額度</b>）' : ''}`;
  $('abCalc').innerHTML = s && e ? `時數：<b>${h} 小時</b>（${Math.round(h / 8 * 100) / 100} 天）・${officeName(uid)} ${A.OFFICE_HOURS[office(uid)].s}–${A.OFFICE_HOURS[office(uid)].e}，已扣午休、跳過假日${after}` : '';
  $('abFlow').textContent = kind === 'pre' ? '事前申請：送 Jason 核准後寄出（附個人假卡）' : kind === 'same' ? '當天臨時：送出後直接寄出' : '補假單：送出後直接寄出';
  // 撞假
  const days = []; if (s && e) for (let d = s.slice(0, 10); d <= e.slice(0, 10); d = A.addDays(d, 1)) if (isWorkdayFor(uid, d)) days.push(d);
  const hits = leaves().filter(l => l.uid !== uid && A.COUNTED(l.st) && office(l.uid) === office(uid) && days.some(d => d >= l.start.slice(0, 10) && d <= l.end.slice(0, 10)));
  $('abConflict').innerHTML = hits.length ? `<div class="ab-warn">⚠️ 同一期間${officeName(uid)}已有人請假：${hits.map(l => `${esc(uname(l.uid))} ${l.type} ${fmtD(l.start)}–${fmtD(l.end)}`).join('、')}，請先協調（不擋送出）</div>` : '';
}
async function compAvail(uid, date) {
  const c = A.cycleOf(date), picks = (B.ot && B.ot[uid]) || {};
  const reps = await readReports(c.from, c.to);
  const rows = A.otRows(reps, uid, c.from, c.to, isWorkdayFor, picks);
  const earned = rows.filter(r => r.pick === 'comp').reduce((a, r) => a + r.ot, 0);
  const used = leaves().filter(l => l.uid === uid && l.type === '補休' && A.COUNTED(l.st) && l.start.slice(0, 10) >= c.from && l.start.slice(0, 10) <= c.to).reduce((a, l) => a + l.hours, 0);
  return Math.round((earned - used) * 10) / 10;
}
async function submitLeave() {
  const uid = $('abWho').value, s = $('abStart').value, e = $('abEnd').value, type = $('abType').value, reason = $('abReason').value.trim();
  if (!s || !e || e <= s) return alert('請確認開始與結束時間');
  const hours = A.leaveHours(s, e, office(uid), d => isWorkdayFor(uid, d));
  if (!hours) return alert('這段期間沒有工作時數（可能都是假日或下班時間）');
  if (!reason) return alert('請填寫事由');
  if (type === '補休') {
    const c1 = A.cycleOf(s.slice(0, 10)), c2 = A.cycleOf(e.slice(0, 10));
    if (c1.key !== c2.key) return alert(`補休不能跨期：本期到 ${fmtD(c1.to)} 為止。請拆成兩張假單，${fmtD(c1.to)} 以前用本期補休，${fmtD(c2.from)} 以後用下一期補休。`);
    if (today() > A.addDays(c1.to, 3)) return alert(`${c1.label} 已結算，未休補休已轉為加班費，不能再申請這一期的補休。`);
    const av = await compAvail(uid, s.slice(0, 10)); if (hours > av) return alert(`本期補休餘額只有 ${av} 小時`); }
  const kind = A.leaveKind(s, today()), now = Date.now();
  const L = { uid, type, start: s, end: e, hours, reason, agent: $('abAgent').value || '', kind, createdAt: now, createdBy: me.uid, status: kind === 'pre' ? 'pending' : 'sent' };
  if (kind === 'pre') L.autoAt = A.autoSendAt(now, s, d => isWorkdayFor(uid, d));
  try { const r = push(ref(db, 'attBeta/leaves')); await set(r, L); $('abReason').value = ''; showMail({ id: r.key, ...L, st: L.status }, kind === 'pre' ? 'ask' : 'send'); }
  catch (err) { alert('儲存失敗：' + (err.message || err) + '\n（請確認資料庫規則已發佈）'); }
}

// 快速帶入：一天／上午／下午，依請假人辦公室的上班時間
function setTimes(d1, d2, mode) {
  const oh = A.OFFICE_HOURS[office($('abWho').value)] || A.OFFICE_HOURS.tf;
  const s = mode === 'pm' ? A.LUNCH.e : oh.s, e = mode === 'am' ? A.LUNCH.s : oh.e;
  $('abStart').value = `${d1}T${s}`; $('abEnd').value = `${d2 || d1}T${e}`; renderForm();
}
function quick(mode, d) { const d1 = d || ($('abStart').value || '').slice(0, 10) || A.addDays(today(), 1); setTimes(d1, mode === 'day' && ($('abEnd').value || '').slice(0, 10) > d1 ? $('abEnd').value.slice(0, 10) : d1, mode); }
function isDefaultTimes() { const t = [($('abStart').value || '').slice(11), ($('abEnd').value || '').slice(11)]; return Object.values(A.OFFICE_HOURS).some(o => [o.s, A.LUNCH.e].includes(t[0]) && [o.e, A.LUNCH.s].includes(t[1])); }

// ── 信件預覽 ──
const splitMails = v => String(v || '').split(/[,，;；\s]+/).map(x => x.trim()).filter(x => x.includes('@'));
function mailDefaults() { return { to: A.MAIL.to.join(', '), cc: [...A.MAIL.cc, me.email, findUser(['翁婕芸', 'phyllis'])].filter(Boolean).join(', ') }; }
function mailCfg() { const c = { ...mailDefaults(), ...(B.mail || {}) }; return { to: splitMails(c.to), cc: splitMails(c.cc) }; }
function renderMailCfg() { const c = { ...mailDefaults(), ...(B.mail || {}) }; if (document.activeElement !== $('abMailTo')) $('abMailTo').value = c.to; if (document.activeElement !== $('abMailCc')) $('abMailCc').value = c.cc; }
async function saveMailCfg() { try { await set(ref(db, 'attBeta/mail'), { to: $('abMailTo').value.trim(), cc: $('abMailCc').value.trim() }); alert('已儲存收件人'); } catch (e) { alert('儲存失敗：' + (e.message || e)); } }
function mailOf(L, mode) {
  const who = cn(L.uid), days = L.hours >= 24 ? '【3 天以上】' : '', range = `${fmtDT(L.start)}–${fmtDT(L.end)}`;
  const jason = me.email, self = (users[L.uid] && users[L.uid].email) || '', M = mailCfg();
  if (mode === 'ask') return { to: [jason], cc: [], subject: `[待核准] ${who} ${L.type} ${range}（${L.hours} 小時）`, note: `請於 ${new Date(L.autoAt).toLocaleString('zh-TW', { hour12: false })} 前處理，逾時系統自動寄出並標示「主管未核」。` };
  if (mode === 'return') return { to: [self, ...M.to], cc: M.cc, subject: `[退回協商] ${who} ${L.type} ${range}`, note: '主管退回協商，請與 Jason 討論調整日期後重新送出。' };
  const tag = L.st === 'auto' ? '【主管未核】' : '';
  return { to: [self, ...M.to], cc: M.cc, subject: `[請假通知]${days}${tag} ${who} ${L.type} ${range}（${L.hours} 小時）`, note: '附件：個人年度假卡 Excel', attach: true };
}
function showMail(L, mode) {
  const m = mailOf(L, mode);
  $('abMailBody').innerHTML = `<div class="ab-mail"><b>收件：</b>${esc(m.to.filter(Boolean).join('、'))}
<b>副本：</b>${esc(m.cc.filter(Boolean).join('、') || '（無）')}
<b>主旨：</b>${esc(m.subject)}

${esc(cn(L.uid))} 申請${esc(L.type)}
期間：${esc(fmtDT(L.start))} ～ ${esc(fmtDT(L.end))}，共 ${L.hours} 小時
類型：${A.KIND_LABEL[L.kind]}
代理人：${esc(L.agent ? cn(L.agent) : '（無）')}
事由：${esc(L.reason)}
${esc(m.note || '')}</div>${m.attach ? `<div class="ab-row" style="margin-top:10px"><button class="btn btn-ghost btn-sm" id="abMailCard">下載附件預覽（個人假卡）</button></div>` : ''}`;
  if (m.attach) $('abMailCard').onclick = () => exportCard(L.uid, +L.start.slice(0, 4), L).catch(e => alert(e.message || e));
  $('abMailModal').classList.add('open');
}

// ── 假單列表 ──
function renderList() {
  const Y = $('abListYear').value, f = $('abListFilter').value;
  const ls = leaves().filter(l => l.start.slice(0, 4) === Y && (!f || l.st === f)).sort((a, b) => b.createdAt - a.createdAt);
  if (!ls.length) { $('abList').innerHTML = '<p class="dr-hint">沒有假單</p>'; return; }
  const tagc = { pending: 'y', auto: 'r', returned: 'r', approved: 'g', sent: 'g', cancelled: '' };
  $('abList').innerHTML = `<div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>申請</th><th>請假人</th><th>假別</th><th>期間</th><th>時數</th><th>類型</th><th>狀態</th><th></th></tr></thead><tbody>${ls.map(l => `<tr>
    <td>${A.dstr(new Date(l.createdAt)).replace(/-/g, '/')}</td><td>${esc(uname(l.uid))}</td><td>${esc(l.type)}</td><td>${fmtDT(l.start)}–${fmtDT(l.end)}</td><td>${l.hours}</td><td>${A.KIND_LABEL[l.kind]}</td>
    <td><span class="ab-tag ${tagc[l.st] || ''}">${A.STATUS_LABEL[l.st]}</span>${l.st === 'pending' ? `<div class="dr-hint">逾時自動寄出：${new Date(l.autoAt).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>` : ''}</td>
    <td class="ab-row">${l.st === 'pending' ? `<button class="btn btn-primary btn-sm" data-ab-act="approve" data-id="${l.id}">核准</button><button class="btn btn-ghost btn-sm" data-ab-act="return" data-id="${l.id}">退回協商</button>` : ''}
      <button class="btn btn-ghost btn-sm" data-ab-act="mail" data-id="${l.id}">信件</button>${!['cancelled', 'returned'].includes(l.st) ? `<button class="btn btn-ghost btn-sm" data-ab-act="cancel" data-id="${l.id}">取消</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  $('abList').querySelectorAll('[data-ab-act]').forEach(b => b.onclick = () => act(b.dataset.abAct, b.dataset.id));
}
async function act(a, id) {
  const L = leaves().find(x => x.id === id); if (!L) return;
  if (a === 'mail') return showMail(L, L.st === 'pending' ? 'ask' : L.st === 'returned' ? 'return' : 'send');
  const st = { approve: 'approved', return: 'returned', cancel: 'cancelled' }[a];
  if (a === 'cancel' && !confirm('取消這張假單？（測試資料）')) return;
  try { await update(ref(db, 'attBeta/leaves/' + id), { status: st, decidedAt: Date.now(), decidedBy: me.uid }); if (a !== 'cancel') showMail({ ...L, status: st, st }, a === 'return' ? 'return' : 'send'); }
  catch (e) { alert('更新失敗：' + (e.message || e)); }
}

// ── 個人假卡 ──
function cardData(uid, Y) {
  const b = balances(uid, Y), ls = leaves().filter(l => l.uid === uid && l.start.slice(0, 4) === String(Y)).sort((a, c) => a.start.localeCompare(c.start));
  const rows = A.TYPES.map(t => { const used = b.used[t] || 0; let q = A.QUOTA[t] ?? null; if (t === '特休') q = hireOf(uid) ? b.ent.hours : null; let left = q == null ? null : Math.round((q - used - (t === '事假' ? (b.used['家庭照顧假'] || 0) : 0)) * 10) / 10; if (t === '補休') { q = null; left = null; } return { t, q, used, left, note: A.QUOTA_NOTE[t] }; });
  return { b, ls, rows };
}
function renderCard() {
  const uid = $('abCardWho').value, Y = +$('abCardYear').value; if (!uid) return;
  const { b, ls, rows } = cardData(uid, Y);
  $('abCard').innerHTML = `<p class="dr-hint">到職日 ${fmtD(hireOf(uid)) || '（未設定）'}・${officeName(uid)}・${Y} 特休核給 <b>${hireOf(uid) ? b.ent.hours + " h" : "—"}</b>（${b.ent.why}）</p>
  <div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>假別</th><th>額度(h)</th><th>已用(h)</th><th>剩餘(h)</th><th>說明</th></tr></thead><tbody>${rows.filter(r => r.used || r.q != null).map(r => `<tr><td>${r.t}</td><td>${r.q ?? '—'}</td><td>${r.used}</td><td ${r.left != null && r.left < 0 ? 'style="color:#ff8a80"' : ''}>${r.left ?? '—'}</td><td>${esc(r.note)}</td></tr>`).join('')}</tbody></table></div>
  <div style="overflow-x:auto;margin-top:10px"><table class="data-table ab-tbl"><thead><tr><th>申請日</th><th>假別</th><th>期間</th><th>時數</th><th>事由</th><th>代理人</th><th>類型</th><th>狀態</th></tr></thead><tbody>${ls.map(l => `<tr><td>${A.dstr(new Date(l.createdAt)).replace(/-/g, '/')}</td><td>${esc(l.type)}</td><td>${fmtDT(l.start)}–${fmtDT(l.end)}</td><td>${l.hours}</td><td>${esc(l.reason)}</td><td>${esc(l.agent ? uname(l.agent) : '')}</td><td>${A.KIND_LABEL[l.kind]}</td><td>${A.STATUS_LABEL[l.st]}</td></tr>`).join('') || '<tr><td colspan="8" class="dr-hint">本年度沒有請假紀錄</td></tr>'}</tbody></table></div>`;
}

// ── 加班 ──
const repCache = {};
async function readReports(from, to) {
  const ms = []; let y = +from.slice(0, 4), m = +from.slice(5, 7);
  while (`${y}-${A.pad(m)}` <= to.slice(0, 7)) { ms.push(`${y}-${A.pad(m)}`); m++; if (m > 12) { m = 1; y++; } }
  const out = [];
  for (const m of ms) {
    if (!repCache[m] || Date.now() - repCache[m].t > 60e3) { const s = await get(ref(db, 'reports/' + m)); repCache[m] = { t: Date.now(), v: Object.values(s.val() || {}) }; }
    out.push(...repCache[m].v);
  }
  return out;
}
function otPeriod() {
  if ($('abOtMode').value === 'range') { const f = $('abOtFrom').value, t = $('abOtTo').value; return f && t && f <= t ? { from: f, to: t, label: `${fmtD(f)}～${fmtD(t)}`, custom: true } : null; }
  return A.cycleByKey($('abOtCyc').value);
}
async function loadOt() {
  const uid = $('abOtWho').value, P = otPeriod(); if (!uid || !P) { $('abOt').innerHTML = '<p class="dr-hint">選擇人員與期間</p>'; return; }
  $('abOt').innerHTML = '<p class="dr-hint">讀取日報中…</p>';
  try {
    const reps = await readReports(P.from, P.to), picks = (B.ot && B.ot[uid]) || {};
    const rows = A.otRows(reps, uid, P.from, P.to, isWorkdayFor, picks);
    const used = leaves().filter(l => l.uid === uid && l.type === '補休' && A.COUNTED(l.st) && l.start.slice(0, 10) >= P.from && l.start.slice(0, 10) <= P.to).reduce((a, l) => a + l.hours, 0);
    const T = A.otTotals(rows, used), mt = A.monthTotals(rows);
    otView = { uid, P, rows, T, mt }; renderOt();
  } catch (e) { $('abOt').innerHTML = `<div class="ab-bad">讀取失敗：${esc(e.message || e)}</div>`; }
}
function renderOt() {
  const { uid, P, rows, T, mt } = otView, over = T.total > A.OT_CAP, mOver = Object.entries(mt).filter(([, v]) => v > A.OT_CAP);
  $('abOt').innerHTML = `  <div class="ab-kpis"><div class="ab-kpi"><span>${esc(P.label)} 加班</span><b style="${over ? 'color:#ff8a80' : ''}">${T.total} h</b><span>上限 ${A.OT_CAP} h${over ? '・已超過' : ''}</span></div>
  <div class="ab-kpi"><span>加權時數</span><b>${T.weighted}</b><span>A×1.33＋B×1.66＋C×2</span></div><div class="ab-kpi"><span>台積電假日進場</span><b>${T.D} 次</b><span>${T.tsmcAmt.toLocaleString()} 元</span></div>
  <div class="ab-kpi"><span>補休（本期）</span><b>${T.comp.earned - T.comp.used >= 0 ? Math.round((T.comp.earned - T.comp.used) * 10) / 10 : 0} h</b><span>取得 ${T.comp.earned}・已休 ${T.comp.used}</span></div></div>
  ${mOver.length ? `<div class="ab-bad">日曆月超過 46 小時：${mOver.map(([m, v]) => `${m}：${v} h`).join('、')}</div>` : ''}
  ${T.unpicked ? `<div class="ab-warn">有 ${T.unpicked} 天尚未選擇「加班費／補休」（未選視為加班費）。正式版會在送出日報時詢問。</div>` : ''}
  ${T.comp.convH ? `<div class="ab-warn">期間結束時未休補休 ${T.comp.convH} h 將轉為加班費（A ${T.comp.conv.A}・B ${T.comp.conv.B}・C ${T.comp.conv.C}），已計入加權時數。</div>` : ''}
  <div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>日期</th><th>日報工時</th><th>時段</th><th>加班</th><th>A 前2h</th><th>B 第3h起</th><th>C 假日</th><th>台積進場</th><th>加班費／補休</th><th>提醒</th></tr></thead><tbody>
  ${rows.map(r => `<tr class="${r.dow === 6 ? 'sat' : r.dow === 0 ? 'sun' : ''}"><td>${fmtD(r.date).slice(5)}（${WK[r.dow]}）${r.workday ? '' : '<span class="ab-tag">假日</span>'}</td><td>${r.h}</td><td>${esc(r.times)}</td><td><b>${r.ot}</b></td><td>${r.A || ''}</td><td>${r.B || ''}</td><td>${r.C || ''}</td>
    <td>${r.workday ? '' : `<input type="checkbox" data-ab-tsmc="${r.date}" ${r.tsmc ? 'checked' : ''}>`}</td>
    <td>${r.tsmc ? '加班費（2000 元）' : r.locked ? `${r.pick === 'comp' ? '補休' : '加班費'} 🔒` : `<select class="dr-in" data-ab-pick="${r.date}"><option value="">未選</option><option value="pay">加班費</option><option value="comp">補休</option></select>`}</td>
    <td>${r.sunday ? '<span class="ab-tag r">週日例假出勤</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="10" class="dr-hint">這段期間沒有加班</td></tr>'}</tbody></table></div>
  <div class="ab-row" style="margin-top:8px"><span class="dr-hint">依日報工時：單日超過 6 小時扣 1 小時午休；工作日超過 8 小時的部分算加班，假日全部算加班。選定後鎖定。</span><button class="btn btn-ghost btn-sm" id="abOtReset">重設本期選擇（僅測試版）</button></div>`;
  $('abOt').querySelectorAll('[data-ab-pick]').forEach(s => s.onchange = async () => { if (!s.value) return; if (!confirm(`${s.dataset.abPick} 選「${s.value === 'comp' ? '補休' : '加班費'}」？選定後不能更改。`)) { s.value = ''; return; } await setPick(uid, s.dataset.abPick, { pick: s.value }); });
  $('abOt').querySelectorAll('[data-ab-tsmc]').forEach(c => c.onchange = () => setPick(uid, c.dataset.abTsmc, c.checked ? { tsmc: true, pick: 'pay' } : null));
  $('abOtReset').onclick = async () => { if (!confirm('清除這段期間的加班費／補休選擇與台積進場標記？（僅測試版有此按鈕）')) return; const up = {}; rows.forEach(r => up[`attBeta/ot/${uid}/${r.date}`] = null); await update(ref(db), up); };
}
async function setPick(uid, date, v) { try { await set(ref(db, `attBeta/ot/${uid}/${date}`), v); } catch (e) { alert('儲存失敗：' + (e.message || e)); } }

// ── 到職日 ──
function renderStaff() {
  $('abStaff').innerHTML = `<div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>姓名</th><th>辦公室</th><th>到職日</th><th>${new Date().getFullYear() + 1} 特休</th></tr></thead><tbody>${members().map(([uid, u]) => {
    const saved = hireOf(uid), v = saved || guessHire(uid), e = A.entitle(v, new Date().getFullYear() + 1);
    return `<tr><td>${esc(u.name || u.email)}</td><td>${officeName(uid)}</td><td><input class="dr-in" type="date" data-ab-hire="${uid}" value="${v}" style="${!saved && v ? 'background:#3a3216' : ''}"></td><td>${v ? `${e.hours} h（${e.days} 天）` : '—'}</td></tr>`; }).join('')}</tbody></table></div>`;
}
async function saveStaff() {
  const up = {}; document.querySelectorAll('[data-ab-hire]').forEach(i => { up[`attBeta/staff/${i.dataset.abHire}/hire`] = i.value || null; });
  try { await update(ref(db), up); alert('已儲存'); } catch (e) { alert('儲存失敗：' + (e.message || e)); }
}

// ── Excel ──
const loadExcelJS = () => window.ExcelJS ? Promise.resolve() : new Promise((res, rej) => { const s = document.createElement('script'); s.src = EXCELJS_URL; s.onload = res; s.onerror = () => rej(new Error('Excel 元件載入失敗')); document.head.appendChild(s); });
const FONT = 'Microsoft YaHei Light', NAVY = 'FF1F3864', MID = 'FF2E75B6', YEL = 'FFFFF2CC';
const thin = { style: 'thin', color: { argb: 'FFA6A6A6' } }, BD = { top: thin, left: thin, bottom: thin, right: thin };
function hdr(ws, r, c1, c2, text, color = NAVY, size = 11) { ws.mergeCells(r, c1, r, c2); const c = ws.getCell(r, c1); c.value = text; c.font = { name: FONT, bold: true, color: { argb: 'FFFFFFFF' }, size }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; }
function row(ws, r, vals, opt = {}) { vals.forEach((v, i) => { const c = ws.getCell(r, i + 1); c.value = v; c.font = { name: FONT, size: 10, ...(opt.font || {}) }; c.border = BD; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; if (opt.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: opt.fill } }; }); }
async function download(wb, name) { const buf = await wb.xlsx.writeBuffer(); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }

const PRINT = (ws, orientation, lastCol, lastRow, titleRows) => {
  ws.pageSetup = { paperSize: 9, orientation, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.2, footer: 0.3 }, printArea: `A1:${lastCol}${lastRow}`, printTitlesRow: titleRows };
  ws.headerFooter = { oddFooter: '&C第 &P 頁，共 &N 頁' };
};
// 依欄寬估算列高（中文字約佔 2 個字元寬）
const fitH = (texts, widths, base = 18) => { let n = 1; texts.forEach((t, i) => { const w = widths[i] || 10, len = [...String(t ?? '')].reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 2 : 1), 0); n = Math.max(n, Math.ceil(len / Math.max(1, w - 1))); }); return Math.max(base, n * 15 + 4); };
const fillC = (c, argb) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } }; };
const labelC = c => { c.font = { name: FONT, size: 10, bold: true, color: { argb: 'FFFFFFFF' } }; fillC(c, MID); c.alignment = { horizontal: 'center', vertical: 'middle' }; c.border = BD; };
const valC = (c, v, align = 'center') => { c.value = v; c.font = { name: FONT, size: 10 }; c.alignment = { horizontal: align, vertical: 'middle', wrapText: true }; c.border = BD; };

async function exportCard(uid = $('abCardWho').value, Y = +$('abCardYear').value, L = null) {
  await loadExcelJS(); const wb = new window.ExcelJS.Workbook(), nm = cn(uid), ws = wb.addWorksheet(nm.slice(0, 30), { views: [{ showGridLines: false }] });
  const { b, ls, rows } = cardData(uid, Y);
  const W = [5, 11, 14, 22, 7, 21, 11, 9, 18]; ws.columns = W.map(w => ({ width: w }));
  hdr(ws, 1, 1, 9, `竑瑞科技股份有限公司　員工請假卡　${Y} 年度`, NAVY, 14); ws.getRow(1).height = 30;
  // 基本資料：兩列
  [['姓名', nm, '辦公室', officeName(uid), '到職日', fmtD(hireOf(uid))], ['特休年度', '1/1～12/31', '特休核給', hireOf(uid) ? `${b.ent.hours} 小時` : '—', '特休剩餘', hireOf(uid) ? `${Math.round((b.ent.hours - (b.used['特休'] || 0)) * 10) / 10} 小時` : '—']].forEach((vals, i) => {
    const r = 3 + i; const cols = [[1, 2], [3, 3], [4, 4], [5, 6], [7, 7], [8, 9]];
    cols.forEach(([a, z], j) => { if (a !== z) ws.mergeCells(r, a, r, z); const c = ws.getCell(r, a); if (j % 2 === 0) { c.value = vals[j]; labelC(c); } else valC(c, vals[j]); for (let k = a; k <= z; k++) ws.getCell(r, k).border = BD; });
    ws.getRow(r).height = 20;
  });
  fillC(ws.getCell(4, 5), YEL);
  ws.mergeCells(5, 1, 5, 9); const n5 = ws.getCell(5, 1); n5.value = `特休試算：${b.ent.why}（以人資核定為準）`; n5.font = { name: FONT, size: 9, color: { argb: 'FF595959' } }; n5.alignment = { vertical: 'middle', wrapText: true };
  hdr(ws, 7, 1, 9, '請假紀錄'); ws.getRow(7).height = 20;
  row(ws, 8, ['No.', '申請日期', '假別', '期間', '時數', '事由', '代理人', '類型', '狀態'], { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: MID }); ws.getRow(8).height = 20;
  let r = 9; const recs = ls.length ? ls : [];
  recs.forEach((l, i) => { const v = [i + 1, A.dstr(new Date(l.createdAt)).replace(/-/g, '/'), l.type, `${fmtDT(l.start)}～${fmtDT(l.end)}`, l.hours, l.reason, l.agent ? cn(l.agent) : '', A.KIND_LABEL[l.kind], A.STATUS_LABEL[l.st]];
    row(ws, r, v); ws.getCell(r, 6).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }; ws.getRow(r).height = fitH(v, W); r++; });
  for (let k = recs.length; k < 12; k++) { row(ws, r, ['', '', '', '', '', '', '', '', '']); ws.getRow(r).height = 20; r++; }
  r++; hdr(ws, r, 1, 9, '假別統計（本年度各假別的額度、已用與剩餘時數；已取消、退回協商不計）'); ws.getRow(r++).height = 20;
  row(ws, r, ['假別', '', '', '額度（小時）', '已用', '剩餘', '說明', '', ''], { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: MID }); ws.mergeCells(r, 1, r, 3); ws.mergeCells(r, 7, r, 9); ws.getRow(r++).height = 20;
  rows.forEach(x => { row(ws, r, [x.t, '', '', x.q ?? '—', x.used, x.left ?? '—', x.note, '', ''], x.left != null && x.left < 0 ? { fill: 'FFF4CCCC' } : {}); ws.mergeCells(r, 1, r, 3); ws.mergeCells(r, 7, r, 9);
    const nc = ws.getCell(r, 7); nc.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }; if (/待核對|待公告/.test(x.note)) fillC(nc, YEL); ws.getRow(r).height = fitH([x.note], [W[6] + W[7] + W[8]]); r++; });
  // 簽核欄（代理人：信件附件取該張假單；從假卡匯出取最近一張有代理人的假單）
  const lastAg = L ? L.agent : ([...ls].filter(x => x.agent && A.COUNTED(x.st)).sort((a, c) => c.createdAt - a.createdAt)[0] || {}).agent;
  const agentName = lastAg ? cn(lastAg) : '';
  r++; [['申請人', 1, 3], ['代理人', 4, 4], ['主管', 5, 6], ['管理部', 7, 8], ['總經理', 9, 9]].forEach(([k, a, z]) => { ws.mergeCells(r, a, r, z); ws.mergeCells(r + 1, a, r + 3, z);
    const c = ws.getCell(r, a); c.value = k; labelC(c); for (let rr = r; rr <= r + 3; rr++) for (let cc = a; cc <= z; cc++) ws.getCell(rr, cc).border = BD;
    const v = k === '代理人' ? agentName : signOf(uid)[k]; if (v) valC(ws.getCell(r + 1, a), v); });
  ws.getRow(r).height = 20; [1, 2, 3].forEach(i => { ws.getRow(r + i).height = 20; }); r += 4;
  r++; ws.mergeCells(r, 1, r, 9); const nt = ws.getCell(r, 1);
  nt.value = '說明：請假以小時計，依南北上班時間扣除午休 12:00–13:00。特休採曆年制，年度終結未休時數依勞基法施行細則第 24 條之 1 折發工資。補休須於當期（25 日至隔月 24 日）休畢，未休依原加班費率轉為加班費。';
  nt.font = { name: FONT, size: 9, color: { argb: 'FF595959' } }; nt.alignment = { vertical: 'top', wrapText: true }; ws.getRow(r).height = 32;
  PRINT(ws, 'portrait', 'I', r, '8:8');
  await download(wb, `${Y}_請假卡_${nm}.xlsx`);
}
async function exportOt() {
  if (!otView) return alert('請先選擇人員與期間');
  await loadExcelJS(); const { uid, P, rows, T } = otView, nm = cn(uid), wb = new window.ExcelJS.Workbook(), ws = wb.addWorksheet('加班單', { views: [{ showGridLines: false }] });
  const W = [12, 6, 26, 9, 10, 11, 9, 10, 13, 16]; ws.columns = W.map(w => ({ width: w }));
  hdr(ws, 1, 1, 10, '竑瑞科技　售後服務部　加班單', NAVY, 14); ws.getRow(1).height = 30;
  const info = [[1, 1, '姓名'], [2, 3, nm], [4, 4, '辦公室'], [5, 5, officeName(uid)], [6, 6, '期間'], [7, 8, P.label], [9, 9, '時薪（人資填）'], [10, 10, '']];
  info.forEach(([a, z, v], j) => { if (a !== z) ws.mergeCells(3, a, 3, z); const c = ws.getCell(3, a); if (j % 2 === 0) { c.value = v; labelC(c); } else valC(c, v); for (let k = a; k <= z; k++) ws.getCell(3, k).border = BD; });
  fillC(ws.getCell(3, 10), YEL); ws.getRow(3).height = 22;
  row(ws, 5, ['日期', '星期', '日報時段', '加班\n(小時)', 'A 平日\n前2小時', 'B 平日\n第3小時起', 'C 假日', 'D 台積\n假日進場', '加班費／補休', '備註'], { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: NAVY }); ws.getRow(5).height = 32;
  let r = 6;
  rows.forEach(x => { const pay = x.pick !== 'comp'; const v = [fmtD(x.date), WK[x.dow], x.times, x.ot, pay ? x.A || '' : '', pay ? x.B || '' : '', pay ? x.C || '' : '', x.D || '', x.tsmc ? '加班費（2000）' : x.pick === 'comp' ? '補休' : '加班費', x.sunday ? '週日例假出勤' : ''];
    row(ws, r, v, x.dow === 6 ? { fill: 'FFDDEBF7' } : x.dow === 0 ? { fill: 'FFFCE4E4' } : {}); ws.getRow(r).height = fitH(v, W); r++; });
  if (T.comp.convH) { row(ws, r, ['', '', '未休補休轉加班費', T.comp.convH, T.comp.conv.A || '', T.comp.conv.B || '', T.comp.conv.C || '', '', '期間結束轉入', ''], { fill: YEL }); ws.getRow(r++).height = 20; }
  if (!rows.length) { row(ws, r, ['', '', '本期無加班', '', '', '', '', '', '', '']); ws.getRow(r++).height = 20; }
  const t = r; row(ws, t, ['合計', '', '', T.total, T.A, T.B, T.C, T.D, '', ''], { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: MID }); ws.mergeCells(t, 1, t, 3); ws.getRow(t).height = 22;
  r = t + 2;
  const sum = [['本期加班總時數', `${T.total} 小時${T.total > A.OT_CAP ? '（超過 46 小時上限）' : ''}`], ['加權時數＝A×1.33＋B×1.66＋C×2', T.weighted], ['台積電假日進場', `${T.D} 次＝${T.tsmcAmt.toLocaleString()} 元`], ['★ 加班費合計＝加權時數 × 時薪＋台積電假日進場', null], ['補休（取得／已休）', `${T.comp.earned}／${T.comp.used} 小時`]];
  const sStart = r;
  sum.forEach(([k, v], i) => { ws.mergeCells(r, 1, r, 4); ws.mergeCells(r, 5, r, 6); const a = ws.getCell(r, 1), c = ws.getCell(r, 5);
    a.value = k; a.font = { name: FONT, size: 10, bold: i === 3 }; a.alignment = { vertical: 'middle' }; for (let k2 = 1; k2 <= 6; k2++) ws.getCell(r, k2).border = BD;
    c.font = { name: FONT, size: 10, bold: i === 3 }; c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.value = i === 3 ? { formula: `IF(J3="","（待人資填入時薪）",ROUND(${T.weighted}*J3+${T.tsmcAmt},0))` } : v; if (i === 3) { c.numFmt = '#,##0'; fillC(c, 'FFE2EFDA'); }
    ws.getRow(r).height = 20; r++; });
  // 簽名欄
  [['申請人', 7, 8], ['主管', 9, 9], ['管理部', 10, 10]].forEach(([k, a, z]) => { if (a !== z) { ws.mergeCells(sStart, a, sStart, z); ws.mergeCells(sStart + 1, a, sStart + 4, z); } else ws.mergeCells(sStart + 1, a, sStart + 4, a);
    const c = ws.getCell(sStart, a); c.value = k; labelC(c); for (let rr = sStart; rr <= sStart + 4; rr++) for (let cc = a; cc <= z; cc++) ws.getCell(rr, cc).border = BD;
    const v = signOf(uid)[k]; if (v) valC(ws.getCell(sStart + 1, a), v); });
  r++; ws.mergeCells(r, 1, r, 10); const nt = ws.getCell(r, 1);
  nt.value = '費率：平日前 2 小時 1.33、第 3 小時起 1.66、假日 2 倍；台積電假日進場當日 2,000 元不論時數，不得選補休。工時依日報，單日超過 6 小時扣 1 小時午休；工作日超過 8 小時的部分為加班。';
  nt.font = { name: FONT, size: 9, color: { argb: 'FF595959' } }; nt.alignment = { vertical: 'top', wrapText: true }; ws.getRow(r).height = 30;
  PRINT(ws, 'landscape', 'J', r, '5:5');
  await download(wb, `${P.from.replace(/-/g, '')}-${P.to.replace(/-/g, '')}_加班單_${nm}.xlsx`);
}

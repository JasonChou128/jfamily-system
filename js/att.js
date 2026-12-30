// J Family v2.12 — 差勤（請假＋加班）正式版
// 資料：att/staff 到職日、att/mail 收件人、att/leaves/{uid}/{id} 假單（只有本人與主管讀得到）、att/ot/{uid}/{date} 加班費／補休選擇、
//       att/pending/{id} 待核准索引、att/outbox 寄信佇列（由 24 小時 PC 的 att-mail.js 寄出）、att/cycles/{期別}/{uid} 主管確認加班
// 整天假生效後同步到 leave/{id}（只有日期與假別，給日報、週報、每日彙整與撞假提醒使用）
// 請假自 2027/1/1 起、加班自 2026/12/25 起；差勤年度為前一年 12/25 至當年 12/24（2027 為 1/1～12/24）
import { db, today } from './config.js';
import { ref, get, set, push, update, remove, onValue } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import * as A from './att-core.js?v=2.17.1';
import * as XL from './att-xlsx.js?v=2.17.1';

const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtD = s => s ? s.slice(0, 10).replace(/-/g, '/') : '';
const fmtDT = s => s ? `${s.slice(5, 10).replace('-', '/')} ${s.slice(11, 16)}` : '';
const WK = '日一二三四五六';

let me = null, users = {}, cal = { holidays: {}, workdays: {}, closures: {} }, B = { staff: {}, leaves: {}, ot: {}, mail: null, cycles: {} }, mirror = {};
let customers = null;   // master/customers；null＝尚未讀到（先不判斷台積）
let started = false, otView = null, boss = false, canApprove = false;   // boss＝可看全部與管理（主管或 attMgr）；canApprove＝只有主管能核准／退回

const tierNum = uid => { const u = users[uid] || {}, t = Number(u.tier); return t >= 1 && t <= 4 ? t : (u.role === 'admin' ? 4 : 1); };
// 差勤名單：工程師與主管；助理（等級 2、3）暫不使用
const members = () => Object.entries(users).filter(([uid, u]) => u && (u.role === 'admin' || u.role === 'eng') && ![2, 3].includes(tierNum(uid))).sort((a, b) => (a[1].name || '').localeCompare(b[1].name || '', 'zh-Hant'));
const uname = uid => (users[uid] && (users[uid].name || users[uid].email)) || '（未知）';
const cn = uid => (users[uid] && (users[uid].cname || users[uid].name || users[uid].email)) || '（未知）';
const office = uid => (users[uid] && users[uid].office) === 'tn' ? 'tn' : 'tf';
const officeName = uid => office(uid) === 'tn' ? '南部' : '北部';
const bossUid = () => (Object.keys(users).find(k => (users[k].role === 'admin' || users[k].role === 'eng') && tierNum(k) === 4)) || me.uid;
const bossEmail = () => (users[bossUid()] && users[bossUid()].email) || '';
const hireOf = uid => (B.staff[uid] && B.staff[uid].hire) || '';
const findUser = keys => { const e = Object.entries(users).find(([, u]) => keys.some(k => ((u.name || '') + ' ' + (u.cname || '') + ' ' + (u.email || '')).toLowerCase().includes(k))); return e ? e[1].email : ''; };
const leaves = () => Object.entries(B.leaves || {}).flatMap(([uid, o]) => Object.entries(o || {}).map(([id, l]) => ({ id, ...l, uid: l.uid || uid, st: A.leaveStatus(l, Date.now()) })));
const ctx = () => XL.makeCtx({ users, staff: B.staff, leavesList: leaves().map(({ st, ...l }) => l), picks: B.ot, cal, bossUid: bossUid(), today, reportsFor: readReports, customers });
const isHoliday = s0 => !!(cal.holidays[s0.slice(0, 4)] && cal.holidays[s0.slice(0, 4)][s0]);
const isWorkday = s0 => { if (cal.workdays[s0.slice(0, 4)] && cal.workdays[s0.slice(0, 4)][s0]) return true; const g = new Date(s0 + 'T00:00:00').getDay(); return g !== 0 && g !== 6 && !isHoliday(s0); };
const isWorkdayFor = (uid, s0) => { if (!isWorkday(s0)) return false; const c = cal.closures[s0]; return !(c && (c.scope === 'all' || c.scope === office(uid) || c.scope === 'uid:' + uid)); };
const curYear = () => Math.max(A.FIRST_YEAR, A.attYearOf(today()));

export function startAtt(user) {
  me = user; canApprove = Number(user.tier) === 4 || (user.role === 'admin' && !user.tier);
  boss = canApprove || user.attMgr === true;   // v2.15.0：Phyllis 等差勤管理者（users/{uid}/attMgr）
  if (started) return; started = true;
  injectUi();
  onValue(ref(db, 'users'), s => { users = s.val() || {}; renderAll(); });
  onValue(ref(db, 'leave'), s => { mirror = s.val() || {}; renderForm(); });
  onValue(ref(db, 'master/customers'), s => { customers = s.val() || {}; renderAll(); }, () => {});   // v2.13.0 判斷台積電外勤
  Promise.all(['holidays', 'workdays', 'closures'].map(k => get(ref(db, k)).then(s => { cal[k] = s.val() || {}; }).catch(() => {}))).then(renderAll);
  const err = e => { $('abErr').hidden = false; $('abErr').textContent = '無法讀取差勤資料：' + (e.message || e); };
  const after = () => renderAll();   // renderAll 內會排程重算加班（v2.12.9）
  if (boss) onValue(ref(db, 'att'), s => { B = { staff: {}, leaves: {}, ot: {}, mail: null, cycles: {}, ...(s.val() || {}) }; after(); }, err);
  else {
    onValue(ref(db, 'att/staff'), s => { B.staff = s.val() || {}; after(); }, err);
    onValue(ref(db, `att/leaves/${user.uid}`), s => { B.leaves = { [user.uid]: s.val() || {} }; after(); }, err);
    onValue(ref(db, `att/ot/${user.uid}`), s => { B.ot = { [user.uid]: s.val() || {} }; after(); }, err);
    onValue(ref(db, 'att/mail'), s => { B.mail = s.val(); }, () => {});
  }
}

function injectUi() {
  const st = document.createElement('style');
  st.textContent = `.ab-note{background:#13263f;border:1px solid #2E75B6;color:#bcd6f5;border-radius:8px;padding:10px 14px;font-size:13px;margin-bottom:16px;line-height:1.7}
.ab-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin:8px 0 14px}.ab-kpi{background:var(--surface2);border-radius:8px;padding:10px}.ab-kpi b{display:block;font-size:20px}.ab-kpi span{font-size:12px;color:var(--text-muted)}
.ab-warn{background:#2a2410;color:#e8c14a;border-radius:8px;padding:8px 12px;font-size:13px;margin:8px 0}.ab-bad{background:#3a1515;color:#ff8a80;border-radius:8px;padding:8px 12px;font-size:13px;margin:8px 0}
.ab-tag{display:inline-block;font-size:11px;padding:2px 8px;border-radius:10px;background:var(--surface3);margin-left:4px}.ab-tag.y{background:#5c4d1a;color:#ffe08a}.ab-tag.r{background:#5c1a1a;color:#ffb3b3}.ab-tag.g{background:#17402f;color:#8de0b8}
.ab-tbl td,.ab-tbl th{padding:6px 8px;font-size:12px;white-space:nowrap}.ab-tbl tr.sat td{background:rgba(76,141,246,.08)}.ab-tbl tr.sun td{background:rgba(229,72,77,.10)}
.ab-mail{background:var(--surface2);border-radius:8px;padding:12px;font-size:13px;line-height:1.8;white-space:pre-wrap}.ab-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}`;
  document.head.appendChild(st);
  const tab = document.createElement('div');
  tab.className = 'nav-tab'; tab.dataset.tab = 'att'; tab.textContent = '🗓 差勤';
  tab.onclick = () => window.switchTab('att', tab);
  const admin = document.getElementById('adminTab'), fuel = document.querySelector('.nav-tab[data-tab="fuel"]');
  if (fuel) fuel.after(tab); else admin.parentNode.insertBefore(tab, admin);
  const p = document.createElement('div'); p.className = 'panel'; p.id = 'panel-att';
  document.getElementById('panel-admin').parentNode.appendChild(p);
  p.innerHTML = `
  <div class="ab-note">🗓 <b>差勤系統</b>：請假自 2027/1/1 起、加班自 2026/12/25 起由本系統計算。送出假單後，系統會自動寄信通知（事前請假經主管核准後寄出）。${boss ? '' : '加班時數依日報計算，請在「加班」分頁選擇加班費或補休，選定後不能更改。'}</div>
  <div class="ab-bad" id="abErr" hidden></div>
  <div class="card"><div class="card-title"><span>📝 請假單</span>${boss ? '<span class="dr-hint">主管可代同仁填寫</span>' : ''}</div>
    <div class="dr-grid"><div class="form-group" ${boss ? '' : 'hidden'}><label>請假人</label><select class="dr-in" id="abWho"></select></div><div class="form-group"><label>假別</label><select class="dr-in" id="abType">${A.TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
    <div class="form-group"><label>代理人</label><select class="dr-in" id="abAgent"></select></div></div>
    <div id="abBal"></div>
    <div class="dr-grid"><div class="form-group"><label>開始</label><input class="dr-in" type="datetime-local" id="abStart"></div><div class="form-group"><label>結束</label><input class="dr-in" type="datetime-local" id="abEnd"></div></div>
    <div class="ab-row" style="margin:-4px 0 6px"><span class="dr-hint">快速帶入（依請假人的上班時間）：</span><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="day">一天</button><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="am">上午</button><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="pm">下午</button></div>
    <div class="dr-hint" id="abCalc" style="margin:6px 0"></div>
    <div class="form-group"><label>事由</label><textarea class="dr-in" id="abReason" rows="2"></textarea></div>
    <div id="abConflict"></div>
    <div class="ab-row" style="justify-content:space-between"><span class="dr-hint" id="abFlow"></span><button class="btn btn-primary" id="abSubmit">送出假單</button></div></div>
  <div class="card"><div class="card-title"><span>${boss ? '✅ 假單與核准' : '📄 我的假單'}</span><span class="ab-row"><select class="dr-in" id="abListYear" style="width:auto"></select>${boss ? '<select class="dr-in" id="abListFilter" style="width:auto"><option value="">全部</option><option value="pending">待核准</option></select>' : ''}</span></div><div id="abList"></div></div>
  <div class="card"><div class="card-title"><span>🗂 個人年度假卡</span><span class="ab-row">${boss ? '<button class="btn btn-ghost btn-sm" id="abCardAll">全部同仁匯出</button>' : ''}<button class="btn btn-primary btn-sm" id="abCardXlsx">匯出 Excel</button></span></div>
    <div class="dr-grid"><div class="form-group" ${boss ? '' : 'hidden'}><label>人員</label><select class="dr-in" id="abCardWho"></select></div><div class="form-group"><label>差勤年度</label><select class="dr-in" id="abCardYear"></select></div></div><div id="abCard"></div></div>
  <div class="card"><div class="card-title"><span>⏱ 加班（依日報自動計算）</span><button class="btn btn-primary btn-sm" id="abOtXlsx">匯出加班單 Excel</button></div>
    <div class="dr-grid"><div class="form-group" ${boss ? '' : 'hidden'}><label>人員</label><select class="dr-in" id="abOtWho"></select></div><div class="form-group"><label>期間</label><select class="dr-in" id="abOtMode"><option value="cycle">依週期（25 日～隔月 24 日）</option><option value="range">自訂日期區間</option></select></div>
    <div class="form-group" id="abOtCycBox"><label>週期</label><select class="dr-in" id="abOtCyc"></select></div><div class="form-group" id="abOtFromBox" hidden><label>起始日</label><input class="dr-in" type="date" id="abOtFrom"></div><div class="form-group" id="abOtToBox" hidden><label>結束日</label><input class="dr-in" type="date" id="abOtTo"></div></div>
    <div id="abOt"><p class="dr-hint">讀取中…</p></div></div>
  ${boss ? `<div class="card"><div class="card-title"><span>📋 加班週期確認（寄給管理部）</span><span class="ab-row"><select class="dr-in" id="abCycKey" style="width:auto"></select><button class="btn btn-primary btn-sm" id="abCycSend">寄出本期加班單</button></span></div>
    <p class="dr-hint" style="margin-bottom:8px">每期 24 日結束後，25 日會寄提醒給您；27 日 08:00 系統自動把本期加班單寄給管理部（未確認者在信中標示「主管未確認」）。本期結束後才能確認；也可以全部確認後提前寄出。1 月期（12/25～1/24）另附上一年度特休結算。</p><div id="abCyc"></div></div>
  <div class="card"><div class="card-title"><span>📧 請假通知收件人</span><button class="btn btn-primary btn-sm" id="abMailSave">儲存收件人</button></div>
    <div class="form-group"><label>收件人（請假者本人會自動加入；多位以逗號分隔）</label><input class="dr-in" id="abMailTo"></div>
    <div class="form-group"><label>副本</label><input class="dr-in" id="abMailCc"></div>
    <p class="dr-hint">事前請假的「待核准」通知只寄給主管本人。加班單與年度結算的收件人、副本與請假通知相同（不含請假者本人）。</p></div>
  <div class="card"><div class="card-title"><span>👥 人員到職日（特休計算用）</span><button class="btn btn-primary btn-sm" id="abStaffSave">儲存</button></div><div id="abStaff"></div></div>` : ''}
  <div class="modal-overlay" id="abMailModal"><div class="modal" style="max-width:620px"><div class="modal-title" id="abMailTitle">📧 通知信</div><div id="abMailBody"></div><div class="modal-actions"><button class="btn btn-ghost" onclick="closeModal('abMailModal')">關閉</button></div></div></div>`;
  const cy = curYear(), ys = [cy - 1, cy, cy + 1].filter(y => y >= A.FIRST_YEAR).map(y => `<option value="${y}" ${y === cy ? 'selected' : ''}>${y}（${A.attYear(y).label}）</option>`).join('');
  $('abListYear').innerHTML = ys; $('abCardYear').innerHTML = ys;
  const cyc = []; const k = A.cycleOf(today() < A.OT_START ? A.OT_START : today()).key;
  for (let i = -6; i <= 1; i++) { const d = new Date(+k.slice(0, 4), +k.slice(5) - 1 + i, 1), c = A.cycleByKey(`${d.getFullYear()}-${A.pad(d.getMonth() + 1)}`); if (c.to >= A.OT_START) cyc.push(c); }
  const opts = cyc.map(c => `<option value="${c.key}" ${c.key === k ? 'selected' : ''}>${c.label}</option>`).join('');
  $('abOtCyc').innerHTML = opts; if (boss) { $('abCycKey').innerHTML = opts; const prev = cyc.filter(c => c.to < today()).pop(); if (prev) $('abCycKey').value = prev.key; }
  ['abWho', 'abType', 'abStart', 'abEnd'].forEach(id => $(id).addEventListener('input', renderForm));
  $('abSubmit').onclick = submitLeave;
  $('abListYear').onchange = renderList; if (boss) $('abListFilter').onchange = renderList;
  ['abCardWho', 'abCardYear'].forEach(id => $(id).onchange = renderCard);
  $('abCardXlsx').onclick = () => exportCard().catch(e => alert('匯出失敗：' + (e.message || e)));
  ['abOtWho', 'abOtCyc', 'abOtFrom', 'abOtTo'].forEach(id => $(id).onchange = loadOt);
  $('abOtMode').onchange = () => { const r = $('abOtMode').value === 'range'; $('abOtCycBox').hidden = r; $('abOtFromBox').hidden = !r; $('abOtToBox').hidden = !r; loadOt(); };
  $('abOtXlsx').onclick = () => exportOt().catch(e => alert('匯出失敗：' + (e.message || e)));
  if (boss) {
    $('abCardAll').onclick = () => exportAllCards().catch(e => alert('匯出失敗：' + (e.message || e)));
    $('abStaffSave').onclick = saveStaff; $('abMailSave').onclick = saveMailCfg;
    $('abCycKey').onchange = renderCycles; $('abCycSend').onclick = sendCycle;
  }
  document.querySelectorAll('[data-ab-quick]').forEach(b => b.onclick = () => quick(b.dataset.abQuick));
  $('abWho').addEventListener('change', () => { const d1 = ($('abStart').value || '').slice(0, 10), d2 = ($('abEnd').value || '').slice(0, 10); if (d1 && isDefaultTimes()) setTimes(d1, d2, 'day'); });
  const first = A.addDays(today(), 1) < A.LEAVE_START ? A.LEAVE_START : A.addDays(today(), 1);
  quick('day', isWorkday(first) ? first : nextWorkday(first));
  setupV2();
}
const nextWorkday = d => { for (let i = 0; i < 14 && !isWorkday(d); i++) d = A.addDays(d, 1); return d; };

function fillSelect(id, withMe, blank) {
  const el = $(id), cur = el.value;
  el.innerHTML = (blank ? '<option value="">（無）</option>' : '') + members().map(([uid, u]) => `<option value="${uid}">${esc(u.name || u.email)}</option>`).join('');
  el.value = !boss && withMe ? me.uid : (cur && [...el.options].some(o => o.value === cur) ? cur : (withMe ? me.uid : el.options[0]?.value || ''));
}
function renderAll() {
  if (!started || !$('abWho')) return;
  ['abWho', 'abCardWho', 'abOtWho'].forEach(id => fillSelect(id, true)); fillSelect('abAgent', false, true);
  renderForm(); renderList(); renderCard();
  if (boss) { renderStaff(); renderMailCfg(); }
  recalc(); sumSoon();
  { const t = [($('abStart').value || '').slice(11), ($('abEnd').value || '').slice(11)], oh = A.OFFICE_HOURS[office($('abWho').value)];
    if (oh && Object.values(A.OFFICE_HOURS).some(o => o.s === t[0] && o.e === t[1]) && (t[0] !== oh.s || t[1] !== oh.e)) setTimes($('abStart').value.slice(0, 10), $('abEnd').value.slice(0, 10), 'day'); }
}

// ── 請假單 ──
function renderForm() {
  const uid = $('abWho') && $('abWho').value; if (!uid) return;
  const s = $('abStart').value, e = $('abEnd').value, Y = Math.max(A.FIRST_YEAR, A.attYearOf((s || today()).slice(0, 10))), X = ctx(), b = X.balances(uid, Y), hire = hireOf(uid);
  $('abBal').innerHTML = `<div class="ab-kpis">
    <div class="ab-kpi"><span>特休剩餘（${Y}）</span><b>${hire ? b.annual + ' h' : '—'}</b><span>${hire ? `核給 ${b.ent.hours} h` : '尚未設定到職日'}</span></div>
    <div class="ab-kpi"><span>補休</span><b id="abCompBal">…</b><span>本期 24 日前休完</span></div>
    <div class="ab-kpi"><span>病假已用</span><b>${b.used['病假（未住院）'] || 0} h</b><span>上限 240 h</span></div>
    <div class="ab-kpi"><span>事假已用</span><b>${Math.round(((b.used['事假'] || 0) + (b.used['家庭照顧假'] || 0)) * 10) / 10} h</b><span>上限 112 h</span></div></div>`;
  const cd = s ? s.slice(0, 10) : today();
  (cd >= A.OT_START ? X.compAvail(uid, cd) : Promise.resolve(0)).then(v => { const el = $('abCompBal'); if (el) el.textContent = v + ' h'; }).catch(() => {});
  const h = A.leaveHours(s, e, office(uid), d => isWorkdayFor(uid, d)), kind = s ? A.leaveKind(s, today()) : 'pre';
  const type = $('abType').value; let after = '';
  if (type === '特休' && hire) after = `・送出後特休剩 ${Math.round((b.annual - h) * 10) / 10} h${b.annual - h < 0 ? '（<b style="color:#ff8a80">超過額度</b>）' : ''}`;
  $('abCalc').innerHTML = s && e ? `時數：<b>${h} 小時</b>（${Math.round(h / 8 * 100) / 100} 天）・${officeName(uid)} ${A.OFFICE_HOURS[office(uid)].s}–${A.OFFICE_HOURS[office(uid)].e}，已扣午休、跳過假日${after}` : '';
  $('abFlow').textContent = kind === 'pre' ? '事前申請：主管核准後寄出通知（附個人假卡）' : kind === 'same' ? '當天臨時：送出後直接寄出通知' : '補假單：送出後直接寄出通知';
  // 撞假：讀同步到 leave 的整天假（只有日期與假別）
  const days = []; if (s && e) for (let d = s.slice(0, 10); d <= e.slice(0, 10); d = A.addDays(d, 1)) if (isWorkdayFor(uid, d)) days.push(d);
  const hits = Object.values(mirror).filter(l => l && l.uid !== uid && office(l.uid) === office(uid) && days.some(d => d >= l.from && d <= l.to));
  $('abConflict').innerHTML = hits.length ? `<div class="ab-warn">⚠️ 同一期間${officeName(uid)}已有人請假：${hits.map(l => `${esc(uname(l.uid))} ${fmtD(l.from)}${l.to !== l.from ? '–' + fmtD(l.to) : ''}`).join('、')}，請先協調（不擋送出）</div>` : '';
}
async function submitLeave() {
  const uid = $('abWho').value, s = $('abStart').value, e = $('abEnd').value, type = $('abType').value, reason = $('abReason').value.trim();
  if (!s || !e || e <= s) return alert('請確認開始與結束時間');
  if (s.slice(0, 10) < A.LEAVE_START) return alert(`差勤系統自 ${fmtD(A.LEAVE_START)} 起計入；${fmtD(A.LEAVE_START)} 以前的假請洽主管登記。`);
  const hours = A.leaveHours(s, e, office(uid), d => isWorkdayFor(uid, d));
  if (!hours) return alert('這段期間沒有工作時數（可能都是假日或下班時間）');
  if (!reason) return alert('請填寫事由');
  const X = ctx();
  if (type === '補休') {
    const c1 = A.cycleOf(s.slice(0, 10)), c2 = A.cycleOf(e.slice(0, 10));
    if (c1.key !== c2.key) return alert(`補休不能跨期：本期到 ${fmtD(c1.to)} 為止。請拆成兩張假單，${fmtD(c1.to)} 以前用本期補休，${fmtD(c2.from)} 以後用下一期補休。`);
    if (today() > A.addDays(c1.to, 3)) return alert(`${c1.label} 已結算，未休補休已轉為加班費，不能再申請這一期的補休。`);
    const av = await X.compAvail(uid, s.slice(0, 10)); if (hours > av) return alert(`本期補休餘額只有 ${av} 小時`);
  }
  const kind = A.leaveKind(s, today()), now = Date.now();
  if (!confirm(`送出 ${cn(uid)} ${type} ${fmtDT(s)}～${fmtDT(e)}，共 ${hours} 小時？\n${kind === 'pre' ? '事前申請：主管核准後寄出通知。' : '送出後會直接寄出通知給管理部。'}`)) return;
  const L = { uid, type, start: s, end: e, hours, reason, agent: $('abAgent').value || '', kind, createdAt: now, createdBy: me.uid, status: kind === 'pre' ? 'pending' : 'sent' };
  if (kind === 'pre') L.autoAt = A.autoSendAt(now, s, d => isWorkdayFor(uid, d));
  try {
    const r = push(ref(db, `att/leaves/${uid}`)); await set(r, L);
    if (L.status === 'sent') await writeMirror(r.key, L);
    else await set(ref(db, `att/pending/${r.key}`), { uid, autoAt: L.autoAt });   // 給 24 小時 PC 檢查逾時自動寄出
    await queue({ type: 'leave', uid, leaveId: r.key, mode: kind === 'pre' ? 'ask' : 'send' });
    $('abReason').value = ''; showMail({ id: r.key, ...L, st: L.status }, kind === 'pre' ? 'ask' : 'send', true);
  } catch (err) { alert('送出失敗：' + (err.message || err)); }
}
async function writeMirror(id, L) { const m = A.mirrorOf(L, id, d => isWorkdayFor(L.uid, d), me.uid); if (m) await set(ref(db, `leave/${id}`), m); }
async function queue(o) { await set(push(ref(db, 'att/outbox')), { ...o, by: me.uid, at: Date.now() }); }

// 快速帶入：一天／上午／下午，依請假人辦公室的上班時間
function setTimes(d1, d2, mode) {
  const oh = A.OFFICE_HOURS[office($('abWho').value)] || A.OFFICE_HOURS.tf;
  const s = mode === 'pm' ? A.LUNCH.e : oh.s, e = mode === 'am' ? A.LUNCH.s : oh.e;
  $('abStart').value = `${d1}T${s}`; $('abEnd').value = `${d2 || d1}T${e}`; renderForm();
}
function quick(mode, d) { const d1 = d || ($('abStart').value || '').slice(0, 10) || A.addDays(today(), 1); setTimes(d1, mode === 'day' && ($('abEnd').value || '').slice(0, 10) > d1 ? $('abEnd').value.slice(0, 10) : d1, mode); }
function isDefaultTimes() { const t = [($('abStart').value || '').slice(11), ($('abEnd').value || '').slice(11)]; return Object.values(A.OFFICE_HOURS).some(o => [o.s, A.LUNCH.e].includes(t[0]) && [o.e, A.LUNCH.s].includes(t[1])); }

// ── 通知信（內容與 24 小時 PC 寄出的相同）──
const splitMails = v => String(v || '').split(/[,，;；\s]+/).map(x => x.trim()).filter(x => x.includes('@'));
function mailDefaults() { return { to: A.MAIL.to.join(', '), cc: [...A.MAIL.cc, bossEmail(), findUser(['翁婕芸', 'phyllis'])].filter(Boolean).join(', ') }; }
function mailCfg() { const c = { ...mailDefaults(), ...(B.mail || {}) }; return { to: splitMails(c.to), cc: splitMails(c.cc) }; }
function renderMailCfg() { const c = { ...mailDefaults(), ...(B.mail || {}) }; if (document.activeElement !== $('abMailTo')) $('abMailTo').value = c.to; if (document.activeElement !== $('abMailCc')) $('abMailCc').value = c.cc; }
async function saveMailCfg() { try { await set(ref(db, 'att/mail'), { to: $('abMailTo').value.trim(), cc: $('abMailCc').value.trim() }); alert('已儲存收件人'); } catch (e) { alert('儲存失敗：' + (e.message || e)); } }
function showMail(L, mode, queued) {
  const M = mailCfg(), m = A.composeMail(L, mode, { who: cn(L.uid), selfEmail: (users[L.uid] && users[L.uid].email) || '', agentName: L.agent ? cn(L.agent) : '', to: M.to, cc: M.cc, bossEmail: bossEmail(),
    autoAtText: L.autoAt ? new Date(L.autoAt).toLocaleString('zh-TW', { hour12: false }) : '' });
  $('abMailTitle').textContent = queued ? '📧 已送出，系統將在幾分鐘內寄出這封信' : '📧 通知信內容';
  $('abMailBody').innerHTML = `<div class="ab-mail"><b>收件：</b>${esc(m.to.join('、'))}\n<b>副本：</b>${esc(m.cc.join('、') || '（無）')}\n<b>主旨：</b>${esc(m.subject)}\n\n${esc(m.text)}</div>`;
  $('abMailModal').classList.add('open');
}

// ── 假單列表 ──
function renderList() {
  const Y = +$('abListYear').value, P = A.attYear(Y), f = boss ? $('abListFilter').value : '';
  const ls = leaves().filter(l => l.start.slice(0, 10) >= P.from && l.start.slice(0, 10) <= P.to && (!f || l.st === f) && (boss || l.uid === me.uid)).sort((a, b) => b.createdAt - a.createdAt);
  if (!ls.length) { $('abList').innerHTML = '<p class="dr-hint">沒有假單</p>'; return; }
  const tagc = { pending: 'y', auto: 'r', returned: 'r', approved: 'g', sent: 'g', cancelled: '' };
  $('abList').innerHTML = `<div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>申請</th><th>請假人</th><th>假別</th><th>期間</th><th>時數</th><th>類型</th><th>狀態</th><th></th></tr></thead><tbody>${ls.map(l => `<tr>
    <td>${A.dstr(new Date(l.createdAt)).replace(/-/g, '/')}</td><td>${esc(uname(l.uid))}</td><td>${esc(l.type)}</td><td>${fmtDT(l.start)}–${fmtDT(l.end)}</td><td>${l.hours}</td><td>${A.KIND_LABEL[l.kind]}</td>
    <td><span class="ab-tag ${tagc[l.st] || ''}">${A.STATUS_LABEL[l.st]}</span>${l.st === 'pending' ? `<div class="dr-hint">逾時自動寄出：${new Date(l.autoAt).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>` : ''}</td>
    <td class="ab-row">${l.st === 'pending' && canApprove ? `<button class="btn btn-primary btn-sm" data-ab-act="approve" data-id="${l.id}" data-uid="${l.uid}">核准</button><button class="btn btn-ghost btn-sm" data-ab-act="return" data-id="${l.id}" data-uid="${l.uid}">退回協商</button>` : ''}
      <button class="btn btn-ghost btn-sm" data-ab-act="mail" data-id="${l.id}" data-uid="${l.uid}">信件</button>${!['cancelled', 'returned'].includes(l.st) && (boss || l.start.slice(0, 10) > today()) ? `<button class="btn btn-ghost btn-sm" data-ab-act="cancel" data-id="${l.id}" data-uid="${l.uid}">取消</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  $('abList').querySelectorAll('[data-ab-act]').forEach(b => b.onclick = () => act(b.dataset.abAct, b.dataset.id));
}
async function act(a, id) {
  const L = leaves().find(x => x.id === id); if (!L) return;
  if (a === 'mail') return showMail(L, L.st === 'pending' ? 'ask' : L.st === 'returned' ? 'return' : L.st === 'cancelled' ? 'cancel' : L.st === 'auto' ? 'auto' : 'send');
  if ((a === 'approve' || a === 'return') && !canApprove) { alert('只有主管能核准或退回假單'); return; }
  const st = { approve: 'approved', return: 'returned', cancel: 'cancelled' }[a];
  const was = L.st, sent = ['sent', 'approved', 'auto'].includes(was);
  if (a === 'cancel' && !confirm(`取消 ${cn(L.uid)} ${L.type} ${fmtDT(L.start)}～${fmtDT(L.end)}？${sent ? '\n已通知過的假單，系統會再寄一封取消通知。' : ''}`)) return;
  if (a === 'return' && !confirm('退回協商？系統會寄信通知本人與管理部。')) return;
  try {
    await update(ref(db, `att/leaves/${L.uid}/${id}`), { status: st, decidedAt: Date.now(), decidedBy: me.uid });
    if (was === 'pending') await remove(ref(db, `att/pending/${id}`)).catch(() => {});
    if (a === 'approve') await writeMirror(id, L);
    if (a === 'cancel') { if (mirror[id]) await remove(ref(db, `leave/${id}`)); if (sent) await queue({ type: 'leave', uid: L.uid, leaveId: id, mode: 'cancel' }); }
    if (a === 'approve') await queue({ type: 'leave', uid: L.uid, leaveId: id, mode: 'send' });
    if (a === 'return') await queue({ type: 'leave', uid: L.uid, leaveId: id, mode: 'return' });
    if (a !== 'cancel' || sent) showMail({ ...L, status: st, st }, a === 'approve' ? 'send' : a, true);
  } catch (e) { alert('更新失敗：' + (e.message || e)); }
}

// ── 個人假卡 ──
function renderCard() {
  const uid = $('abCardWho').value, Y = +$('abCardYear').value; if (!uid) return;
  const { b, ls, rows } = ctx().cardData(uid, Y);
  $('abCard').innerHTML = `<p class="dr-hint">到職日 ${fmtD(hireOf(uid)) || '（未設定）'}・${officeName(uid)}・${A.attYear(Y).label} 特休核給 <b>${hireOf(uid) ? b.ent.hours + ' h' : '—'}</b>（${b.ent.why}）</p>
  <div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>假別</th><th>額度(h)</th><th>已用(h)</th><th>剩餘(h)</th><th>說明</th></tr></thead><tbody>${rows.filter(r => r.used || r.q != null).map(r => `<tr><td>${r.t}</td><td>${r.q ?? '—'}</td><td>${r.used}</td><td ${r.left != null && r.left < 0 ? 'style="color:#ff8a80"' : ''}>${r.left ?? '—'}</td><td>${esc(r.note)}</td></tr>`).join('')}</tbody></table></div>
  <div style="overflow-x:auto;margin-top:10px"><table class="data-table ab-tbl"><thead><tr><th>申請日</th><th>假別</th><th>期間</th><th>時數</th><th>事由</th><th>代理人</th><th>類型</th><th>狀態</th></tr></thead><tbody>${ls.map(l => `<tr><td>${A.dstr(new Date(l.createdAt)).replace(/-/g, '/')}</td><td>${esc(l.type)}</td><td>${fmtDT(l.start)}–${fmtDT(l.end)}</td><td>${l.hours}</td><td>${esc(l.reason)}</td><td>${esc(l.agent ? uname(l.agent) : '')}</td><td>${A.KIND_LABEL[l.kind]}</td><td>${A.STATUS_LABEL[l.st]}</td></tr>`).join('') || '<tr><td colspan="8" class="dr-hint">本年度沒有請假紀錄</td></tr>'}</tbody></table></div>`;
}

// ── 加班 ──
// v2.12.8：日報改為即時監聽（取代 60 秒快取）；日報新增、修改、刪除後加班表與週期確認自動重算
const repLive = {};
let repTimer = 0;
// v2.12.9：任何資料（人員、行事曆、差勤、日報）到齊或變動時都重算加班表與週期確認；合併 0.3 秒內的多次觸發
function recalc() { clearTimeout(repTimer); repTimer = setTimeout(() => { if ($('abOtWho') && $('abOtWho').value) loadOt(); if (boss) renderCycles(); sumSoon(); }, 300); }
const repChanged = recalc;
function watchRep(k) {
  if (repLive[k]) return repLive[k].ready;
  const o = repLive[k] = { v: [] }; let first = true;
  o.ready = new Promise((res, rej) => onValue(ref(db, 'reports/' + k), s => {
    o.v = Object.values(s.val() || {});
    if (first) { first = false; res(); } else repChanged();
  }, e => { if (first) { first = false; delete repLive[k]; rej(e); } }));
  return o.ready;
}
async function readReports(from, to) {
  const ms = []; let y = +from.slice(0, 4), m = +from.slice(5, 7);
  while (`${y}-${A.pad(m)}` <= to.slice(0, 7)) { ms.push(`${y}-${A.pad(m)}`); m++; if (m > 12) { m = 1; y++; } }
  await Promise.all(ms.map(watchRep));
  return ms.flatMap(k => repLive[k].v);
}
function otPeriod() {
  if ($('abOtMode').value === 'range') { const f = $('abOtFrom').value, t = $('abOtTo').value; return f && t && f <= t ? { from: f, to: t, label: `${fmtD(f)}～${fmtD(t)}`, custom: true } : null; }
  return A.cycleByKey($('abOtCyc').value);
}
async function loadOt() {
  const uid = $('abOtWho').value, P = otPeriod(); if (!uid || !P) { $('abOt').innerHTML = '<p class="dr-hint">選擇人員與期間</p>'; return; }
  if (P.to < A.OT_START) { $('abOt').innerHTML = `<p class="dr-hint">加班自 ${fmtD(A.OT_START)} 起由差勤系統計算。</p>`; return; }
  try { otView = await ctx().otView(uid, P); renderOt(); } catch (e) { $('abOt').innerHTML = `<div class="ab-bad">讀取失敗：${esc(e.message || e)}</div>`; }
}
function renderOt() {
  const { uid, P, rows, T, mt } = otView, over = T.total > A.OT_CAP, mOver = Object.entries(mt).filter(([, v]) => v > A.OT_CAP);
  const closed = !P.custom && today() > A.addDays(P.to, 3);
  $('abOt').innerHTML = `<div class="ab-kpis"><div class="ab-kpi"><span>${esc(P.label)} 加班</span><b style="${over ? 'color:#ff8a80' : ''}">${T.total} h</b><span>上限 ${A.OT_CAP} h${over ? '・已超過' : ''}</span></div>
  <div class="ab-kpi"><span>加權時數</span><b>${T.weighted}</b><span>A×1.33＋B×1.66＋C×2</span></div><div class="ab-kpi"><span>台積電假日進場</span><b>${T.D} 次</b><span>${T.D ? `每次 2000 元與 時數×2×時薪 取高（${T.tsmcH.join('、')} h）` : '依日報客戶自動判斷'}</span></div>
  <div class="ab-kpi"><span>補休（本期）</span><b>${Math.max(0, Math.round((T.comp.earned - T.comp.used) * 10) / 10)} h</b><span>取得 ${T.comp.earned}・已休 ${T.comp.used}</span></div></div>
  ${mOver.length ? `<div class="ab-bad">日曆月超過 46 小時：${mOver.map(([m, v]) => `${m}：${v} h`).join('、')}</div>` : ''}
  ${T.unpicked ? `<div class="ab-warn">有 ${T.unpicked} 天還沒選擇「加班費／補休」（未選視為加班費）。</div>` : ''}
  ${T.comp.convH ? `<div class="ab-warn">期間結束時未休補休 ${T.comp.convH} h 將轉為加班費（A ${T.comp.conv.A}・B ${T.comp.conv.B}・C ${T.comp.conv.C}），已計入加權時數。</div>` : ''}
  <div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>日期</th><th>日報工時</th><th>時段</th><th>加班</th><th>A 前2h</th><th>B 第3h起</th><th>C 假日</th><th>台積進場</th><th>加班費／補休</th><th>提醒</th></tr></thead><tbody>
  ${rows.map(r => `<tr class="${r.dow === 6 ? 'sat' : r.dow === 0 ? 'sun' : ''}"><td>${fmtD(r.date).slice(5)}（${WK[r.dow]}）${r.workday ? '' : '<span class="ab-tag">假日</span>'}</td><td>${r.h}</td><td>${esc(r.times)}</td><td><b>${r.ot}</b></td><td>${r.A || ''}</td><td>${r.B || ''}</td><td>${r.C || ''}</td>
    <td>${r.tsmc ? '<span class="ab-tag" title="假日的台積電外勤日報，系統自動判斷">✓ 台積</span>' : ''}</td>
    <td>${r.locked ? `${r.pick === 'comp' ? '補休' : r.tsmc ? '加班費（2000／C 取高）' : '加班費'} 🔒` : closed ? '加班費（已結算）' : `<select class="dr-in" data-ab-pick="${r.date}"><option value="">未選</option><option value="pay">${r.tsmc ? '加班費（2000／C 取高）' : '加班費'}</option><option value="comp">補休</option></select>`}</td>
    <td>${r.sunday ? '<span class="ab-tag r">週日例假出勤</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="10" class="dr-hint">這段期間沒有加班</td></tr>'}</tbody></table></div>
  <div class="ab-row" style="margin-top:8px"><span class="dr-hint">依日報工時：單日超過 6 小時扣 1 小時午休；工作日超過 8 小時的部分算加班，假日全部算加班。假日的台積電外勤由系統自動判斷為「台積進場」：選加班費時每次取 2000 元與 時數×2×時薪 較高者（跨夜算開始當天一次），也可選補休。加班費／補休選定後不能更改，有誤請找主管。</span>${boss ? '<button class="btn btn-ghost btn-sm" id="abOtReset">主管重設本期選擇</button>' : ''}</div>`;
  $('abOt').querySelectorAll('[data-ab-pick]').forEach(s => s.onchange = async () => { if (!s.value) return; if (!confirm(`${s.dataset.abPick} 選「${s.value === 'comp' ? '補休' : '加班費'}」？選定後不能更改。`)) { s.value = ''; return; } await setPick(uid, s.dataset.abPick, { pick: s.value }); });
  if (boss) $('abOtReset').onclick = async () => { if (!confirm('清除這段期間的加班費／補休選擇？')) return; const up = {}; rows.forEach(r => up[`att/ot/${uid}/${r.date}`] = null); await update(ref(db), up); };
}
async function setPick(uid, date, v) { try { await set(ref(db, `att/ot/${uid}/${date}`), v); } catch (e) { alert('儲存失敗：' + (e.message || e)); } }

// ── 主管：加班週期確認 ──
async function renderCycles() {
  if (!boss || !$('abCyc')) return;
  const key = $('abCycKey').value, P = A.cycleByKey(key), cy = (B.cycles || {})[key] || {}, X = ctx(), ended = today() > P.to;
  const rows = [];
  for (const [uid] of members()) { const v = await X.otView(uid, P); rows.push({ uid, v, c: cy[uid] || {} }); }
  $('abCyc').innerHTML = `${cy._sent ? `<div class="dr-hint" style="margin-bottom:6px">本期已於 ${new Date(cy._sent).toLocaleString('zh-TW', { hour12: false })} 寄出給管理部。</div>` : cy._queued ? '<div class="dr-hint">已排入寄送，幾分鐘內寄出。</div>' : ''}
  <div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>姓名</th><th>加班(h)</th><th>加權時數</th><th>台積進場</th><th>補休轉加班費</th><th>未選</th><th>46h</th><th>確認</th></tr></thead><tbody>
  ${rows.map(({ uid, v, c }) => `<tr><td>${esc(uname(uid))}</td><td>${v.T.total}</td><td>${v.T.weighted}</td><td>${v.T.D || ''}</td><td>${v.T.comp.convH || ''}</td><td>${v.T.unpicked ? `<span class="ab-tag y">${v.T.unpicked} 天</span>` : ''}</td>
    <td>${v.T.total > A.OT_CAP || Object.values(v.mt).some(x => x > A.OT_CAP) ? '<span class="ab-tag r">超過</span>' : ''}</td>
    <td>${c.confirmedAt ? `<span class="ab-tag g">已確認</span>${cy._sent ? '' : ` <button class="btn btn-ghost btn-sm" data-ab-unconf="${uid}">取消確認</button>`}` : ended ? `<button class="btn btn-ghost btn-sm" data-ab-conf="${uid}">確認</button>` : `<span class="dr-hint">${fmtD(P.to).slice(5)} 後可確認</span>`}</td></tr>`).join('')}</tbody></table></div>`;
  $('abCyc').querySelectorAll('[data-ab-conf]').forEach(b => b.onclick = async () => { await set(ref(db, `att/cycles/${key}/${b.dataset.abConf}/confirmedAt`), Date.now()); });
  $('abCyc').querySelectorAll('[data-ab-unconf]').forEach(b => b.onclick = async () => { if (!confirm(`取消 ${uname(b.dataset.abUnconf)} 本期的確認？`)) return; await set(ref(db, `att/cycles/${key}/${b.dataset.abUnconf}/confirmedAt`), null); });
}
async function sendCycle() {
  const key = $('abCycKey').value, P = A.cycleByKey(key);
  if (today() <= P.to) return alert(`本期到 ${fmtD(P.to)} 才結束，結束後才能寄出。`);
  const cy = (B.cycles || {})[key] || {};
  if (cy._sent && !confirm('本期已經寄出過，確定要再寄一次？')) return;
  if (!confirm(`把 ${P.label} 的加班單寄給管理部？${key.endsWith('-01') && +key.slice(0, 4) - 1 >= A.FIRST_YEAR ? `\n1 月期會一併附上 ${+key.slice(0, 4) - 1} 年度特休結算。` : ''}`)) return;
  try { await queue({ type: 'ot', key }); await set(ref(db, `att/cycles/${key}/_queued`), Date.now()); alert('已排入寄送，幾分鐘內寄出。'); } catch (e) { alert('失敗：' + (e.message || e)); }
}

// ── 到職日 ──
function renderStaff() {
  const Y = curYear() + (today().slice(5) >= '12-25' ? 0 : 0);
  $('abStaff').innerHTML = `<div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>姓名</th><th>辦公室</th><th>到職日</th><th>${Y} 特休</th><th>${Y + 1} 特休</th></tr></thead><tbody>${members().map(([uid, u]) => {
    const v = hireOf(uid), e = A.entitleYear(v, Y), e2 = A.entitleYear(v, Y + 1);
    return `<tr><td>${esc(u.name || u.email)}</td><td>${officeName(uid)}</td><td><input class="dr-in" type="date" data-ab-hire="${uid}" value="${v}"></td><td>${v ? `${e.hours} h（${e.days} 天）` : '—'}</td><td>${v ? `${e2.hours} h（${e2.days} 天）` : '—'}</td></tr>`; }).join('')}</tbody></table></div>`;
}
async function saveStaff() {
  const up = {}; document.querySelectorAll('[data-ab-hire]').forEach(i => { up[`att/staff/${i.dataset.abHire}/hire`] = i.value || null; });
  try { await update(ref(db), up); alert('已儲存'); } catch (e) { alert('儲存失敗：' + (e.message || e)); }
}

// ── Excel ──
const loadExcelJS = () => window.ExcelJS ? Promise.resolve() : new Promise((res, rej) => { const s = document.createElement('script'); s.src = EXCELJS_URL; s.onload = res; s.onerror = () => rej(new Error('Excel 元件載入失敗')); document.head.appendChild(s); });
async function download(wb, name) { const buf = await wb.xlsx.writeBuffer(); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
async function exportCard(uid = $('abCardWho').value, Y = +$('abCardYear').value, L = null) {
  await loadExcelJS(); const wb = new window.ExcelJS.Workbook(); await XL.buildCardSheet(wb, ctx(), uid, Y, L); await download(wb, `${Y}_請假卡_${cn(uid)}.xlsx`);
}
async function exportAllCards(Y = +$('abCardYear').value) {
  await loadExcelJS(); const wb = new window.ExcelJS.Workbook(), X = ctx();
  for (const uid of members().map(([u]) => u).sort((a, b) => (hireOf(a) || '9').localeCompare(hireOf(b) || '9'))) await XL.buildCardSheet(wb, X, uid, Y, null);
  await download(wb, `${Y}_員工請假卡_全體.xlsx`);
}
async function exportOt() {
  if (!otView) return alert('請先選擇人員與期間');
  await loadExcelJS(); const wb = new window.ExcelJS.Workbook(); XL.buildOtSheet(wb, ctx(), otView);
  await download(wb, `${otView.P.from.replace(/-/g, '')}-${otView.P.to.replace(/-/g, '')}_加班單_${cn(otView.uid)}.xlsx`);
}

// ── v2.16.0：差勤新版面（摘要卡＋請假／加班／管理分頁；工程師沒有管理分頁） ──
const TABKEY = 'jf_att_tab';

const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
let ADDTXT = '＋ 請假', v2 = true, v2Tab = 'leave', v2View = 'mgr', sumTimer = 0, sumTok = 0;
function sumSoon() { if (!v2) return; if (boss && $('abV2View') && $('abV2View').options.length <= 1) fillViewSel(); clearTimeout(sumTimer); sumTimer = setTimeout(renderSum, 350); }
function setupV2() {
  if (boss) ADDTXT = '＋ 請假／代請';
  const st = document.createElement('style');
  st.textContent = `.ab-v2bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:-6px 0 12px;font-size:13px}
.ab-sum{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}@media(max-width:700px){.ab-sum{grid-template-columns:repeat(2,minmax(0,1fr))}}
.ab-sumc{background:var(--surface2);border:1px solid transparent;border-radius:10px;padding:10px 12px;cursor:pointer;text-align:left;color:inherit;font:inherit}.ab-sumc:hover{border-color:#2E75B6}.ab-sumc span{display:block;font-size:12px;color:var(--text-muted)}.ab-sumc b{display:block;font-size:20px;margin-top:2px}.ab-sumc small{font-size:11px;color:var(--text-muted)}
.ab-sumc.w{border-color:#8a6d1a}.ab-sumc.w b{color:#e8c14a}
.ab-tabs{display:flex;gap:4px;border-bottom:1px solid var(--border,#2a3a55);margin-bottom:14px}.ab-tabs button{background:none;border:0;border-bottom:2px solid transparent;color:var(--text-muted);padding:8px 16px;font-size:14px;cursor:pointer}.ab-tabs button.on{color:inherit;border-bottom-color:#2E75B6;font-weight:600}
.ab-flash{animation:abfl 1.2s}@keyframes abfl{0%{box-shadow:0 0 0 2px #2E75B6}100%{box-shadow:none}}`;
  document.head.appendChild(st);
  const P = $('panel-att'), note = P.querySelector('.ab-note');
  const bar = document.createElement('div'); bar.className = 'ab-v2bar';
  bar.innerHTML = `<span id="abV2ViewBox">摘要卡預覽：<select class="dr-in" id="abV2View" style="width:auto;display:inline-block"><option value="mgr">管理者</option></select></span>`;
  if (boss) note.after(bar);
  const sum = document.createElement('div'); sum.className = 'ab-sum'; sum.id = 'abSum';
  const tabs = document.createElement('div'); tabs.className = 'ab-tabs'; tabs.id = 'abTabs';
  tabs.innerHTML = '<button data-t="leave">請假</button><button data-t="ot">加班</button><button data-t="mgr">管理</button>';
  $('abErr').after(sum); sum.after(tabs);
  const card = id => $(id) ? $(id).closest('.card') : null;
  const formCard = card('abSubmit');
  const map = [[formCard, 'leave'], [card('abList'), 'leave'], [card('abCard'), 'leave'], [card('abOt'), 'ot'], [card('abCyc'), 'mgr'], [card('abMailTo'), 'mgr'], [card('abStaff'), 'mgr']];
  map.forEach(([c, t]) => { if (c) c.dataset.abPane = t; });
  const addBtn = document.createElement('button'); addBtn.className = 'btn btn-primary btn-sm'; addBtn.id = 'abAddBtn'; addBtn.textContent = ADDTXT;
  card('abList').querySelector('.card-title .ab-row').prepend(addBtn);
  addBtn.onclick = () => { formCard.hidden = !formCard.hidden; addBtn.textContent = formCard.hidden ? ADDTXT : '收起請假單'; if (!formCard.hidden) formCard.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const fTitle = formCard.querySelector('.card-title'); const close = document.createElement('button'); close.className = 'btn btn-ghost btn-sm'; close.textContent = '收起'; 
  close.onclick = () => { formCard.hidden = true; addBtn.textContent = ADDTXT; }; fTitle.appendChild(close);
  tabs.querySelectorAll('button').forEach(b => b.onclick = () => showTab(b.dataset.t));
  if (boss) $('abV2View').onchange = () => { v2View = $('abV2View').value; if (v2View !== 'mgr') ['abWho', 'abCardWho', 'abOtWho'].forEach(id => { $(id).value = v2View; $(id).dispatchEvent(new Event('change')); }); renderList(); renderCard(); renderForm(); loadOt(); showTab(v2Tab); renderSum(); };
  sum.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (!b) return; if (b.dataset.go === 'otsum') otSummary(); else if (b.dataset.go === 'leavesum') leaveSummary(); else go(b.dataset.go); });
  if (!boss) v2View = me.uid;
  v2Tab = lsGet(TABKEY) || 'leave'; applyV2();
}
function applyV2() {
  $('abSubmit').closest('.card').hidden = true; showTab(v2Tab); if (boss) fillViewSel(); renderSum();
}
function fillViewSel() {
  const el = $('abV2View'), cur = el.value || 'mgr';
  el.innerHTML = '<option value="mgr">管理者</option>' + members().map(([uid, u]) => `<option value="${uid}">工程師：${esc(u.name || u.email)}</option>`).join('');
  el.value = [...el.options].some(o => o.value === cur) ? cur : 'mgr'; v2View = el.value;
}
function showTab(t) {
  if (v2View !== 'mgr' && t === 'mgr') t = 'leave';
  v2Tab = t; lsSet(TABKEY, t);
  $('abTabs').querySelectorAll('button').forEach(b => { b.classList.toggle('on', b.dataset.t === t); b.hidden = b.dataset.t === 'mgr' && v2View !== 'mgr'; });
  const form = $('abSubmit').closest('.card');
  $('panel-att').querySelectorAll('[data-ab-pane]').forEach(c => { if (c === form) { if (t !== 'leave') c.hidden = true; return; } c.hidden = c.dataset.abPane !== t; });
}
function go(where) {
  const [t, target, f] = where.split(':'); showTab(t);
  if (f !== undefined && $('abListFilter')) { $('abListFilter').value = f; renderList(); }
  const el = $(target); if (el) { const c = el.closest('.card'); c.scrollIntoView({ behavior: 'smooth', block: 'start' }); c.classList.remove('ab-flash'); void c.offsetWidth; c.classList.add('ab-flash'); }
}
const sc = (label, val, sub, goTo, warn) => `<button class="ab-sumc${warn ? ' w' : ''}" data-go="${goTo}"><span>${label}</span><b>${val}</b><small>${sub || '&nbsp;'}</small></button>`;
async function renderSum() {
  if (!v2 || !$('abSum')) return;
  const tok = ++sumTok, X = ctx(), td = today(), cyc = A.cycleOf(td < A.OT_START ? A.OT_START : td), L = leaves();
  if (v2View === 'mgr') {
    const pend = L.filter(l => l.st === 'pending');
    const off = L.filter(l => A.COUNTED(l.st) && l.start.slice(0, 10) <= td && l.end.slice(0, 10) >= td);
    const offN = [...new Set(off.map(l => uname(l.uid)).concat(Object.values(mirror || {}).filter(m => m && !m.att && m.uid && m.from <= td && m.to >= td).map(m => uname(m.uid))))];
    const prev = A.cycleByKey((() => { const d = new Date(+cyc.key.slice(0, 4), +cyc.key.slice(5) - 2, 1); return `${d.getFullYear()}-${A.pad(d.getMonth() + 1)}`; })());
    const pc = (B.cycles || {})[prev.key] || {}, sendDay = A.addDays(prev.to, 3);
    const sent = pc._sent ? '已寄出' : prev.to < A.OT_START ? '—' : td > prev.to ? '待寄' : '—';
    const html0 = (tot, unp) => sc('待核准假單', pend.length + ' 張', pend.length ? (canApprove ? '點擊前往核准' : '主管核准') : '目前沒有', 'leave:abList:pending', pend.length > 0)
      + sc('今日請假', offN.length ? esc(offN.slice(0, 2).join('、')) + (offN.length > 2 ? ` 等 ${offN.length} 人` : '') : '無', `${fmtD(td)}・點擊看近期`, 'leavesum')
      + sc('本期加班（全員）', tot, unp ? `${unp} 人有未選・點擊看摘要` : `${cyc.label}・點擊看摘要`, 'otsum', unp > 0)
      + sc('上期加班單', sent, prev.to < A.OT_START ? '' : `${prev.label}・${fmtD(sendDay).slice(5)} 自動寄`, 'mgr:abCyc', sent === '待寄');
    $('abSum').innerHTML = html0('…', 0);
    let tot = 0, unp = 0;
    try { for (const [uid] of members()) { const v = await X.otView(uid, cyc); tot += v.T.total; if (v.T.unpicked) unp++; } } catch { return; }
    if (tok === sumTok) $('abSum').innerHTML = html0(Math.round(tot * 10) / 10 + ' h', unp);
  } else {
    const uid = v2View, Y = curYear(), b = X.balances(uid, Y), hire = hireOf(uid);
    const pend = L.filter(l => l.uid === uid && l.st === 'pending').length;
    const html0 = (comp, unp) => sc('特休剩餘', hire ? b.annual + ' h' : '—', hire ? `${A.attYear(Y).label} 核給 ${b.ent.hours} h` : '尚未設定到職日', 'leave:abCard')
      + sc('補休剩餘', comp, '本期 24 日前休完', 'ot:abOt')
      + sc('待核准假單', pend + ' 張', pend ? '等主管核准' : '目前沒有', 'leave:abList', false)
      + sc('加班待選', unp === null ? '…' : unp + ' 天', unp === null ? '' : unp ? '選加班費或補休' : '都選好了', 'ot:abOt', unp > 0);
    $('abSum').innerHTML = html0('…', null);
    try { const v = await X.otView(uid, cyc), comp = Math.round((v.T.comp.earned - v.T.comp.used) * 10) / 10;
      if (tok === sumTok) $('abSum').innerHTML = html0(comp + ' h', v.T.unpicked); } catch {}
  }
}

// v2.16.2：主管點「本期加班（全員）」跳出全員摘要（未選日期一次看完）
async function otSummary() {
  const td = today(), P = A.cycleOf(td < A.OT_START ? A.OT_START : td), X = ctx();
  $('abMailTitle').textContent = `⏱ 本期加班摘要（${P.label}）`;
  $('abMailBody').innerHTML = '<p class="dr-hint">計算中…</p>'; $('abMailModal').classList.add('open');
  const rows = [];
  for (const [uid] of members()) { const v = await X.otView(uid, P); rows.push({ uid, v, un: v.rows.filter(r => !r.pick) }); }
  rows.sort((a, b) => b.un.length - a.un.length || b.v.T.total - a.v.T.total);
  const md = d => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
  $('abMailBody').innerHTML = `<div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>姓名</th><th>加班(h)</th><th>加權</th><th>台積進場</th><th>未選加班費／補休</th><th></th></tr></thead><tbody>
  ${rows.map(({ uid, v, un }) => `<tr><td>${esc(uname(uid))}</td><td>${v.T.total}${v.T.total > A.OT_CAP ? ' <span class="ab-tag r">超過46h</span>' : ''}</td><td>${v.T.weighted}</td><td>${v.T.D || ''}</td>
    <td style="white-space:normal">${un.length ? `<span class="ab-tag y">${un.length} 天</span> ${un.map(r => `${md(r.date)}（${r.ot}h）`).join('、')}` : (v.T.total ? '<span class="ab-tag g">都選好了</span>' : '')}</td>
    <td>${v.T.total ? `<button class="btn btn-ghost btn-sm" data-ab-otgo="${uid}">看明細</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
  <p class="dr-hint" style="margin-top:8px">未選的日期到期末視為加班費。點「看明細」跳到該員加班表。</p>`;
  $('abMailBody').querySelectorAll('[data-ab-otgo]').forEach(b => b.onclick = () => {
    window.closeModal('abMailModal'); $('abOtMode').value = 'cycle'; $('abOtMode').onchange(); $('abOtCyc').value = P.key; $('abOtWho').value = b.dataset.abOtgo; loadOt(); go('ot:abOt');
  });
}

// v2.16.3：主管點「今日請假」跳出今天與未來 7 天的請假摘要
function leaveSummary() {
  const td = today(), end = A.addDays(td, 7), L = leaves().filter(l => A.COUNTED(l.st) && l.end.slice(0, 10) >= td && l.start.slice(0, 10) <= end)
    .sort((a, b) => a.start.localeCompare(b.start) || uname(a.uid).localeCompare(uname(b.uid)));
  const tagc = { pending: 'y', auto: 'r', approved: 'g', sent: 'g' };
  const row = l => `<tr><td>${esc(uname(l.uid))}</td><td>${officeName(l.uid)}</td><td>${esc(l.type)}</td><td>${l.st === 'old' ? `${fmtD(l.start).slice(5)}${l.end.slice(0, 10) !== l.start.slice(0, 10) ? '–' + fmtD(l.end).slice(5) : ''}` : `${fmtDT(l.start)}–${fmtDT(l.end)}`}</td><td>${l.hours}</td><td><span class="ab-tag ${tagc[l.st] || ''}">${l.st === 'old' ? '舊系統登記' : A.STATUS_LABEL[l.st]}</span></td><td>${l.agent ? esc(uname(l.agent)) : ''}</td></tr>`;
  // 2026 年舊「休假登記」（leave 節點、沒有 att 欄位）也一起列出
  Object.values(mirror || {}).filter(m => m && !m.att && m.uid && m.from && m.to >= td && m.from <= end).forEach(m => L.push({ uid: m.uid, type: m.note || '休假', start: m.from + 'T', end: m.to + 'T', hours: '', st: 'old', agent: '' }));
  L.sort((a, b) => a.start.localeCompare(b.start) || uname(a.uid).localeCompare(uname(b.uid)));
  const today_ = L.filter(l => l.start.slice(0, 10) <= td), next = L.filter(l => l.start.slice(0, 10) > td);
  const tbl = (ls, empty) => ls.length ? `<div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>姓名</th><th>辦公室</th><th>假別</th><th>期間</th><th>時數</th><th>狀態</th><th>代理人</th></tr></thead><tbody>${ls.map(row).join('')}</tbody></table></div>` : `<p class="dr-hint">${empty}</p>`;
  $('abMailTitle').textContent = `🏖 請假摘要（${fmtD(td)} 起 7 天）`;
  $('abMailBody').innerHTML = `<div style="font-weight:600;margin:4px 0 6px">今天（${fmtD(td).slice(5)}）</div>${tbl(today_, '今天沒有人請假')}
    <div style="font-weight:600;margin:14px 0 6px">未來 7 天（到 ${fmtD(end).slice(5)}）</div>${tbl(next, '未來 7 天沒有請假')}
    <div class="ab-row" style="margin-top:10px;justify-content:space-between"><span class="dr-hint">不含已退回、已取消的假單。</span><button class="btn btn-ghost btn-sm" id="abLeaveAll">看全部假單</button></div>`;
  $('abMailModal').classList.add('open');
  $('abLeaveAll').onclick = () => { window.closeModal('abMailModal'); go('leave:abList:'); };
}

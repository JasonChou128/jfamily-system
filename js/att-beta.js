// J Family v2.10 測試版 — 差勤（請假＋加班）只有主管（等級 4）看得到
// 資料放在 attBeta/，不影響正式資料；測試版不實際寄信，只顯示信件預覽
import { db, today } from './config.js';
import { ref, get, set, push, update, onValue } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import * as A from './att-core.js?v=2.11.0';

const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtD = s => s ? s.slice(0, 10).replace(/-/g, '/') : '';
const fmtDT = s => s ? `${s.slice(5, 10).replace('-', '/')} ${s.slice(11, 16)}` : '';
const WK = '日一二三四五六';
const HIRE_GUESS = [['吳孟勳', 'rex', '2021-12-01'], ['曾英展', 'roy', '2021-12-01'], ['林堅良', 'evin', '2024-06-16'], ['黃仲康', 'ken', '2022-07-25'], ['leaf', 'leaf', '2026-09-21'], ['kai', 'kai', '2026-04-07'], ['翁婕芸', 'phyllis', '2020-06-08'], ['郭李昱', 'edison', '2025-12-01'], ['周光偉', 'jason', '2023-02-01']];

let me = null, users = {}, cal = { holidays: {}, workdays: {}, closures: {} }, B = { staff: {}, leaves: {}, ot: {} };
let started = false, otView = null, view = { mode: 'boss', uid: '' }; // 檢視角度：主管／工程師（模擬）
const isEng = () => view.mode === 'eng' && !!view.uid;

// 差勤名單：工程師與主管；助理（等級 2、3）暫不使用差勤系統
const members = () => Object.entries(users).filter(([uid, u]) => u && (u.role === 'admin' || u.role === 'eng') && ![2, 3].includes(tierNum(uid))).sort((a, b) => (a[1].name || '').localeCompare(b[1].name || '', 'zh-Hant'));
const uname = uid => (users[uid] && (users[uid].name || users[uid].email)) || '（未知）';
const office = uid => (users[uid] && users[uid].office) === 'tn' ? 'tn' : 'tf';
const cn = uid => (users[uid] && (users[uid].cname || users[uid].name || users[uid].email)) || '（未知）'; // 正式文件用中文姓名
// 簽核欄預填：申請人＝本人中文姓名；工程師（等級 1）的主管＝主管（等級 4）中文姓名；助理與主管本人不預填主管
const tierNum = uid => { const u = users[uid] || {}, t = Number(u.tier); return t >= 1 && t <= 4 ? t : (u.role === 'admin' ? 4 : 1); };
const bossUid = () => (Object.keys(users).find(k => (users[k].role === 'admin' || users[k].role === 'eng') && tierNum(k) === 4)) || me.uid;
const bossEmail = () => (users[bossUid()] && users[bossUid()].email) || '';
const amBoss = () => tierNum(me.uid) === 4;
const signOf = uid => ({ '申請人': cn(uid), '主管': tierNum(uid) === 1 ? cn(bossUid()) : '' });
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
  if (!(Number(user.tier) === 4 || (user.role === 'admin' && !user.tier))) view = { mode: 'eng', uid: user.uid, real: true };
  if (started) return; started = true;
  injectUi();
  if (view.real) { $('abNote').innerHTML = '🧪 <b>差勤測試版（試用中）</b>：歡迎試填請假單、選擇加班費／補休、匯出自己的假卡。目前是測試資料，<b>不會寄信</b>，也不會影響正式請假與薪資；有問題請直接告訴 Jason。'; setView('eng'); }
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
  const admin = document.getElementById('adminTab'), fuel = document.querySelector('.nav-tab[data-tab="fuel"]');
  if (fuel) fuel.after(tab); else admin.parentNode.insertBefore(tab, admin);
  const p = document.createElement('div'); p.className = 'panel'; p.id = 'panel-attbeta';
  admin.closest('body').querySelector('#panel-admin').parentNode.appendChild(p);
  p.innerHTML = `
  <div class="ab-note" id="abNote">🧪 <b>差勤測試版</b>：只有您看得到。資料存在獨立的測試區（attBeta），不影響正式資料；<b>不會實際寄信</b>，送出後會顯示信件預覽。加班直接讀取正式日報（只讀不改）。</div>
  <div class="ab-bad" id="abErr" hidden></div>
  <div class="card" id="abViewBar" style="padding:12px 16px"><div class="ab-row"><b>檢視角度</b><button class="btn btn-primary btn-sm" data-ab-view="boss">主管</button><button class="btn btn-ghost btn-sm" data-ab-view="eng">工程師</button>
    <span id="abSimBox" hidden class="ab-row"><span class="dr-hint">模擬同仁</span><select class="dr-in" id="abSim" style="width:auto"></select></span></div>
    <div class="dr-hint" id="abViewHint" style="margin-top:6px">主管視角：可代任何同仁填單、核准、管理設定。</div></div>
  <div class="card"><div class="card-title"><span>📝 請假單</span><span class="dr-hint" data-ab-boss>主管視角可代任何同仁填寫</span></div>
    <div class="dr-grid"><div class="form-group"><label>請假人</label><select class="dr-in" id="abWho"></select></div><div class="form-group"><label>假別</label><select class="dr-in" id="abType">${A.TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
    <div class="form-group"><label>代理人</label><select class="dr-in" id="abAgent"></select></div></div>
    <div id="abBal"></div>
    <div class="dr-grid"><div class="form-group"><label>開始</label><input class="dr-in" type="datetime-local" id="abStart"></div><div class="form-group"><label>結束</label><input class="dr-in" type="datetime-local" id="abEnd"></div></div>
    <div class="ab-row" style="margin:-4px 0 6px"><span class="dr-hint">快速帶入（依請假人的上班時間）：</span><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="day">一天</button><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="am">上午</button><button type="button" class="btn btn-ghost btn-sm" data-ab-quick="pm">下午</button></div>
    <div class="dr-hint" id="abCalc" style="margin:6px 0"></div>
    <div class="form-group"><label>事由</label><textarea class="dr-in" id="abReason" rows="2"></textarea></div>
    <div id="abConflict"></div>
    <div class="ab-row" style="justify-content:space-between"><span class="dr-hint" id="abFlow"></span><button class="btn btn-primary" id="abSubmit">送出假單</button></div></div>
  <div class="card"><div class="card-title"><span id="abListTitle">✅ 假單與核准</span><span class="ab-row"><select class="dr-in" id="abListYear" style="width:auto"></select><select class="dr-in" id="abListFilter" style="width:auto"><option value="">全部</option><option value="pending">待核准</option></select></span></div><div id="abList"></div></div>
  <div class="card"><div class="card-title"><span>🗂 個人年度假卡</span><span class="ab-row"><button class="btn btn-ghost btn-sm" id="abCardAll" data-ab-boss>全部同仁匯出</button><button class="btn btn-primary btn-sm" id="abCardXlsx">匯出 Excel</button></span></div>
    <div class="dr-grid"><div class="form-group"><label>人員</label><select class="dr-in" id="abCardWho"></select></div><div class="form-group"><label>年度</label><select class="dr-in" id="abCardYear"></select></div></div><div id="abCard"></div></div>
  <div class="card"><div class="card-title"><span>⏱ 加班（依日報自動計算）</span><button class="btn btn-primary btn-sm" id="abOtXlsx">匯出加班單 Excel</button></div>
    <div class="dr-grid"><div class="form-group"><label>人員</label><select class="dr-in" id="abOtWho"></select></div><div class="form-group"><label>期間</label><select class="dr-in" id="abOtMode"><option value="cycle">依週期（25 日～隔月 24 日）</option><option value="range">自訂日期區間</option></select></div>
    <div class="form-group" id="abOtCycBox"><label>週期</label><select class="dr-in" id="abOtCyc"></select></div><div class="form-group" id="abOtFromBox" hidden><label>起始日</label><input class="dr-in" type="date" id="abOtFrom"></div><div class="form-group" id="abOtToBox" hidden><label>結束日</label><input class="dr-in" type="date" id="abOtTo"></div></div>
    <div id="abOt"><p class="dr-hint">選擇人員與期間</p></div></div>
  <div class="card" data-ab-boss><div class="card-title"><span>📧 請假通知收件人</span><button class="btn btn-primary btn-sm" id="abMailSave">儲存收件人</button></div>
    <div class="form-group"><label>收件人（請假者本人會自動加入；多位以逗號分隔）</label><input class="dr-in" id="abMailTo"></div>
    <div class="form-group"><label>副本</label><input class="dr-in" id="abMailCc"></div>
    <p class="dr-hint">事前請假的「待核准」通知只寄給主管本人。</p></div>
  <div class="card" data-ab-boss><div class="card-title"><span>👥 人員到職日（特休計算用）</span><button class="btn btn-primary btn-sm" id="abStaffSave">儲存</button></div><p class="dr-hint" style="margin-bottom:8px">黃色為系統依姓名帶入的建議值，按「儲存」後生效。</p><div id="abStaff"></div></div>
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
  $('abCardAll').onclick = () => exportAllCards().catch(e => alert('匯出失敗：' + (e.message || e)));
  ['abOtWho', 'abOtCyc', 'abOtFrom', 'abOtTo'].forEach(id => $(id).onchange = loadOt);
  $('abOtMode').onchange = () => { const r = $('abOtMode').value === 'range'; $('abOtCycBox').hidden = r; $('abOtFromBox').hidden = !r; $('abOtToBox').hidden = !r; loadOt(); };
  $('abOtXlsx').onclick = () => exportOt().catch(e => alert('匯出失敗：' + (e.message || e)));
  document.querySelectorAll('[data-ab-view]').forEach(b => b.onclick = () => setView(b.dataset.abView));
  $('abSim').onchange = () => setView('eng');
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
function setView(mode) {
  view.mode = mode; if (mode === 'eng' && !view.real) view.uid = $('abSim').value;
  document.querySelectorAll('[data-ab-view]').forEach(b => b.className = 'btn btn-sm ' + (b.dataset.abView === mode ? 'btn-primary' : 'btn-ghost'));
  $('abSimBox').hidden = mode !== 'eng';
  document.querySelectorAll('[data-ab-boss]').forEach(el => el.hidden = mode === 'eng');
  ['abWho', 'abCardWho', 'abOtWho'].forEach(id => { const g = $(id).closest('.form-group'); g.hidden = mode === 'eng'; if (isEng()) $(id).value = view.uid; });
  $('abViewBar').hidden = !!view.real;
  $('abViewHint').textContent = isEng() ? `工程師視角：以「${uname(view.uid)}」的身分操作，只看得到自己的假單、假卡與加班；沒有核准與設定功能。（資料仍存在測試區）` : '主管視角：可代任何同仁填單、核准、管理設定。';
  $('abListTitle').textContent = isEng() ? '📄 我的假單' : '✅ 假單與核准';
  const d1 = ($('abStart').value || '').slice(0, 10); if (d1 && isDefaultTimes()) setTimes(d1, ($('abEnd').value || '').slice(0, 10), 'day');
  renderForm(); renderList(); renderCard(); if (otView || isEng()) loadOt();
}
function renderAll() {
  if (!started || !$('abWho')) return;
  ['abWho', 'abCardWho', 'abOtWho'].forEach(id => fillSelect(id, true)); fillSelect('abAgent');
  { const el = $('abSim'), cur = el.value; el.innerHTML = members().filter(([uid]) => tierNum(uid) === 1).map(([uid, u]) => `<option value="${uid}">${esc(u.name || u.email)}</option>`).join(''); if (cur) el.value = cur; }
  if (isEng()) ['abWho', 'abCardWho', 'abOtWho'].forEach(id => { $(id).value = view.uid; });
  renderForm(); renderList(); renderCard(); renderStaff(); renderMailCfg();
  if (isEng() && !otView && $('abOtWho').value) loadOt();
  { const t = [($('abStart').value || '').slice(11), ($('abEnd').value || '').slice(11)], oh = A.OFFICE_HOURS[office($('abWho').value)];
    if (oh && Object.values(A.OFFICE_HOURS).some(o => o.s === t[0] && o.e === t[1]) && (t[0] !== oh.s || t[1] !== oh.e)) setTimes($('abStart').value.slice(0, 10), $('abEnd').value.slice(0, 10), 'day'); }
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
function mailDefaults() { return { to: A.MAIL.to.join(', '), cc: [...A.MAIL.cc, bossEmail(), findUser(['翁婕芸', 'phyllis'])].filter(Boolean).join(', ') }; }
function mailCfg() { const c = { ...mailDefaults(), ...(B.mail || {}) }; return { to: splitMails(c.to), cc: splitMails(c.cc) }; }
function renderMailCfg() { const c = { ...mailDefaults(), ...(B.mail || {}) }; if (document.activeElement !== $('abMailTo')) $('abMailTo').value = c.to; if (document.activeElement !== $('abMailCc')) $('abMailCc').value = c.cc; }
async function saveMailCfg() { try { await set(ref(db, 'attBeta/mail'), { to: $('abMailTo').value.trim(), cc: $('abMailCc').value.trim() }); alert('已儲存收件人'); } catch (e) { alert('儲存失敗：' + (e.message || e)); } }
function mailOf(L, mode) {
  const who = cn(L.uid), days = L.hours >= 24 ? '【3 天以上】' : '', range = `${fmtDT(L.start)}–${fmtDT(L.end)}`;
  const jason = bossEmail(), self = (users[L.uid] && users[L.uid].email) || '', M = mailCfg();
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
  const ls = leaves().filter(l => l.start.slice(0, 4) === Y && (!f || l.st === f) && (!isEng() || l.uid === view.uid)).sort((a, b) => b.createdAt - a.createdAt);
  if (!ls.length) { $('abList').innerHTML = '<p class="dr-hint">沒有假單</p>'; return; }
  const tagc = { pending: 'y', auto: 'r', returned: 'r', approved: 'g', sent: 'g', cancelled: '' };
  $('abList').innerHTML = `<div style="overflow-x:auto"><table class="data-table ab-tbl"><thead><tr><th>申請</th><th>請假人</th><th>假別</th><th>期間</th><th>時數</th><th>類型</th><th>狀態</th><th></th></tr></thead><tbody>${ls.map(l => `<tr>
    <td>${A.dstr(new Date(l.createdAt)).replace(/-/g, '/')}</td><td>${esc(uname(l.uid))}</td><td>${esc(l.type)}</td><td>${fmtDT(l.start)}–${fmtDT(l.end)}</td><td>${l.hours}</td><td>${A.KIND_LABEL[l.kind]}</td>
    <td><span class="ab-tag ${tagc[l.st] || ''}">${A.STATUS_LABEL[l.st]}</span>${l.st === 'pending' ? `<div class="dr-hint">逾時自動寄出：${new Date(l.autoAt).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>` : ''}</td>
    <td class="ab-row">${l.st === 'pending' && !isEng() ? `<button class="btn btn-primary btn-sm" data-ab-act="approve" data-id="${l.id}">核准</button><button class="btn btn-ghost btn-sm" data-ab-act="return" data-id="${l.id}">退回協商</button>` : ''}
      <button class="btn btn-ghost btn-sm" data-ab-act="mail" data-id="${l.id}">信件</button>${!['cancelled', 'returned'].includes(l.st) && (!isEng() || l.start.slice(0, 10) > today()) ? `<button class="btn btn-ghost btn-sm" data-ab-act="cancel" data-id="${l.id}">取消</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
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
  <div class="ab-row" style="margin-top:8px"><span class="dr-hint">依日報工時：單日超過 6 小時扣 1 小時午休；工作日超過 8 小時的部分算加班，假日全部算加班。選定後鎖定。</span><button class="btn btn-ghost btn-sm" id="abOtReset" ${isEng() ? 'hidden' : ''}>重設本期選擇（僅測試版）</button></div>`;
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

// 假卡：沿用管理部原本的「員工請假卡」版面，更正規則並以小時計
const TYPE_COL = { '事假': '事', '病假（未住院）': '病', '病假（住院）': '病', '特休': '特', '補休': '補', '公假': '公', '婚假': '婚', '喪假': '喪', '產假': '產' };
const OTHER_SHORT = { '家庭照顧假': '家照', '生理假': '生理', '產檢假': '產檢', '陪產檢及陪產假': '陪產', '公傷病假': '公傷' };
const CARD_TYPES = ['事', '病', '特', '補', '公', '婚', '喪', '產', '其他'];
async function compConvOfCycle(uid, key) {
  const c = A.cycleByKey(key), reps = await readReports(c.from, c.to), picks = (B.ot && B.ot[uid]) || {};
  const rows = A.otRows(reps, uid, c.from, c.to, isWorkdayFor, picks);
  const used = leaves().filter(l => l.uid === uid && l.type === '補休' && A.COUNTED(l.st) && l.start.slice(0, 10) >= c.from && l.start.slice(0, 10) <= c.to).reduce((a, l) => a + l.hours, 0);
  return A.compSettle(rows, used).convH;
}
async function exportCard(uid = $('abCardWho').value, Y = +$('abCardYear').value, L = null) {
  await loadExcelJS(); const wb = new window.ExcelJS.Workbook();
  await buildCardSheet(wb, uid, Y, L);
  await download(wb, `${Y}_請假卡_${cn(uid)}.xlsx`);
}
// 全部同仁假卡匯整成一個檔案（每人一個工作表）
async function exportAllCards(Y = +$('abCardYear').value) {
  await loadExcelJS(); const wb = new window.ExcelJS.Workbook();
  const order = members().map(([uid]) => uid).sort((a, b) => (hireOf(a) || '9').localeCompare(hireOf(b) || '9'));
  for (const uid of order) await buildCardSheet(wb, uid, Y, null);
  await download(wb, `${Y}_員工請假卡_全體.xlsx`);
}
async function buildCardSheet(wb, uid, Y, L) {
  const nm = cn(uid), ws = wb.addWorksheet(nm.slice(0, 30), { views: [{ showGridLines: false }] });
  const { b, ls } = cardData(uid, Y), hire = hireOf(uid), roc = Y - 1911, sg = signOf(uid);
  const recs = ls.filter(l => A.COUNTED(l.st));
  // 欄：1-9 假別勾選、10 自/至、11 月、12 日、13 時、14 時數、15 事由、16 請假人、17 代理人、18-26 時數計、27 部門主管、28 管理部、29 總經理
  const W = [4, 4, 4, 4, 4, 4, 4, 4, 5, 4, 4, 4, 6.5, 6.5, 20, 9, 9, 5.5, 5.5, 5.5, 5.5, 5, 5, 5, 5, 5.5, 9, 8, 10];
  ws.columns = W.map(w => ({ width: w }));
  const F = (sz = 10, bold = false, color) => ({ name: FONT, size: sz, bold, ...(color ? { color: { argb: color } } : {}) });
  const cell = (r, c, v, o = {}) => { const x = ws.getCell(r, c); x.value = v; x.font = F(o.sz || 10, o.bold, o.color); x.alignment = { horizontal: o.h || 'center', vertical: 'middle', wrapText: true }; if (o.border !== false) x.border = BD; if (o.fill) fillC(x, o.fill); return x; };
  const box = (r1, c1, r2, c2, v, o = {}) => { ws.mergeCells(r1, c1, r2, c2); const x = cell(r1, c1, v, o); if (o.border !== false) for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) ws.getCell(r, c).border = BD; return x; };
  // 標題
  box(1, 1, 1, 29, '竑瑞科技股份有限公司\nGBG Technology Co., Ltd.', { sz: 14, bold: true, border: false }); ws.getRow(1).height = 40;
  // 左上：每月統計
  box(3, 1, 3, 2, '', {}); for (let m = 1; m <= 12; m++) cell(3, 2 + m, `${m}月`, { sz: 9, fill: 'FFD9E1F2' });
  box(4, 1, 4, 2, '特休月底\n剩餘(H)', { sz: 8 }); box(5, 1, 5, 2, '補休未休\n轉加班費(H)', { sz: 8 });
  const now = today(); const usedTo = d => recs.filter(l => l.type === '特休' && l.start.slice(0, 10) <= d).reduce((a, l) => a + l.hours, 0);
  for (let m = 1; m <= 12; m++) {
    const end = A.dstr(new Date(Y, m, 0)), past = end.slice(0, 7) <= now.slice(0, 7);
    cell(4, 2 + m, past && hire ? Math.round((b.ent.hours - usedTo(end)) * 10) / 10 : '', { sz: 9 });
    const ck = `${Y}-${A.pad(m)}`, c = A.cycleByKey(ck);
    cell(5, 2 + m, c.to < now ? await compConvOfCycle(uid, ck) || 0 : '', { sz: 9 });
  }
  ws.getRow(2).height = 8; ws.getRow(3).height = 18; ws.getRow(4).height = 30; ws.getRow(5).height = 30;
  // 中：標題
  box(3, 15, 4, 16, '員工請假卡', { sz: 16, bold: true, border: false }); box(5, 15, 5, 16, `${roc} 年度（${Y}）`, { sz: 12, border: false });
  // 右上：到職日、核給特休、剩餘
  box(3, 18, 3, 21, '到職日期', { fill: 'FFD9E1F2' }); box(3, 22, 3, 29, hire ? `${+hire.slice(0, 4) - 1911} 年 ${hire.slice(5, 7)} 月 ${hire.slice(8, 10)} 日（${hire.replace(/-/g, '/')}）` : '（未設定）', {});
  box(4, 18, 4, 21, '核給特休假', { fill: 'FFD9E1F2' }); box(4, 22, 4, 29, hire ? `${roc}年01月01日～${roc}年12月31日　${b.ent.hours} 小時（約 ${Math.round(b.ent.days * 10) / 10} 天）` : '—', { fill: YEL });
  box(5, 18, 5, 21, '特休剩餘', { fill: 'FFD9E1F2' }); box(5, 22, 5, 29, hire ? `${Math.round((b.ent.hours - (b.used['特休'] || 0)) * 10) / 10} 小時` : '—', {});
  box(6, 18, 6, 29, `姓名：${nm}（${officeName(uid)}）`, { sz: 14, bold: true, border: false, h: 'left' }); ws.getRow(6).height = 26;
  // 表頭
  const H1 = 8, H2 = 9;
  box(H1, 1, H1, 9, '假別（✓）', { fill: 'FFD9E1F2' }); CARD_TYPES.forEach((t, i) => cell(H2, 1 + i, t, { sz: 9, fill: 'FFD9E1F2' }));
  box(H1, 10, H1, 13, '假別起訖', { fill: 'FFD9E1F2' }); ['', '月', '日', '時'].forEach((t, i) => cell(H2, 10 + i, t, { sz: 9, fill: 'FFD9E1F2' }));
  [[14, '請假\n時數'], [15, '事由'], [16, '請假人\n簽章'], [17, '代理人\n簽章'], [27, '部門主管\n簽核'], [28, '管理部'], [29, '總經理簽核\n(3天以上)']].forEach(([c, t]) => box(H1, c, H2, c, t, { sz: 9, fill: 'FFD9E1F2' }));
  box(H1, 18, H1, 26, '請假時數計（小時，由管理部核對）', { sz: 9, fill: 'FFBFBFBF' }); CARD_TYPES.forEach((t, i) => cell(H2, 18 + i, t, { sz: 9, fill: 'FFBFBFBF' }));
  ws.getRow(H1).height = 20; ws.getRow(H2).height = 22;
  // 明細：每張假單兩列（自／至）
  let r = 10; const slots = Math.max(10, recs.length);
  for (let k = 0; k < slots; k++) {
    const l = recs[k], col = l ? (TYPE_COL[l.type] || '其他') : null, ci = col ? CARD_TYPES.indexOf(col) : -1;
    CARD_TYPES.forEach((t, i) => box(r, 1 + i, r + 1, 1 + i, ci === i ? (t === '其他' ? OTHER_SHORT[l.type] || '其他' : '✓') : '', { sz: 9 }));
    cell(r, 10, '自', { sz: 9 }); cell(r + 1, 10, '至', { sz: 9 });
    [[r, l && l.start], [r + 1, l && l.end]].forEach(([rr, v]) => { cell(rr, 11, v ? +v.slice(5, 7) : '', { sz: 9 }); cell(rr, 12, v ? +v.slice(8, 10) : '', { sz: 9 }); cell(rr, 13, v ? v.slice(11, 16) : '', { sz: 9 }); });
    box(r, 14, r + 1, 14, l ? l.hours : '', {});
    box(r, 15, r + 1, 15, l ? l.reason + (l.kind !== 'pre' ? `（${A.KIND_LABEL[l.kind]}）` : '') : '', { sz: 9, h: 'left' });
    box(r, 16, r + 1, 16, l ? sg['申請人'] : '', { sz: 9 }); box(r, 17, r + 1, 17, l && l.agent ? cn(l.agent) : '', { sz: 9 });
    CARD_TYPES.forEach((t, i) => box(r, 18 + i, r + 1, 18 + i, ci === i ? l.hours : '', { sz: 9, fill: 'FFF2F2F2' }));
    box(r, 27, r + 1, 27, l && sg['主管'] && ['approved', 'sent'].includes(l.st) ? sg['主管'] : '', { sz: 9 });
    box(r, 28, r + 1, 28, '', {}); box(r, 29, r + 1, 29, l && l.hours >= 24 ? '' : (l ? '—' : ''), { sz: 9, color: 'FF808080' });
    ws.getRow(r).height = 17; ws.getRow(r + 1).height = 17; r += 2;
  }
  // 合計
  box(r, 1, r, 17, `本年度合計（小時）　已取消、退回協商之假單不列入`, { sz: 9, bold: true, fill: 'FFD9E1F2' });
  CARD_TYPES.forEach((t, i) => { const c = ws.getCell(r, 18 + i); const L1 = ws.getColumn(18 + i).letter; c.value = { formula: `SUM(${L1}10:${L1}${r - 1})` }; c.font = F(9, true); c.alignment = { horizontal: 'center', vertical: 'middle' }; c.border = BD; fillC(c, 'FFD9E1F2'); });
  box(r, 27, r, 29, '', { fill: 'FFD9E1F2' }); ws.getRow(r).height = 20; r++;
  // 各假別額度與剩餘（小時；8 小時＝1 天）
  const u = b.used, cb = String(Y) === today().slice(0, 4) ? await compAvail(uid, today()) : null;
  const quota = { '事': 112, '病': 240, '特': hire ? b.ent.hours : null, '補': null, '婚': 112 };
  const left = { '事': 112 - (u['事假'] || 0) - (u['家庭照顧假'] || 0), '病': 240 - (u['病假（未住院）'] || 0), '特': hire ? Math.round((b.ent.hours - (u['特休'] || 0)) * 10) / 10 : null, '補': cb, '婚': 112 - (u['婚假'] || 0) };
  box(r, 1, r, 17, '年度額度（小時）', { sz: 9, bold: true, fill: 'FFD9E1F2' });
  CARD_TYPES.forEach((t, i) => cell(r, 18 + i, quota[t] ?? '—', { sz: 9 })); box(r, 27, r + 1, 29, '病假額度為未住院 240 小時；事假含家庭照顧假；補休為本期（25 日至隔月 24 日）餘額', { sz: 8, h: 'left' });
  ws.getRow(r).height = 22; r++;
  box(r, 1, r, 17, '剩餘（小時；8 小時＝1 天）', { sz: 9, bold: true, fill: 'FFE2EFDA' });
  CARD_TYPES.forEach((t, i) => { const v = left[t]; const x = cell(r, 18 + i, v ?? '—', { sz: 9, bold: v != null, fill: v != null && v < 0 ? 'FFC00000' : 'FFE2EFDA' }); if (v != null && v < 0) x.font = F(9, true, 'FFFFFFFF'); });
  ws.getRow(r).height = 22; r += 2;
  // 流程與注意事項（依 2026-12 決議更正）
  cell(r++, 1, '流程與注意事項：', { bold: true, border: false, h: 'left' }); ws.mergeCells(r - 1, 1, r - 1, 29);
  ['1. 請假流程：於 J Family 系統填寫假單。事前請假經部門主管核准後通知管理部；當天臨時請假與補假單送出即通知。部門主管 48 小時內未處理，系統自動通知。',
   '2. 請假以小時為單位，依南北上班時間（北部 09:00–18:00、南部 08:30–17:30）扣除午休 12:00–13:00 計算。',
   '3. 請假 3 個工作天（含）以上者，通知副本總經理，並由總經理簽核。',
   '4. 特休依勞動基準法第 38 條，採曆年制按到職日比例給假；年度終結未休時數，依同法施行細則第 24 條之 1 折發工資，於次年 1 月 5 日發給。',
   '5. 補休須於當期（每月 25 日至隔月 24 日）內休畢，不得跨期；當期未休時數依原加班費率轉為加班費（勞動基準法第 32 條之 1）。台積電假日進場不得選擇補休。',
   '6. 其他法定假別依勞工請假規則、性別平等工作法等現行規定辦理，法規修正時依生效日更新。「其他」欄註記：家照＝家庭照顧假、生理＝生理假、產檢＝產檢假、陪產＝陪產檢及陪產假、公傷＝公傷病假。']
    .forEach(t => { ws.mergeCells(r, 1, r, 29); cell(r, 1, t, { sz: 9, border: false, h: 'left' }); ws.getRow(r).height = 16; r++; });
  ws.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: slots <= 12 ? 1 : 0, horizontalCentered: true,
    margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.5, header: 0.2, footer: 0.25 }, printArea: `A1:AC${r - 1}`, printTitlesRow: '8:9' };
  ws.headerFooter = { oddFooter: '&C第 &P 頁，共 &N 頁' };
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

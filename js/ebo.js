// J Family v2.7 — EBO Daily Update（Fabmatics EBO AGV / MR 機台進度）
// 資料：ebo/robots/{rid}、ebo/fabs/{code}、ebo/ship/{key}、ebo/daily/{date}、ebo/headerMap、ebo/tplInfo、ebo/template（base64）
// 工程師在工作日報勾選今天處理的機台並更新進度 → 寫入 ebo/robots（較新的日報才覆蓋）與當天 ONSITE 名單
// 中文的「目前狀態／下一步／問題」由 Claude 翻成英文（24 小時 PC 每小時同步：ebo-pending.json → ebo-translated.json）
import { db, today } from './config.js';
import { ref, onValue, update, set, get, query, orderByKey, limitToLast } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import * as C from './ebo-core.js';
import { canEbo, isBoss, isPartner } from './perm.js';
import { fabData, onFab, ballDot, linkOf } from './fabtickets.js';

const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
const first = n => String(n || '').trim().split(/\s+/)[0];
const toast = m => { let t = $('ebToast'); if (!t) { t = document.createElement('div'); t.id = 'ebToast'; t.className = 'dr-toast'; document.body.appendChild(t); } t.textContent = m; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2200); };
const LABEL = { cs: '充電站', hsfm: 'HSFM 連線', nav: '導航設定', rackR: 'Rack Bins 完成', rackT: 'Rack Bins 總數', lpR: 'Loadports 完成', lpT: 'Loadports 總數', t72: '72h 測試', wk8: '8 週運轉（週）', health: '狀態燈號', status: '目前狀態', next: '下一步', issues: '問題', sn: 'SN', type: '機型', delivery: '交機（預計）', owner: 'Owner', fab: 'Fab', mr: 'AGV / MR' };
const LABEL_EN = { cs: 'Charging Station', hsfm: 'HSFM Connection', nav: 'Navigation Setup', rackR: 'Rack Bins ready', rackT: 'Rack Bins total', lpR: 'Loadports ready', lpT: 'Loadports total', t72: '72h Test', wk8: '8-Week Run (weeks)', health: 'Health', status: 'Current Status', next: 'Next Action', issues: 'Issues', sn: 'SN', type: 'AGV Type', delivery: 'Delivery (plan)', owner: 'Owner', fab: 'Fab', mr: 'AGV / MR' };
// 合作夥伴（Fabmatics）看英文介面
const T = (zh, en) => (isPartner(me) ? en : zh);
const LB = k => (isPartner(me) ? LABEL_EN : LABEL)[k];
export const DEFAULT_SITE = { F20: 'tsmc／F20', F14: 'tsmc／F14A', F22: 'tsmc／F22A' };

let me = null, E = { robots: {}, fabs: {}, ship: {}, daily: {}, headerMap: {}, tplInfo: null }, loaded = false, master = null;
let selDate = today(), editRid = null, shipEdit = false;
const subs = [];
export const eboData = () => E;
export const onEbo = fn => subs.push(fn);
const changed = () => { subs.forEach(f => { try { f(E); } catch (e) { console.error(e); } }); renderEbo(); };

export function startEbo(user) {
  me = user;
  const on = (k, p) => onValue(p, s => { E[k] = s.val() || (k === 'tplInfo' ? null : {}); loaded = true; changed(); }, () => { const h = $('ebHead'); if (h) h.innerHTML = `<div class="dr-hint">${T('無法讀取 EBO 資料（請確認資料庫安全規則已更新）', 'Cannot read EBO data (no permission).')}</div>`; });
  on('robots', ref(db, 'ebo/robots')); on('fabs', ref(db, 'ebo/fabs')); on('ship', ref(db, 'ebo/ship'));
  on('headerMap', ref(db, 'ebo/headerMap')); on('tplInfo', ref(db, 'ebo/tplInfo'));
  on('daily', query(ref(db, 'ebo/daily'), orderByKey(), limitToLast(31)));
  onFab(() => renderEbo());
  bindEbo();
}
export function setEboUser(u) { me = u; renderEbo(); }

// ── 共用 ──
export const fabList = () => Object.entries(E.fabs || {}).map(([code, f]) => ({ code, ...f })).sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.code.localeCompare(b.code));
export const robotsOf = code => Object.entries(E.robots || {}).map(([rid, r]) => ({ rid, ...r })).filter(r => !code || r.fab === code).sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || String(a.mr).localeCompare(String(b.mr), 'en', { numeric: true }));
const siteOf = f => (f && f.site) || DEFAULT_SITE[f && f.code] || '';
export const fabsForLabel = label => fabList().filter(f => label && siteOf(f) === label).map(f => f.code);
const allRobots = () => fabList().flatMap(f => robotsOf(f.code)).concat(robotsOf().filter(r => !E.fabs[r.fab]));
export function untranslated() {
  let n = 0; Object.values(E.robots || {}).forEach(r => C.TEXT_FIELDS.forEach(f => { if (C.enText(r, f) === null) n++; })); return n;
}
const ticketIds = r => [...new Set([...C.TEXT_FIELDS.map(f => r[f]), ...C.TEXT_FIELDS.map(f => r.en && r.en[f] && r.en[f].t)].join(' ').match(/issues\/(\d+)/g) || [])].map(x => x.split('/')[1]);
const stepCls = v => v === 'done' ? 'ok' : v === 'ongoing' ? 'mid' : v === 'n/a' ? 'na' : 'no';
const healthCls = v => v === 'On track' ? 'ok' : v === 'At risk' ? 'mid' : v === 'Blocked' ? 'bad' : v === 'Handed over' ? 'done' : 'na';
function fabCounts(code) {
  const rs = robotsOf(code);
  const handed = rs.filter(r => r.health === 'Handed over').length;
  const comm = rs.filter(r => r.health !== 'Handed over' && ['cs', 'hsfm', 'nav'].some(k => r[k] === 'done' || r[k] === 'ongoing')).length;
  const risk = rs.filter(r => r.health === 'At risk' || r.health === 'Blocked').length;
  return { n: rs.length, handed, comm, ns: rs.length - handed - comm, risk };
}
const onsiteNames = (date, code) => {
  const d = (E.daily || {})[date] || {}, ov = d.onsiteText && d.onsiteText[code];
  if (ov !== undefined && ov !== null && ov !== '') return ov;
  return [...new Set(Object.values((d.onsite || {})[code] || {}))].join(', ');
};
const summaryOf = date => { const d = (E.daily || {})[date] || {}; return { ...(d.draft || {}), ...(d.final || {}) }; };

// ═════════════ 工作日報中的 EBO 區塊 ═════════════
let formKey = '', formLabel = '';
const sel = (name, opts, v) => `<select class="dr-in" data-eb-f="${name}"><option value=""></option>${opts.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
const num = (name, v, max) => `<input class="dr-in" type="number" min="0" ${max ? `max="${max}"` : ''} step="1" inputmode="numeric" data-eb-f="${name}" value="${esc(v ?? '')}">`;
function robotFields(r) {
  return `<div class="eb-grid">
    <label>${LB('cs')}${sel('cs', C.STEP_OPTS, r.cs)}</label><label>${LB('hsfm')}${sel('hsfm', C.STEP_OPTS, r.hsfm)}</label><label>${LB('nav')}${sel('nav', C.STEP_OPTS, r.nav)}</label>
    <label>Rack Bins${T('（完成／總數）', ' (ready / total)')}<span class="eb-pair">${num('rackR', r.rackR)}<i>/</i>${num('rackT', r.rackT)}</span></label>
    <label>Loadports${T('（完成／總數）', ' (ready / total)')}<span class="eb-pair">${num('lpR', r.lpR)}<i>/</i>${num('lpT', r.lpT)}</span></label>
    <label>${LB('t72')}${sel('t72', C.T72_OPTS, r.t72)}</label><label>${LB('wk8')}${num('wk8', r.wk8, 8)}</label><label>${LB('health')}${sel('health', C.HEALTH_OPTS, r.health)}</label>
  </div>
  <label class="eb-tl">${LB('status')}<textarea class="dr-in" rows="2" data-eb-f="status" placeholder="${T('可填中文，系統會翻成英文', '')}">${esc(r.status || '')}</textarea></label>
  <label class="eb-tl">${LB('next')}<textarea class="dr-in" rows="2" data-eb-f="next" placeholder="${T('每點一行', 'One point per line')}">${esc(r.next || '')}</textarea></label>
  <label class="eb-tl">${LB('issues')}<textarea class="dr-in" rows="2" data-eb-f="issues" placeholder="${T('可貼 Redmine 連結', 'Redmine links welcome')}">${esc(r.issues || '')}</textarea></label>`;
}
const readFields = box => { const o = {}; box.querySelectorAll('[data-eb-f]').forEach(el => { const k = el.dataset.ebF; let v = el.value.trim(); if (C.NUM_FIELDS.includes(k)) v = v === '' ? '' : Math.max(0, Math.min(k === 'wk8' ? 8 : 99999, parseInt(v, 10) || 0)); o[k] = v; }); return o; };
const PROG = ['cs', 'hsfm', 'nav', 'rackR', 'rackT', 'lpR', 'lpT', 't72', 'wk8', 'health', 'status', 'next', 'issues'];

export const eboForm = {
  // label：日報案場（客戶／案場）；prev：修改日報時原本的 rec.ebo；key：每次開新表單或修改不同日報時改變
  render(label, prev, key, force) {
    const host = $('drEbo'); if (!host) return;
    const codes = fabsForLabel(label);
    if (!codes.length) { host.innerHTML = ''; formKey = key; formLabel = label; return; }
    const anyOn = host.querySelector('[data-eb-on]:checked');
    if (!force && formKey === key && formLabel === label && host.innerHTML && (anyOn || !loaded)) return;
    formKey = key; formLabel = label;
    const rs = codes.flatMap(c => robotsOf(c));
    const p = prev || {};
    host.innerHTML = `<details class="eb-form" ${Object.keys(p).length ? 'open' : ''}>
      <summary>🤖 EBO 機台進度（Fabmatics Daily Update）<span class="dr-hint">今天有處理的機台請勾選並更新，可略過</span></summary>
      ${rs.length ? rs.map(r => { const cur = p[r.rid] ? { ...r, ...p[r.rid] } : r; return `<div class="eb-fr" data-rid="${esc(r.rid)}">
        <label class="dr-check"><input type="checkbox" data-eb-on ${p[r.rid] ? 'checked' : ''}><b>${esc(r.fab)} ${esc(r.mr)}</b><span class="dr-hint">${esc(r.type || '')}</span><span class="eb-h ${healthCls(r.health)}">${esc(r.health || '—')}</span></label>
        <div class="eb-fields" ${p[r.rid] ? '' : 'hidden'}>${robotFields(cur)}</div></div>`; }).join('') : '<div class="dr-hint">此案場尚無 EBO 機台資料</div>'}
    </details>`;
    host.querySelectorAll('[data-eb-on]').forEach(cb => cb.onchange = () => { cb.closest('.eb-fr').querySelector('.eb-fields').hidden = !cb.checked; });
  },
  collect() {
    const host = $('drEbo'); if (!host) return null;
    const o = {};
    host.querySelectorAll('.eb-fr').forEach(fr => { if (fr.querySelector('[data-eb-on]').checked) o[fr.dataset.rid] = readFields(fr.querySelector('.eb-fields')); });
    return Object.keys(o).length ? o : null;
  },
  // 儲存日報後：更新機台（較新的才覆蓋）與 ONSITE 名單
  async apply(rec, label, month, id, old, oldLabel, userName) {
    const ups = {}, codes = fabsForLabel(label), nm = first(userName);
    if (old && old.date && (old.date !== rec.date || oldLabel !== label)) fabsForLabel(oldLabel).forEach(c => { ups[`daily/${old.date}/onsite/${c}/${rec.uid}`] = null; });
    if (rec.kind !== 'office') codes.forEach(c => { ups[`daily/${rec.date}/onsite/${c}/${rec.uid}`] = nm; });
    Object.entries(rec.ebo || {}).forEach(([rid, v]) => {
      const r = E.robots[rid]; if (!r || !C.isNewer(r.upd, rec.date, rec.updatedAt)) return;
      PROG.forEach(k => { if (v[k] !== undefined) ups[`robots/${rid}/${k}`] = v[k]; });
      ups[`robots/${rid}/upd`] = { at: rec.updatedAt, by: rec.uid, byName: userName || '', date: rec.date, rep: `${month}/${id}` };
    });
    if (Object.keys(ups).length) await update(ref(db, 'ebo'), ups);
  },
};

// ═════════════ EBO 頁面 ═════════════
function bindEbo() {
  const p = $('panel-ebo'); if (!p || p.dataset.bound) return; p.dataset.bound = '1';
  p.addEventListener('click', onClick);
  p.addEventListener('change', e => { if (e.target.id === 'ebDate') { selDate = e.target.value || today(); renderEbo(); } if (e.target.id === 'ebTplFile') onTemplateFile(e.target); });
}
export function renderEbo() {
  const p = $('panel-ebo'); if (!p || !me) return;
  if (!p.innerHTML.trim()) p.innerHTML = `<div class="card" id="ebHead"></div><div id="ebSummary"></div><div id="ebRobots"></div><div class="card" id="ebShip"></div><div id="ebAdmin"></div>`;
  if (document.activeElement && p.contains(document.activeElement) && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName) && document.activeElement.type !== 'file') { renderEbo.pending = true; return; }
  const can = canEbo(me), un = untranslated(), d = (E.daily || {})[selDate] || {};
  $('ebHead').innerHTML = `<div class="card-title"><span>🤖 EBO AGV / MR Daily Update</span>${can ? `<button class="btn btn-primary btn-sm" data-eb="export">⬇ ${T('匯出原廠格式', 'Export Daily Update (xlsx)')}</button>` : ''}</div>
    <div class="eb-bar"><label>${T('報告日期', 'Report date')} <input type="date" class="dr-in" id="ebDate" value="${esc(selDate)}"></label>
      <span class="dr-hint">${un ? `<span class="eb-warn">${T(`${un} 段中文尚未翻譯`, `${un} text(s) awaiting English translation`)}</span>${T('（Claude 每天 11:05／16:05／21:05 翻譯，約 15 分鐘後同步）', ' (translated 3× daily, Taiwan time 11:05 / 16:05 / 21:05)')}` : T('英文內容已齊', 'All texts in English')}${d.exp ? `　${T('上次匯出', 'Last export')}: ${esc(new Date(d.exp.at).toLocaleString(T('zh-TW', 'en-GB'), { hour12: false }))} ${esc(d.exp.byName || '')}` : ''}</span></div>
    <div class="eb-fabs">${fabList().map(f => { const c = fabCounts(f.code); return `<div class="eb-fab"><b>${esc(f.name || f.code)}</b><span>${esc(f.loc || '')}</span>
      <div class="eb-nums"><div><b>${c.n}</b>${T('台', 'Robots')}</div><div class="ok"><b>${c.handed}</b>${T('已交機', 'Handed over')}</div><div class="mid"><b>${c.comm}</b>${T('試車中', 'In comm.')}</div><div><b>${c.ns}</b>${T('未開始', 'Not started')}</div><div class="${c.risk ? 'bad' : ''}"><b>${c.risk}</b>${T('風險／卡關', 'At risk / Blocked')}</div></div>
      <div class="eb-onsite">ONSITE ${esc(selDate.slice(5).replace('-', '/'))}：${esc(onsiteNames(selDate, f.code) || '—')}</div></div>`; }).join('') || '<div class="dr-hint">' + T('尚未匯入 EBO 資料', 'No EBO data yet') + (isBoss(me) ? '：請在下方「EBO 設定」上傳原廠 Daily Update 檔' : '') + '</div>'}</div>`;
  renderSummary(can, d); renderRobots(can); renderShip(can); renderAdmin();
}

function renderSummary(can, d) {
  const s = summaryOf(selDate), dr = d.draft || {}, hasDraft = !!(dr.hl || dr.sup || dr.plan || dr.gen);
  const F = [['hl', '✔ Highlights'], ['sup', '⚠ Support needed'], ['plan', '➜ Plan tomorrow'], ['gen', 'ℹ General']];
  $('ebSummary').innerHTML = `<div class="card"><div class="card-title"><span>📝 ${T('今日重點（英文，匯出到 Highlights／Support needed）', "Today's highlights / support needed")}</span>${hasDraft ? `<span class="dr-tag">${T('Claude 草稿', 'Draft')} ${esc(dr.at ? new Date(dr.at).toLocaleString('zh-TW', { hour12: false }) : '')}</span>` : ''}</div>
    ${F.map(([k, l]) => `<label class="eb-tl">${l}<textarea class="dr-in" rows="3" id="ebS-${k}" ${can ? '' : 'readonly'}>${esc(s[k] || '')}</textarea></label>`).join('')}
    ${can ? `<div class="eb-onsite-ed">${fabList().map(f => `<label>ONSITE ${esc(f.code)}<input class="dr-in" id="ebO-${esc(f.code)}" placeholder="${esc([...new Set(Object.values((d.onsite || {})[f.code] || {}))].join(', ') || T('依日報自動帶入', 'from GBG daily reports'))}" value="${esc((d.onsiteText || {})[f.code] || '')}"></label>`).join('')}</div>
      <div class="dr-hint">${T('ONSITE 空白時依當天日報自動帶入；要改名單才需要填。', 'Leave ONSITE blank to use the names from the GBG daily reports.')}</div>
      <div class="dr-actions"><button class="btn btn-primary btn-sm" data-eb="saveSum">${T('儲存', 'Save')}</button>${hasDraft ? `<button class="btn btn-ghost btn-sm" data-eb="useDraft">${T('改回 Claude 草稿', 'Revert to draft')}</button>` : ''}</div>` : ''}</div>`;
}

function robotCard(r, can) {
  const fab = fabData(), tk = ticketIds(r).map(id => { const it = (fab.items || {})[id]; return `<a class="eb-tk" href="${linkOf({ id })}" target="_blank" rel="noopener noreferrer">${it ? ballDot(it) : ''}#${esc(id)}</a>`; }).join('');
  const tx = f => { const en = C.enText(r, f), raw = r[f] || ''; if (!raw) return '<span class="dr-hint">—</span>'; return en === null ? `<span class="eb-zh">${esc(raw)}</span><span class="eb-warn">${T('待翻譯', 'translation pending')}</span>` : `${esc(en)}${C.hasCJK(raw) && !isPartner(me) ? `<div class="eb-orig">${esc(raw)}</div>` : ''}`; };
  if (can && editRid === r.rid) return `<div class="eb-card edit" data-rid="${esc(r.rid)}"><div class="eb-grid">
      ${['fab', 'mr', 'sn', 'type', 'delivery', 'owner'].map(k => `<label>${LB(k)}<input class="dr-in" data-eb-f="${k}" value="${esc(r[k] || '')}"></label>`).join('')}</div>
      ${robotFields(r)}
      <div class="eb-grid">${C.TEXT_FIELDS.map(f => `<label class="eb-tl">${LB(f)}${T('（英文，可手動修改翻譯）', ' (English)')}<textarea class="dr-in" rows="2" data-eb-en="${f}">${esc(C.enText(r, f) ?? '')}</textarea></label>`).join('')}</div>
      <div class="dr-actions"><button class="btn btn-primary btn-sm" data-eb="saveRobot">${T('儲存', 'Save')}</button><button class="btn btn-ghost btn-sm" data-eb="cancelRobot">${T('取消', 'Cancel')}</button><button class="btn btn-danger btn-sm" data-eb="delRobot">${T('刪除機台', 'Delete robot')}</button></div></div>`;
  return `<div class="eb-card" data-rid="${esc(r.rid)}">
    <div class="eb-top"><b>${esc(r.mr)}</b><span class="eb-h ${healthCls(r.health)}">${esc(r.health || '—')}</span><span class="dr-hint">${esc(r.type || '')}${r.sn && r.sn !== 'tbd' ? ' · SN ' + esc(r.sn) : ''} · ${esc(r.delivery || '')}</span>${tk}
      ${can ? `<button class="btn btn-ghost btn-sm" data-eb="editRobot">${T('編輯', 'Edit')}</button>` : ''}</div>
    <div class="eb-steps">${['cs', 'hsfm', 'nav'].map(k => `<span class="eb-st ${stepCls(r[k])}">${LB(k)}: ${esc(r[k] || '—')}</span>`).join('')}
      <span class="eb-st">Rack ${esc(r.rackR ?? '–')}/${esc(r.rackT ?? '–')}</span><span class="eb-st">LP ${esc(r.lpR ?? '–')}/${esc(r.lpT ?? '–')}</span>
      <span class="eb-st ${r.t72 === 'passed' ? 'ok' : r.t72 === 'failed' ? 'bad' : r.t72 === 'ongoing' ? 'mid' : 'no'}">72h: ${esc(r.t72 || '—')}</span><span class="eb-st ${+r.wk8 >= 8 ? 'ok' : +r.wk8 > 0 ? 'mid' : 'no'}">${T('8 週', '8-week')}: ${esc(r.wk8 ?? 0)}/8</span></div>
    <div class="eb-txt"><div><i>Status</i>${tx('status')}</div><div><i>Next</i>${tx('next')}</div><div><i>Issues</i>${tx('issues')}</div></div>
    ${r.upd ? `<div class="dr-hint eb-upd">${T('最後更新', 'Last update')}: ${esc(r.upd.byName || '')} ${esc(String(r.upd.date || '').slice(5).replace('-', '/'))}</div>` : ''}</div>`;
}
function renderRobots(can) {
  const fl = fabList();
  $('ebRobots').innerHTML = fl.map(f => `<div class="card"><div class="card-title"><span>▌ ${esc(f.name || f.code)} · ${esc(f.loc || '')}</span>${can ? `<button class="btn btn-ghost btn-sm" data-eb="addRobot" data-fab="${esc(f.code)}">${T('新增機台', 'Add robot')}</button>` : ''}</div>
    ${robotsOf(f.code).map(r => robotCard(r, can)).join('') || `<div class="dr-hint">${T('尚無機台', 'No robots')}</div>`}</div>`).join('');
}

function renderShip(can) {
  const list = Object.entries(E.ship || {}).map(([k, v]) => ({ k, ...v })).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  const keys = Object.keys(C.SHIP_FIELDS);
  $('ebShip').innerHTML = `<div class="card-title"><span>🚚 Shipment List</span>${can ? (shipEdit ? `<span><button class="btn btn-ghost btn-sm" data-eb="addShip">${T('新增一列', 'Add row')}</button> <button class="btn btn-primary btn-sm" data-eb="saveShip">${T('儲存', 'Save')}</button> <button class="btn btn-ghost btn-sm" data-eb="cancelShip">${T('取消', 'Cancel')}</button></span>` : `<button class="btn btn-ghost btn-sm" data-eb="editShip">${T('編輯', 'Edit')}</button>`) : ''}</div>
    <div style="overflow-x:auto"><table class="data-table eb-ship"><thead><tr>${keys.map(k => `<th>${esc(C.SHIP_FIELDS[k])}</th>`).join('')}${shipEdit ? '<th></th>' : ''}</tr></thead><tbody>
    ${list.map(s => `<tr data-k="${esc(s.k)}">${keys.map(k => shipEdit ? `<td><input class="dr-in" data-sf="${k}" value="${esc(s[k] || '')}"></td>` : `<td>${esc(s[k] || '—')}</td>`).join('')}${shipEdit ? `<td><button class="btn btn-danger btn-sm" data-eb="delShip">${T('刪除', 'Delete')}</button></td>` : ''}</tr>`).join('') || `<tr><td colspan="${keys.length}" class="dr-hint">${T('尚無資料', 'No data')}</td></tr>`}
    </tbody></table></div>`;
}

function renderAdmin() {
  const host = $('ebAdmin'); if (!host) return;
  if (!isBoss(me)) { host.innerHTML = ''; return; }
  const hm = E.headerMap || {}, ti = E.tplInfo;
  const labels = master ? Object.entries(master.sites || {}).map(([, s]) => `${(master.customers[s.cust] || {}).name || ''}／${s.name}`).sort() : [];
  if (!master) get(ref(db, 'master')).then(s => { const v = s.val() || {}; master = { customers: v.customers || {}, sites: v.sites || {} }; renderAdmin(); }).catch(() => { master = { customers: {}, sites: {} }; });
  const aliasRows = (grp, F) => Object.entries(F).map(([k, v]) => `<tr><td>${esc(v)}</td><td><input class="dr-in" data-al="${grp}.${k}" value="${esc(((hm[grp] || {})[k]) || '')}" placeholder="原廠改名時填新欄名（多個用 | 分隔）"></td></tr>`).join('');
  host.innerHTML = `<div class="card"><div class="card-title"><span>⚙️ EBO 設定（主管）</span></div>
    <div class="dr-sec" style="margin-top:0">原廠範本</div>
    <div class="dr-hint">${ti ? `目前範本：${esc(ti.name || '')}（${esc(new Date(ti.at).toLocaleString('zh-TW', { hour12: false }))} ${esc(ti.byName || '')}，${esc(ti.robots ?? '')} 台機台）` : '尚未上傳範本'}</div>
    <div class="eb-bar"><input type="file" id="ebTplFile" accept=".xlsx"><label class="dr-check"><input type="checkbox" id="ebTplImport" ${Object.keys(E.robots || {}).length ? '' : 'checked'}> 同時匯入機台、案場與 Shipment List（覆蓋目前資料）</label></div>
    <div id="ebTplMsg" class="dr-hint"></div>
    <div class="dr-sec">案場對應（原廠 Fab → J Family 案場）</div>
    <div style="overflow-x:auto"><table class="data-table"><thead><tr><th>Fab</th><th>名稱</th><th>地點</th><th>PO</th><th>J Family 案場（日報）</th></tr></thead><tbody>
    ${fabList().map(f => `<tr data-fab="${esc(f.code)}"><td>${esc(f.code)}</td><td><input class="dr-in" data-ff="name" value="${esc(f.name || '')}"></td><td><input class="dr-in" data-ff="loc" value="${esc(f.loc || '')}"></td><td><input class="dr-in" data-ff="po" value="${esc(f.po || '')}"></td>
      <td><select class="dr-in" data-ff="site"><option value="">（未對應）</option>${[...new Set([...labels, siteOf(f)].filter(Boolean))].map(l => `<option ${l === siteOf(f) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td></tr>`).join('')}
    </tbody></table></div>
    <div class="dr-actions"><button class="btn btn-primary btn-sm" data-eb="saveFabs">儲存案場對應</button><button class="btn btn-ghost btn-sm" data-eb="addFab">新增 Fab</button></div>
    <div class="dr-sec">欄位名稱對照（原廠改欄名時使用）</div>
    <details><summary class="dr-hint">展開對照表</summary>
    <table class="data-table"><thead><tr><th>Daily Update 欄位</th><th>新欄名</th></tr></thead><tbody>${aliasRows('daily', C.FIELDS)}</tbody></table>
    <table class="data-table" style="margin-top:10px"><thead><tr><th>Shipment List 欄位</th><th>新欄名</th></tr></thead><tbody>${aliasRows('ship', C.SHIP_FIELDS)}</tbody></table>
    <div class="dr-actions"><button class="btn btn-primary btn-sm" data-eb="saveAlias">儲存對照表</button></div></details></div>`;
}

// ── 動作 ──
async function onClick(e) {
  const b = e.target.closest('[data-eb]'); if (!b) return;
  const a = b.dataset.eb, card = b.closest('[data-rid]'), rid = card && card.dataset.rid;
  try {
    if (a === 'export') await doExport();
    else if (a === 'saveSum') await saveSummary();
    else if (a === 'useDraft') { if (confirm(T('清除手動修改的內容，改回 Claude 草稿？', 'Discard your edits and revert to the draft?'))) { await set(ref(db, `ebo/daily/${selDate}/final`), null); toast(T('已改回草稿', 'Reverted')); } }
    else if (a === 'editRobot') { editRid = rid; renderEbo(); }
    else if (a === 'cancelRobot') { editRid = null; renderEbo(); }
    else if (a === 'saveRobot') await saveRobot(card, rid);
    else if (a === 'delRobot') { if (confirm(T('刪除這台機台？', 'Delete this robot?'))) { await set(ref(db, `ebo/robots/${rid}`), null); editRid = null; } }
    else if (a === 'addRobot') { const mr = prompt(T('機台編號（例如 MR 11）', 'Robot no. (e.g. MR 11)')); if (!mr) return; const id = C.ridOf(b.dataset.fab, mr); if (E.robots[id]) { toast(T('已有這台', 'Already exists')); return; }
      const order = Math.max(-1, ...Object.values(E.robots).map(r => r.order ?? 0)) + 1;
      await set(ref(db, `ebo/robots/${id}`), { fab: b.dataset.fab, mr: mr.trim(), sn: 'tbd', delivery: 'tbd', cs: 'not started', hsfm: 'not started', nav: 'not started', t72: 'not started', wk8: 0, order }); editRid = id; }
    else if (a === 'editShip') { shipEdit = true; renderEbo(); }
    else if (a === 'cancelShip') { shipEdit = false; renderEbo(); }
    else if (a === 'addShip') { const tb = $('ebShip').querySelector('tbody'); const tr = document.createElement('tr'); tr.dataset.k = 'new'; tr.innerHTML = Object.keys(C.SHIP_FIELDS).map(k => `<td><input class="dr-in" data-sf="${k}"></td>`).join('') + `<td><button class="btn btn-danger btn-sm" data-eb="delShip">${T('刪除', 'Delete')}</button></td>`; tb.appendChild(tr); }
    else if (a === 'delShip') { b.closest('tr').remove(); }
    else if (a === 'saveShip') await saveShip();
    else if (a === 'saveFabs') await saveFabs();
    else if (a === 'addFab') { const code = (prompt('Fab 代碼（與原廠檔 Fab 欄相同，例如 F18）') || '').trim(); if (!code || E.fabs[code]) return; await set(ref(db, `ebo/fabs/${code}`), { name: 'TSMC FAB ' + code.replace(/\D/g, ''), loc: '', po: '', order: fabList().length }); }
    else if (a === 'saveAlias') await saveAlias();
  } catch (err) { alert(T('失敗：', 'Failed: ') + (err.message || err)); }
}

async function saveSummary() {
  const o = {}; ['hl', 'sup', 'plan', 'gen'].forEach(k => { o[k] = $('ebS-' + k).value.trim(); });
  const ot = {}; fabList().forEach(f => { const el = $('ebO-' + f.code); if (el) ot[f.code] = el.value.trim(); });
  await update(ref(db, `ebo/daily/${selDate}`), { final: o, onsiteText: ot, by: me.uid, at: new Date().toISOString() });
  toast(T('已儲存', 'Saved'));
}
async function saveRobot(card, rid) {
  const r = E.robots[rid] || {}, v = readFields(card);
  const fab = (v.fab || r.fab || '').trim(), mr = (v.mr || r.mr || '').trim();
  if (!fab || !mr) { toast(T('Fab 與機台編號必填', 'Fab and robot no. are required')); return; }
  const en = { ...(r.en || {}) };
  card.querySelectorAll('[data-eb-en]').forEach(el => { const f = el.dataset.ebEn, raw = v[f] || '', t = el.value.trim(); if (C.hasCJK(raw) && t && !C.hasCJK(t)) en[f] = { h: C.hash(raw), t, by: 'manual' }; else if (!C.hasCJK(raw)) delete en[f]; });
  const nid = C.ridOf(fab, mr), rec = { ...r, ...v, fab, mr, en, upd: { at: new Date().toISOString(), by: me.uid, byName: me.name || '', date: today() } };
  const ups = {}; ups[nid] = rec; if (nid !== rid) ups[rid] = null;
  await update(ref(db, 'ebo/robots'), ups); editRid = null; toast(T('已儲存', 'Saved'));
}
async function saveShip() {
  const rows = [...$('ebShip').querySelectorAll('tbody tr[data-k]')], out = {};
  rows.forEach((tr, i) => { const o = { order: i }; tr.querySelectorAll('[data-sf]').forEach(el => { if (el.value.trim()) o[el.dataset.sf] = el.value.trim(); }); if (o.mr) out['S' + String(i).padStart(3, '0')] = o; });
  await set(ref(db, 'ebo/ship'), out); shipEdit = false; toast(T('已儲存', 'Saved'));
}
async function saveFabs() {
  const ups = {}; $('ebAdmin').querySelectorAll('tr[data-fab]').forEach(tr => { tr.querySelectorAll('[data-ff]').forEach(el => { ups[`${tr.dataset.fab}/${el.dataset.ff}`] = el.value.trim(); }); });
  await update(ref(db, 'ebo/fabs'), ups); toast(T('已儲存', 'Saved'));
}
async function saveAlias() {
  const o = { daily: {}, ship: {} }; $('ebAdmin').querySelectorAll('[data-al]').forEach(el => { const [g, k] = el.dataset.al.split('.'); if (el.value.trim()) o[g][k] = el.value.trim(); });
  await set(ref(db, 'ebo/headerMap'), o); toast(T('已儲存', 'Saved'));
}

// ── 範本上傳／初次匯入 ──
const loadExcelJS = () => window.ExcelJS ? Promise.resolve() : new Promise((res, rej) => { const s = document.createElement('script'); s.src = EXCELJS_URL; s.onload = res; s.onerror = () => rej(new Error('Excel 元件載入失敗')); document.head.appendChild(s); });
const toB64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = b => Uint8Array.from(atob(b), c => c.charCodeAt(0)).buffer;
async function onTemplateFile(input) {
  const f = input.files && input.files[0], msg = $('ebTplMsg'); if (!f) return;
  msg.textContent = '檢查中…';
  try {
    await loadExcelJS();
    const buf = await f.arrayBuffer();
    if (buf.byteLength > 2e6) throw new Error('檔案超過 2 MB');
    const p = await C.parseTemplate(window.ExcelJS, buf, E.headerMap || {});
    if (p.err || p.missing.length || p.shipMissing.length) {
      msg.innerHTML = `<span class="eb-warn">範本無法使用</span>：${esc(p.err || '')}${p.missing.length ? ` Daily Update 找不到欄位：${esc(p.missing.map(k => C.FIELDS[k]).join('、'))}` : ''}${p.shipMissing.length ? ` Shipment List 找不到欄位：${esc(p.shipMissing.map(k => C.SHIP_FIELDS[k]).join('、'))}` : ''}。<br>若原廠改了欄名，請在下方「欄位名稱對照」填入新欄名後再上傳。`;
      input.value = ''; return;
    }
    const imp = $('ebTplImport').checked;
    if (imp && Object.keys(E.robots || {}).length && !confirm(`將以檔案內容覆蓋目前的 ${Object.keys(E.robots).length} 台機台、案場與 Shipment List，確定？`)) { input.value = ''; msg.textContent = ''; return; }
    const ups = { template: toB64(buf), tplInfo: { name: f.name, at: new Date().toISOString(), by: me.uid, byName: me.name || '', robots: p.info.robots, fabs: p.info.fabs } };
    if (imp) {
      ups.robots = p.robots;
      ups.fabs = Object.fromEntries(Object.entries(p.fabs).map(([k, v]) => [k, { name: v.name, loc: v.loc, po: v.po, order: v.order, site: (E.fabs[k] && E.fabs[k].site) || DEFAULT_SITE[k] || '' }]));
      ups.ship = p.ship;
    }
    await update(ref(db, 'ebo'), ups);
    msg.textContent = `已更新範本${imp ? `，並匯入 ${p.info.robots} 台機台、${p.info.fabs} 個 Fab、${p.info.ship} 筆 Shipment` : ''}`;
  } catch (err) { msg.textContent = '失敗：' + (err.message || err); }
  input.value = '';
}

// ── 匯出 ──
async function doExport() {
  await loadExcelJS();
  const t = await get(ref(db, 'ebo/template'));
  if (!t.exists()) { alert(T('尚未上傳原廠範本，請主管在「EBO 設定」上傳', 'No template uploaded yet. Please ask GBG to upload it.')); return; }
  const un = untranslated();
  if (un && !confirm(T(`有 ${un} 段中文尚未翻譯，會以中文原文輸出。\n可先在機台卡片按「編輯」手動填英文。\n要繼續匯出嗎？`, `${un} text(s) are not translated yet and will be exported in Chinese.\nYou can use "Edit" on the robot card to enter English.\nExport anyway?`))) return;
  const robots = allRobots(), onsite = {};
  fabList().forEach(f => { onsite[f.code] = onsiteNames(selDate, f.code); });
  const ship = Object.values(E.ship || {}).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  const res = await C.buildExport(window.ExcelJS, fromB64(t.val()), { date: selDate, reportedBy: me.name || me.email || '', fabs: E.fabs, robots, onsite, summary: summaryOf(selDate), ship }, E.headerMap || {});
  const blob = new Blob([res.buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = C.fileName(selDate); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  try { await update(ref(db, `ebo/daily/${selDate}`), { exp: { at: new Date().toISOString(), by: me.uid, byName: me.name || '' } }); } catch (e) {}
  toast(T(`已匯出 ${res.rows} 台機台`, `Exported ${res.rows} robots`));
}

// 編輯中不重畫；離開輸入框後補畫
document.addEventListener('focusout', () => { if (renderEbo.pending) setTimeout(() => { const p = $('panel-ebo'); if (p && !(document.activeElement && p.contains(document.activeElement) && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName))) { renderEbo.pending = false; renderEbo(); } }, 50); });

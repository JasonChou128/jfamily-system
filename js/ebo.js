// J Family v2.7 — EBO Daily Update（Fabmatics EBO AGV / MR 機台進度）
// 資料：ebo/robots/{rid}、ebo/fabs/{code}、ebo/ship/{key}、ebo/daily/{date}、ebo/headerMap、ebo/tplInfo、ebo/template（base64）
// 工程師在工作日報勾選今天處理的機台並更新進度 → 寫入 ebo/robots（較新的日報才覆蓋）與當天 ONSITE 名單
// 中文的「目前狀態／下一步／問題」由 Claude 翻成英文（24 小時 PC 每小時同步：ebo-pending.json → ebo-translated.json）
import { db, today } from './config.js';
import { ref, onValue, update, set, get, push, query, orderByKey, limitToLast } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import * as C from './ebo-core.js';
import { canEbo, isBoss, isPartner } from './perm.js';
import { fabData, onFab, ballDot, linkOf } from './fabtickets.js';

const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
const first = n => String(n || '').trim().split(/\s+/)[0];
const toast = m => { let t = $('ebToast'); if (!t) { t = document.createElement('div'); t.id = 'ebToast'; t.className = 'dr-toast'; document.body.appendChild(t); } t.textContent = m; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2200); };
const LABEL = { cs: '充電站', hsfm: 'HSFM 連線', nav: '導航設定', rackR: 'Rack Bins 完成', rackT: 'Rack Bins 總數', lpR: 'Loadports 完成', lpT: 'Loadports 總數', t72: '72h 測試', wk8: '8 週運轉（週）', health: '狀態燈號', status: '目前狀態', next: '下一步', issues: '問題', sn: 'SN', tool: '台積機台代碼', type: '機型', delivery: '交機（預計）', owner: 'Owner', fab: 'Fab', mr: 'AGV / MR' };
const LABEL_EN = { cs: 'Charging Station', hsfm: 'HSFM Connection', nav: 'Navigation Setup', rackR: 'Rack Bins ready', rackT: 'Rack Bins total', lpR: 'Loadports ready', lpT: 'Loadports total', t72: '72h Test', wk8: '8-Week Run (weeks)', health: 'Health', status: 'Current Status', next: 'Next Action', issues: 'Issues', sn: 'SN', tool: 'TSMC Tool ID', type: 'AGV Type', delivery: 'Delivery (plan)', owner: 'Owner', fab: 'Fab', mr: 'AGV / MR' };
// 合作夥伴（Fabmatics）看英文介面
const T = (zh, en) => (isPartner(me) ? en : zh);
const LB = k => (isPartner(me) ? LABEL_EN : LABEL)[k];
export const DEFAULT_SITE = { F20: 'tsmc／F20', F14: 'tsmc／F14A', F22: 'tsmc／F22A' };

let me = null, E = { robots: {}, fabs: {}, ship: {}, daily: {}, headerMap: {}, tplInfo: null }, loaded = false, master = null;
let selDate = today(), editRid = null, shipEdit = false, imp = null;
// v2.7.1 修改紀錄：ebo/hist/{rid 或 _ship}/{id} = { at, by, byName, src, keys, before }
const newHid = () => push(ref(db, 'ebo/hist')).key;
const histOf = (src, r, keys) => ({ at: new Date().toISOString(), by: me.uid, byName: me.name || '', src, keys, before: Object.fromEntries(keys.filter(k => r && r[k] !== undefined && r[k] !== null).map(k => [k, r[k]])) });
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
      const keys = [...PROG.filter(k => v[k] !== undefined && v[k] !== r[k]), 'upd'];
      if (keys.length > 1) ups[`hist/${rid}/${newHid()}`] = { ...histOf('report', r, keys), by: rec.uid, byName: userName || '' };
      ups[`robots/${rid}/upd`] = { at: rec.updatedAt, by: rec.uid, byName: userName || '', date: rec.date, rep: `${month}/${id}` };
    });
    autoMerge(rec, month, id, userName, ups, codes);
    if (Object.keys(ups).length) await update(ref(db, 'ebo'), ups);
  },
};

// ═════════════ v2.14.0 日報自動整併 ═════════════
// 工程師沒勾 EBO 機台時，從「處理事項」裡寫到 EBO#n／MR n 的行，自動整理成「YYYY.MM.DD 內容」加到該機台 Current status（依日期插入，同一張日報修改時取代原本那行）
// v2.14.2：有勾選機台的日報也整併（加在勾選內容之後）
// EBO#n＝MR n，或台積機台代碼（tool 欄，例如 RFMX04）；只對應日報案場所屬廠區的機台；沒寫機台號的行不處理
const ROBOT_RE = /(?:EBO|MR)\s*(?:Nr\.?|No\.?)?\s*#?\s*(\d{1,3})/gi;
// v2.14.1：台積機台代碼（ebo/robots/{rid}/tool，例如 RFMX04、QFMX02）也能對應
const TOOL_RE = /\b([RQ]FMX\d{2,3})\b/gi;
const mrNo = r => { const m = String((r && r.mr) || '').match(/(\d+)/); return m ? +m[1] : null; };
// robots：[[rid, r], …]（已限定日報案場所屬廠區）；回傳 { rid: [內容…] }
export function autoLines(rec, robots) {
  const by = {};
  (rec.items || []).forEach(line => {
    const t = String(line || '').trim(); if (!t) return;
    const nums = [...t.matchAll(ROBOT_RE)].map(m => +m[1]), tools = [...t.matchAll(TOOL_RE)].map(m => m[1].toUpperCase());
    const rids = [...new Set(robots.filter(([, r]) => nums.includes(mrNo(r)) || (r.tool && tools.includes(String(r.tool).toUpperCase()))).map(([rid]) => rid))];
    if (!rids.length) return;
    const body = t.replace(ROBOT_RE, ' ').replace(TOOL_RE, ' ').replace(/#+/g, ' ').replace(/^(?:[\s,，、;；:：&＆\-–—/()（）]|and\b|與|和|及|跟)+/i, '').replace(/\s*[,，、]\s*(?=[,，、]|$)/g, '').replace(/\s{2,}/g, ' ').trim().replace(/[。.]$/, '');
    if (!body) return;
    rids.forEach(rid => { (by[rid] = by[rid] || []).push(body); });
  });
  return by;
}
const dateTag = d => String(d || '').replace(/-/g, '.');
const lineDate = l => { const m = String(l).match(/^(\d{4})[.\/-]\s?(\d{1,2})[.\/-]\s?(\d{1,2})/); return m ? `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}` : ''; };
export function mergeStatus(status, line, oldLine) {
  let ls = String(status || '').split('\n').filter(x => x.trim() !== '');
  if (line && oldLine === line && ls.includes(line)) return ls.join('\n');   // 內容沒變就不動（避免同日多行互換順序）
  if (oldLine) ls = ls.filter(x => x !== oldLine);
  if (ls.includes(line)) return ls.join('\n');
  const d = lineDate(line); let at = ls.length;
  for (let i = 0; i < ls.length; i++) { const ld = lineDate(ls[i]); if (ld && ld > d) { at = i; break; } }
  ls.splice(at, 0, line); return ls.join('\n');
}
function autoMerge(rec, month, id, userName, ups, codes) {
  if (!rec || rec.kind === 'office') return;
  const key = `${month}_${id}`, ticked = rec.ebo || {};
  // 只對應這張日報案場所屬廠區的機台（例如 F14 的 MR9 不會被當成 F20 MR 9）
  const robots = Object.entries(E.robots || {}).filter(([, r]) => (codes || []).includes(r.fab));
  const by = autoLines(rec, robots);
  // 先清掉這張日報以前整併過、這次已不再提到的機台
  robots.forEach(([rid, r]) => { const old = r.auto && r.auto[key]; if (!old) return;
    if (by[rid]) return;
    ups[`robots/${rid}/status`] = mergeStatus(ups[`robots/${rid}/status`] ?? r.status, '', old).split('\n').filter(Boolean).join('\n'); ups[`robots/${rid}/auto/${key}`] = null; });
  Object.entries(by).forEach(([rid, bodies]) => {
    const r = E.robots[rid]; if (!r) return;
    const line = `${dateTag(rec.date)} ${bodies.join('; ')}`, old = r.auto && r.auto[key];
    const st = mergeStatus(ups[`robots/${rid}/status`] ?? r.status, line, old);
    if (st === r.status && old === line) return;
    ups[`robots/${rid}/status`] = st; ups[`robots/${rid}/auto/${key}`] = line;
    ups[`hist/${rid}/${newHid()}`] = { ...histOf('report-auto', r, ['status', 'upd']), by: rec.uid, byName: userName || '' };
    if (C.isNewer(r.upd, rec.date, rec.updatedAt)) ups[`robots/${rid}/upd`] = { at: rec.updatedAt, by: rec.uid, byName: userName || '', date: rec.date, rep: `${month}/${id}`, auto: true };
  });
}
export const eboAutoMerge = autoMerge;   // 給一次性補資料使用

// ═════════════ EBO 頁面 ═════════════
function bindEbo() {
  const p = $('panel-ebo'); if (!p || p.dataset.bound) return; p.dataset.bound = '1';
  p.addEventListener('click', onClick);
  // v2.7.2：原文含中文時才顯示英文翻譯欄位
  p.addEventListener('input', e => { const el = e.target; if (!el.matches('.eb-card.edit [data-eb-f]') || !C.TEXT_FIELDS.includes(el.dataset.ebF)) return;
    const w = el.closest('.eb-card').querySelector(`[data-en-wrap="${el.dataset.ebF}"]`); if (w) w.hidden = !C.hasCJK(el.value); });
  p.addEventListener('change', e => { if (e.target.id === 'ebDate') { selDate = e.target.value || today(); renderEbo(); } if (e.target.id === 'ebTplFile') onTemplateFile(e.target); if (e.target.id === 'ebImpFile') onImportFile(e.target); if (e.target.id === 'ebImpAll') document.querySelectorAll('#ebImport [data-imp]').forEach(c => { c.checked = e.target.checked; }); });
}
export function renderEbo() {
  const p = $('panel-ebo'); if (!p || !me) return;
  if (!p.innerHTML.trim()) p.innerHTML = `<div class="card" id="ebHead"></div><div id="ebImport"></div><div id="ebSummary"></div><div id="ebRobots"></div><div class="card" id="ebShip"></div><div id="ebAdmin"></div>`;
  if (document.activeElement && p.contains(document.activeElement) && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName) && document.activeElement.type !== 'file') { renderEbo.pending = true; return; }
  const can = canEbo(me), un = untranslated(), d = (E.daily || {})[selDate] || {};
  $('ebHead').innerHTML = `<div class="card-title"><span>🤖 EBO AGV / MR Daily Update</span>${can ? `<span class="eb-btns"><label class="btn btn-ghost btn-sm">⬆ ${T('從 Excel 匯入更新', 'Import from Excel')}<input type="file" id="ebImpFile" accept=".xlsx" hidden></label><button class="btn btn-primary btn-sm" data-eb="export">⬇ ${T('匯出原廠格式', 'Export Daily Update (xlsx)')}</button></span>` : ''}</div>
    <div class="eb-bar"><label>${T('報告日期', 'Report date')} <input type="date" class="dr-in" id="ebDate" value="${esc(selDate)}"></label>
      <span class="dr-hint">${un ? `<span class="eb-warn">${T(`${un} 段中文尚未翻譯`, `${un} text(s) awaiting English translation`)}</span>${T('（Claude 每天 11:05／16:05／21:05 翻譯，約 15 分鐘後同步）', ' (translated 3× daily, Taiwan time 11:05 / 16:05 / 21:05)')}` : T('英文內容已齊', 'All texts in English')}${d.exp ? `　${T('上次匯出', 'Last export')}: ${esc(new Date(d.exp.at).toLocaleString(T('zh-TW', 'en-GB'), { hour12: false }))} ${esc(d.exp.byName || '')}` : ''}</span></div>
    <div class="eb-fabs">${fabList().map(f => { const c = fabCounts(f.code); return `<div class="eb-fab"><b>${esc(f.name || f.code)}</b><span>${esc(f.loc || '')}</span>
      <div class="eb-nums"><div><b>${c.n}</b>${T('台', 'Robots')}</div><div class="ok"><b>${c.handed}</b>${T('已交機', 'Handed over')}</div><div class="mid"><b>${c.comm}</b>${T('試車中', 'In comm.')}</div><div><b>${c.ns}</b>${T('未開始', 'Not started')}</div><div class="${c.risk ? 'bad' : ''}"><b>${c.risk}</b>${T('風險／卡關', 'At risk / Blocked')}</div></div>
      <div class="eb-onsite">ONSITE ${esc(selDate.slice(5).replace('-', '/'))}：${esc(onsiteNames(selDate, f.code) || '—')}</div></div>`; }).join('') || '<div class="dr-hint">' + T('尚未匯入 EBO 資料', 'No EBO data yet') + (isBoss(me) ? '：請在下方「EBO 設定」上傳原廠 Daily Update 檔' : '') + '</div>'}</div>`;
  renderImport(); renderSummary(can, d); renderRobots(can); renderShip(can); renderAdmin();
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
      ${['fab', 'mr', 'tool', 'sn', 'type', 'delivery', 'owner'].map(k => `<label>${LB(k)}<input class="dr-in" data-eb-f="${k}" value="${esc(r[k] || '')}"></label>`).join('')}</div>
      ${robotFields(r)}
      <div class="eb-grid">${C.TEXT_FIELDS.map(f => `<label class="eb-tl eb-enw" data-en-wrap="${f}" ${C.hasCJK(r[f]) ? '' : 'hidden'}>↳ ${LB(f)}${T('：上方中文的英文翻譯（匯出用，可修改）', ': English translation of the Chinese text above (used for export)')}<textarea class="dr-in" rows="2" data-eb-en="${f}">${esc(C.hasCJK(r[f]) ? (C.enText(r, f) ?? '') : '')}</textarea></label>`).join('')}</div>
      <div class="dr-actions"><button class="btn btn-primary btn-sm" data-eb="saveRobot">${T('儲存', 'Save')}</button><button class="btn btn-ghost btn-sm" data-eb="cancelRobot">${T('取消', 'Cancel')}</button><button class="btn btn-danger btn-sm" data-eb="delRobot">${T('刪除機台', 'Delete robot')}</button></div>
      <div class="eb-hist" id="ebHist-${esc(r.rid)}"><span class="dr-hint">${T('載入修改紀錄…', 'Loading history…')}</span></div></div>`;
  return `<div class="eb-card" data-rid="${esc(r.rid)}">
    <div class="eb-top"><b>${esc(r.mr)}</b><span class="eb-h ${healthCls(r.health)}">${esc(r.health || '—')}</span><span class="dr-hint">${r.tool ? esc(r.tool) + ' · ' : ''}${esc(r.type || '')}${r.sn && r.sn !== 'tbd' ? ' · SN ' + esc(r.sn) : ''} · ${esc(r.delivery || '')}</span>${tk}
      ${can ? `<button class="btn btn-ghost btn-sm" data-eb="editRobot">${T('編輯', 'Edit')}</button>` : ''}</div>
    <div class="eb-steps">${['cs', 'hsfm', 'nav'].map(k => `<span class="eb-st ${stepCls(r[k])}">${LB(k)}: ${esc(r[k] || '—')}</span>`).join('')}
      <span class="eb-st">Rack ${esc(r.rackR ?? '–')}/${esc(r.rackT ?? '–')}</span><span class="eb-st">LP ${esc(r.lpR ?? '–')}/${esc(r.lpT ?? '–')}</span>
      <span class="eb-st ${r.t72 === 'passed' ? 'ok' : r.t72 === 'failed' ? 'bad' : r.t72 === 'ongoing' ? 'mid' : 'no'}">72h: ${esc(r.t72 || '—')}</span><span class="eb-st ${+r.wk8 >= 8 ? 'ok' : +r.wk8 > 0 ? 'mid' : 'no'}">${T('8 週', '8-week')}: ${esc(r.wk8 ?? 0)}/8</span></div>
    <div class="eb-txt"><div><i>Status</i>${tx('status')}</div><div><i>Next</i>${tx('next')}</div><div><i>Issues</i>${tx('issues')}</div></div>
    ${r.upd ? `<div class="dr-hint eb-upd">${T('最後更新', 'Last update')}: ${esc(r.upd.byName || '')} ${esc(String(r.upd.date || '').slice(5).replace('-', '/'))}</div>` : ''}</div>`;
}
const SRC = { report: ['日報', 'daily report'], edit: ['EBO 頁編輯', 'edited'], import: ['Excel 匯入', 'Excel import'], delete: ['刪除', 'deleted'], revert: ['還原', 'reverted'] };
async function loadHist(path, el, kind) {
  try {
    const sn = await get(query(ref(db, `ebo/hist/${path}`), orderByKey(), limitToLast(10)));
    const list = Object.entries(sn.val() || {}).reverse();
    el.innerHTML = `<div class="dr-sec" style="margin-top:8px">${T('修改紀錄（最近 10 筆）', 'History (last 10)')}</div>` + (list.length ? list.map(([hid, h]) => `<div class="eb-hrow"><span>${esc(new Date(h.at).toLocaleString(T('zh-TW', 'en-GB'), { hour12: false }))} · ${esc(h.byName || '')} · ${esc(T(...(SRC[h.src] || [h.src, h.src])))}</span>
      <span class="dr-hint">${kind === 'ship' ? '' : esc((h.keys || []).filter(k => k !== 'upd' && k !== 'en').map(k => `${LB(k) || k}: ${h.before && h.before[k] !== undefined ? h.before[k] : '—'}`).join('；').slice(0, 220))}</span>
      <button class="btn btn-ghost btn-sm" data-eb="${kind === 'ship' ? 'revertShip' : 'revert'}" data-h="${esc(hid)}">${T('還原到這次修改前', 'Restore to before this')}</button></div>`).join('') : `<div class="dr-hint">${T('尚無紀錄', 'No history')}</div>`);
  } catch (e) { el.innerHTML = `<div class="dr-hint">${T('無法讀取修改紀錄', 'Cannot read history')}</div>`; }
}
function renderRobots(can) {
  const fl = fabList();
  $('ebRobots').innerHTML = fl.map(f => `<div class="card"><div class="card-title"><span>▌ ${esc(f.name || f.code)} · ${esc(f.loc || '')}</span>${can ? `<button class="btn btn-ghost btn-sm" data-eb="addRobot" data-fab="${esc(f.code)}">${T('新增機台', 'Add robot')}</button>` : ''}</div>
    ${robotsOf(f.code).map(r => robotCard(r, can)).join('') || `<div class="dr-hint">${T('尚無機台', 'No robots')}</div>`}</div>`).join('');
  if (can) $('ebRobots').insertAdjacentHTML('beforeend', `<div class="eb-deleted" id="ebDeleted"><button class="btn btn-ghost btn-sm" data-eb="showDeleted">${T('還原已刪除的機台', 'Restore a deleted robot')}</button></div>`);
  if (can && editRid) { const el = $('ebHist-' + editRid); if (el) loadHist(editRid, el, 'robot'); }
}

function renderShip(can) {
  const list = Object.entries(E.ship || {}).map(([k, v]) => ({ k, ...v })).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  const keys = Object.keys(C.SHIP_FIELDS);
  $('ebShip').innerHTML = `<div class="card-title"><span>🚚 Shipment List</span>${can ? (shipEdit ? `<span><button class="btn btn-ghost btn-sm" data-eb="addShip">${T('新增一列', 'Add row')}</button> <button class="btn btn-primary btn-sm" data-eb="saveShip">${T('儲存', 'Save')}</button> <button class="btn btn-ghost btn-sm" data-eb="cancelShip">${T('取消', 'Cancel')}</button></span>` : `<button class="btn btn-ghost btn-sm" data-eb="editShip">${T('編輯', 'Edit')}</button>`) : ''}</div>
    <div style="overflow-x:auto"><table class="data-table eb-ship"><thead><tr>${keys.map(k => `<th>${esc(C.SHIP_FIELDS[k])}</th>`).join('')}${shipEdit ? '<th></th>' : ''}</tr></thead><tbody>
    ${list.map(s => `<tr data-k="${esc(s.k)}">${keys.map(k => shipEdit ? `<td><input class="dr-in" data-sf="${k}" value="${esc(s[k] || '')}"></td>` : `<td>${esc(s[k] || '—')}</td>`).join('')}${shipEdit ? `<td><button class="btn btn-danger btn-sm" data-eb="delShip">${T('刪除', 'Delete')}</button></td>` : ''}</tr>`).join('') || `<tr><td colspan="${keys.length}" class="dr-hint">${T('尚無資料', 'No data')}</td></tr>`}
    </tbody></table></div>${can && shipEdit ? '<div class="eb-hist" id="ebHistShip"></div>' : ''}`;
  if (can && shipEdit) loadHist('_ship', $('ebHistShip'), 'ship');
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
    else if (a === 'delRobot') { if (confirm(T('刪除這台機台？（可在修改紀錄還原）', 'Delete this robot? (can be restored from history)'))) { const r = E.robots[rid]; await update(ref(db, 'ebo'), { [`hist/${rid}/${newHid()}`]: histOf('delete', r, Object.keys(r)), [`robots/${rid}`]: null }); editRid = null; } }
    else if (a === 'revert') await revertRobot(rid, b.dataset.h);
    else if (a === 'revertShip') await revertShip(b.dataset.h);
    else if (a === 'showDeleted') {
      const all = (await get(ref(db, 'ebo/hist'))).val() || {};
      const del = Object.entries(all).filter(([k]) => k !== '_ship' && !E.robots[k]).map(([k, hs]) => { const last = Object.entries(hs).pop(); return [k, last]; }).filter(([, l]) => l && l[1].src === 'delete');
      $('ebDeleted').innerHTML = del.length ? del.map(([k, [hid, h]]) => `<div class="eb-hrow" data-rid="${esc(k)}"><span>${esc(k.replace('_', ' '))} · ${esc(new Date(h.at).toLocaleString(T('zh-TW', 'en-GB'), { hour12: false }))} · ${esc(h.byName || '')}</span><button class="btn btn-ghost btn-sm" data-eb="revert" data-h="${esc(hid)}">${T('還原', 'Restore')}</button></div>`).join('') : `<span class="dr-hint">${T('沒有已刪除的機台', 'No deleted robots')}</span>`;
    }
    else if (a === 'impApply') await applyImport();
    else if (a === 'impCancel') { imp = null; renderEbo(); }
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
  const keys = [...new Set([...Object.keys(r), ...Object.keys(rec)])].filter(k => JSON.stringify(r[k] ?? null) !== JSON.stringify(rec[k] ?? null));
  const ups = {}; ups[`robots/${nid}`] = rec; if (nid !== rid) ups[`robots/${rid}`] = null;
  if (keys.length > 1) ups[`hist/${nid}/${newHid()}`] = histOf('edit', r, keys);
  await update(ref(db, 'ebo'), ups); editRid = null; toast(T('已儲存', 'Saved'));
}
async function saveShip() {
  const rows = [...$('ebShip').querySelectorAll('tbody tr[data-k]')], out = {};
  rows.forEach((tr, i) => { const o = { order: i }; tr.querySelectorAll('[data-sf]').forEach(el => { if (el.value.trim()) o[el.dataset.sf] = el.value.trim(); }); if (o.mr) out['S' + String(i).padStart(3, '0')] = o; });
  await update(ref(db, 'ebo'), { ship: out, [`hist/_ship/${newHid()}`]: { at: new Date().toISOString(), by: me.uid, byName: me.name || '', src: 'edit', before: E.ship || {} } }); shipEdit = false; toast(T('已儲存', 'Saved'));
}
async function saveFabs() {
  const ups = {}; $('ebAdmin').querySelectorAll('tr[data-fab]').forEach(tr => { tr.querySelectorAll('[data-ff]').forEach(el => { ups[`${tr.dataset.fab}/${el.dataset.ff}`] = el.value.trim(); }); });
  await update(ref(db, 'ebo/fabs'), ups); toast(T('已儲存', 'Saved'));
}
async function saveAlias() {
  const o = { daily: {}, ship: {} }; $('ebAdmin').querySelectorAll('[data-al]').forEach(el => { const [g, k] = el.dataset.al.split('.'); if (el.value.trim()) o[g][k] = el.value.trim(); });
  await set(ref(db, 'ebo/headerMap'), o); toast(T('已儲存', 'Saved'));
}

// ── 還原 ──
async function revertRobot(rid, hid) {
  const h = (await get(ref(db, `ebo/hist/${rid}/${hid}`))).val(); if (!h) return;
  if (!confirm(T('把這台機台還原到這次修改之前？', 'Restore this robot to before this change?'))) return;
  const r = E.robots[rid] || {}, keys = h.keys || Object.keys(h.before || {}), ups = {};
  keys.forEach(k => { ups[`robots/${rid}/${k}`] = (h.before || {})[k] ?? null; });
  ups[`hist/${rid}/${newHid()}`] = histOf('revert', r, keys);
  if (!E.robots[rid] && h.before && (!h.before.fab || !h.before.mr)) { toast(T('紀錄不完整，無法還原', 'Incomplete history')); return; }
  await update(ref(db, 'ebo'), ups); toast(T('已還原', 'Restored'));
}
async function revertShip(hid) {
  const h = (await get(ref(db, `ebo/hist/_ship/${hid}`))).val(); if (!h) return;
  if (!confirm(T('把 Shipment List 還原到這次修改之前？', 'Restore the Shipment List to before this change?'))) return;
  await update(ref(db, 'ebo'), { ship: h.before || null, [`hist/_ship/${newHid()}`]: { at: new Date().toISOString(), by: me.uid, byName: me.name || '', src: 'revert', before: E.ship || {} } });
  shipEdit = false; toast(T('已還原', 'Restored'));
}

// ── 從 Excel 匯入更新（v2.7.1）：先比對差異，勾選後才套用 ──
async function onImportFile(input) {
  const f = input.files && input.files[0]; if (!f) return;
  try {
    await loadExcelJS();
    const buf = await f.arrayBuffer();
    if (buf.byteLength > 2e6) throw new Error(T('檔案超過 2 MB', 'File larger than 2 MB'));
    const p = await C.parseTemplate(window.ExcelJS, buf, E.headerMap || {});
    if (p.err || p.missing.length) throw new Error(p.err || T('找不到欄位：', 'Columns not found: ') + p.missing.map(k => C.FIELDS[k]).join(', '));
    const list = C.diffImport(p, { robots: E.robots, ship: E.ship, summary: summaryOf(selDate) });
    imp = { name: f.name, date: p.reportDate, list };
    renderEbo();
    $('ebImport').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) { alert(T('匯入失敗：', 'Import failed: ') + (err.message || err)); }
  input.value = '';
}
const showV = v => { if (v === undefined || v === null || v === '') return '<span class="dr-hint">—</span>'; return esc(typeof v === 'object' ? '' : v); };
function renderImport() {
  const host = $('ebImport'); if (!host) return;
  if (!imp || !canEbo(me)) { host.innerHTML = ''; return; }
  const L = imp.list, F = { ...(isPartner(me) ? LABEL_EN : LABEL), hl: 'Highlights', sup: 'Support needed', plan: 'Plan tomorrow', gen: 'General', ...Object.fromEntries(Object.entries(C.SHIP_FIELDS).map(([k, v]) => ['ship.' + k, v])) };
  const what = x => x.kind === 'newRobot' ? T('新增機台', 'new robot') : x.kind === 'newShip' ? T('新增 Shipment 列', 'new shipment row') : x.kind === 'ship' ? 'Shipment · ' + (C.SHIP_FIELDS[x.f] || x.f) : x.kind === 'sum' ? `${F[x.f]}（${selDate}）` : (F[x.f] || x.f);
  host.innerHTML = `<div class="card eb-imp"><div class="card-title"><span>⬆ ${T('從 Excel 匯入更新', 'Import from Excel')}：${esc(imp.name)}</span><span class="dr-hint">${T('檔案報告日期', 'File report date')} ${esc(imp.date || '—')}</span></div>
    ${L.length ? `<p class="dr-hint">${T(`找到 ${L.length} 項不同。請勾選要套用的項目；標示 ⚠ 的是系統內有比檔案更新的資料（例如工程師日報），預設不勾。每台機台的修改都會留下紀錄，可以還原。`, `${L.length} difference(s) found. Tick the changes to apply. Rows marked ⚠ have newer data in the system (e.g. a GBG daily report after the file date) and are unticked by default. All changes are logged and can be restored.`)}</p>
    <div style="overflow-x:auto"><table class="data-table"><thead><tr><th><input type="checkbox" id="ebImpAll" checked></th><th>${T('項目', 'Item')}</th><th>${T('欄位', 'Field')}</th><th>${T('目前', 'Current')}</th><th>${T('檔案', 'File')}</th></tr></thead><tbody>
    ${L.map((x, i) => `<tr class="${x.newer ? 'eb-old' : ''}"><td><input type="checkbox" data-imp="${i}" ${x.newer || (x.kind === 'sum' && imp.date && imp.date !== selDate) ? '' : 'checked'}></td><td>${esc(x.label)}</td><td>${esc(what(x))}${x.kind === 'sum' && imp.date && imp.date !== selDate ? `<div class="eb-warn">⚠ ${T('檔案日期與報告日期不同', 'file date differs from report date')}</div>` : ''}${x.newer ? `<div class="eb-warn">⚠ ${T('系統較新', 'newer in system')}：${esc(x.newer.byName || '')} ${esc(String(x.newer.date || '').slice(5).replace('-', '/'))}</div>` : ''}</td>
      <td class="eb-v">${x.kind.startsWith('new') ? '' : showV(x.cur)}</td><td class="eb-v">${x.kind.startsWith('new') ? esc(x.kind === 'newRobot' ? `${x.val.type || ''} ${x.val.health || ''}` : `${x.val.site || ''} ${x.val.delivery || ''}`) : showV(x.val)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="dr-actions"><button class="btn btn-primary btn-sm" data-eb="impApply">${T('套用勾選的項目', 'Apply selected')}</button><button class="btn btn-ghost btn-sm" data-eb="impCancel">${T('取消', 'Cancel')}</button></div>`
    : `<p class="dr-hint">${T('檔案內容與系統相同，沒有需要更新的項目。', 'No differences — the system is already up to date.')}</p><div class="dr-actions"><button class="btn btn-ghost btn-sm" data-eb="impCancel">${T('關閉', 'Close')}</button></div>`}</div>`;
}
async function applyImport() {
  if (!imp) return;
  const pick = [...document.querySelectorAll('#ebImport [data-imp]:checked')].map(c => imp.list[+c.dataset.imp]);
  if (!pick.length) { toast(T('沒有勾選任何項目', 'Nothing selected')); return; }
  const ups = {}, now = new Date().toISOString(), byR = {}, upd = { at: now, by: me.uid, byName: me.name || '', date: today(), src: 'import' };
  let order = Math.max(-1, ...Object.values(E.robots || {}).map(r => r.order ?? 0));
  pick.filter(x => x.kind === 'robot').forEach(x => { (byR[x.id] = byR[x.id] || []).push(x); });
  Object.entries(byR).forEach(([rid, xs]) => {
    const r = E.robots[rid], keys = [...new Set([...xs.map(x => x.f), 'upd'])];
    xs.forEach(x => { ups[`robots/${rid}/${x.f}`] = x.val === '' ? null : x.val; if (C.TEXT_FIELDS.includes(x.f)) { ups[`robots/${rid}/en/${x.f}`] = null; if (!keys.includes('en')) keys.push('en'); } });
    ups[`robots/${rid}/upd`] = upd;
    ups[`hist/${rid}/${newHid()}`] = histOf('import', r, keys);
  });
  pick.filter(x => x.kind === 'newRobot').forEach(x => { ups[`robots/${x.id}`] = { ...x.val, order: ++order, upd }; ups[`hist/${x.id}/${newHid()}`] = histOf('import', {}, Object.keys(x.val)); });
  const sp = pick.filter(x => x.kind === 'ship' || x.kind === 'newShip');
  if (sp.length) {
    ups[`hist/_ship/${newHid()}`] = { at: now, by: me.uid, byName: me.name || '', src: 'import', before: E.ship || {} };
    let n = Object.keys(E.ship || {}).length;
    sp.forEach(x => { if (x.kind === 'ship') ups[`ship/${x.id}/${x.f}`] = x.val === '' ? null : x.val; else { const k = 'S' + String(1000 + n).slice(1) + 'i'; ups[`ship/${k}`] = { ...x.val, order: n++ }; } });
  }
  const sm = pick.filter(x => x.kind === 'sum');
  if (sm.length) { const cur = summaryOf(selDate), o = { hl: cur.hl || '', sup: cur.sup || '', plan: cur.plan || '', gen: cur.gen || '' }; sm.forEach(x => { o[x.f] = x.val; }); ups[`daily/${selDate}/final`] = o; ups[`daily/${selDate}/by`] = me.uid; ups[`daily/${selDate}/at`] = now; }
  await update(ref(db, 'ebo'), ups);
  imp = null; toast(T(`已套用 ${pick.length} 項`, `Applied ${pick.length} change(s)`));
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

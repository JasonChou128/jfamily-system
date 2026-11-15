// J Family v2.7 — EBO Daily Update 核心（網頁與 24 小時 PC 共用；PC 版檔名 ebo-core.mjs，內容須一致）
// 不直接 import ExcelJS：呼叫端傳入（網頁用 CDN 的 window.ExcelJS，PC 用 npm 的 exceljs）
// 範本 = 原廠提供的 Daily Update xlsx；依「欄位名稱」找欄（可用 ebo/headerMap 對照新名稱），列數依機台數動態重建

// ── 欄位定義（key → 原廠欄名） ──
export const FIELDS = {
  fab: 'Fab', mr: 'AGV / MR', sn: 'SN', type: 'AGV Type', delivery: 'Delivery (plan)',
  cs: 'Charging Station', hsfm: 'HSFM Connection', nav: 'Navigation Setup',
  rackR: 'Rack Bins ready', rackT: 'Rack Bins total', lpR: 'Loadports ready', lpT: 'Loadports total',
  t72: '72h Test', wk8: '8-Week Run', health: 'Health', status: 'Current Status', next: 'Next Action', issues: 'Issues', owner: 'Owner',
};
export const SHIP_FIELDS = {
  mr: 'MR', site: 'Site', po: 'PO No.', poFrom: 'PO from', delivery: 'Delivery (plan)', shipSt: 'Shipment status', vka: 'VKA',
  fmx: 'Originally built in FMX as', fa: 'FA / SN', project: 'Project', otext: 'Order text', note: 'Note',
};
export const STEP_OPTS = ['done', 'ongoing', 'not started', 'n/a'];
export const T72_OPTS = ['not started', 'ongoing', 'failed', 'passed'];
export const HEALTH_OPTS = ['On track', 'At risk', 'Blocked', 'Handed over'];
export const TEXT_FIELDS = ['status', 'next', 'issues'];          // 可填中文、需翻譯的欄位
export const NUM_FIELDS = ['rackR', 'rackT', 'lpR', 'lpT', 'wk8'];

export const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const hasCJK = s => /[　-〿㐀-鿿豈-﫿＀-￯]/.test(String(s || ''));
// djb2（網頁與 PC 必須相同）：用來判斷英文翻譯是否對應目前的中文內容
export const hash = s => { let h = 5381; const t = String(s ?? ''); for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0; return h.toString(36); };
export const ridOf = (fab, mr) => `${String(fab || '').trim()}_${String(mr || '').replace(/\s+/g, '')}`.replace(/[.#$/\[\]]/g, '_');
export const mrKey = mr => String(mr || '').replace(/\s+/g, '').toUpperCase();

// 英文輸出：英文欄位直接用；中文有對應翻譯就用翻譯；沒有翻譯回傳 null
export function enText(r, f) {
  const v = r && r[f]; if (v === undefined || v === null || v === '') return '';
  if (!hasCJK(v)) return String(v);
  const en = r.en && r.en[f];
  return en && en.h === hash(v) && en.t ? en.t : null;
}

const cellText = c => {
  const v = c && c.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map(x => x.text).join('');
    if (v.text !== undefined) return String(v.text);
    if (v.result !== undefined) return v.result instanceof Date ? v.result.toISOString().slice(0, 10) : String(v.result);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (v.formula) return '';
  }
  return String(v);
};
const colL = n => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const parseAddr = a => { const m = /^([A-Z]+)(\d+)$/.exec(a); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { c, r: +m[2] }; };
const parseRange = s => { const [a, b] = s.split(':'); const x = parseAddr(a), y = parseAddr(b || a); return { t: x.r, l: x.c, b: y.r, r: y.c }; };
const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));

// 依欄名找欄：aliases = { key: '新欄名' }（主管在系統設定維護）
function locate(ws, fields, aliases, mustKeys) {
  const want = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, [norm(v), ...(aliases && aliases[k] ? String(aliases[k]).split('|').map(norm) : [])].filter(Boolean)]));
  let best = null;
  for (let r = 1; r <= Math.min(ws.rowCount, 40); r++) {
    const row = ws.getRow(r), map = {};
    for (let c = 1; c <= Math.max(ws.columnCount, 30); c++) {
      const t = norm(cellText(row.getCell(c))); if (!t) continue;
      Object.entries(want).forEach(([k, arr]) => { if (!map[k] && arr.includes(t)) map[k] = c; });
    }
    const n = Object.keys(map).length;
    if (mustKeys.every(k => map[k]) && (!best || n > best.n)) best = { row: r, map, n };
  }
  if (!best) return { row: 0, map: {}, missing: Object.keys(fields) };
  return { row: best.row, map: best.map, missing: Object.keys(fields).filter(k => !best.map[k]) };
}
const findSheet = (wb, re) => wb.worksheets.find(w => re.test(w.name));

// 結構分析：表頭、機台區段（▌ 案場列）、LEGEND 以後的尾段、摘要列
function analyze(ws, aliases) {
  const L = locate(ws, FIELDS, aliases, ['fab', 'mr']);
  if (!L.row) return { err: '找不到機台表頭（Fab、AGV / MR）' };
  const fabCol = L.map.fab, start = L.row + 1;
  let legend = 0;
  for (let r = start; r <= ws.rowCount; r++) if (norm(cellText(ws.getRow(r).getCell(1))) === 'legend') { legend = r; break; }
  const end = legend ? legend - 1 : ws.rowCount;
  const blocks = []; let cur = null;
  for (let r = start; r < end; r++) {
    const a = cellText(ws.getRow(r).getCell(fabCol)).trim(), mr = L.map.mr ? cellText(ws.getRow(r).getCell(L.map.mr)).trim() : '';
    if (/^▌/.test(a)) { cur = { bar: r, robots: [], spacer: 0 }; blocks.push(cur); continue; }
    if (cur && a && mr) { cur.robots.push(r); continue; }
    if (cur && !a && !mr && !cur.spacer && cur.robots.length) cur.spacer = r;
  }
  blocks.forEach(b => { b.code = b.robots.length ? cellText(ws.getRow(b.robots[0]).getCell(fabCol)).trim() : ''; });
  // 摘要公式範圍（例如 $A$14:$A$31）
  let sumRows = [];
  for (let r = 1; r < L.row; r++) {
    const row = ws.getRow(r); let has = false;
    row.eachCell({ includeEmpty: false }, c => { if (c.value && c.value.formula && /COUNTIFS|SUMPRODUCT/i.test(c.value.formula)) has = true; });
    if (has) sumRows.push(r);
  }
  return { L, start, legend, end, blocks, sumRows };
}

// 解析 BAR 文字：▌ TSMC FAB 20  ·  Hsinchu      7 robots   ·   PO 4507527797 / 4507527838
function parseBar(t) {
  const s = String(t || '').replace(/^▌\s*/, '');
  const parts = s.split(/\s+·\s+/);
  const name = (parts[0] || '').trim();
  const loc = ((parts[1] || '').replace(/\s+\d+\s+robots?.*$/i, '')).trim();
  const po = (s.match(/PO\s+(.+)$/i) || [])[1] || '';
  return { name, loc, po: po.trim() };
}
export const barText = (f, n) => `▌ ${f.name || f.code}  ·  ${f.loc || ''}      ${n} robot${n === 1 ? '' : 's'}${f.po ? `   ·   PO ${f.po}` : ''}`;

// ── 匯入：從原廠檔解析機台、案場、Shipment List ──
export async function parseTemplate(ExcelJS, buf, aliases) {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const ws = findSheet(wb, /daily/i) || wb.worksheets[0];
  const A = analyze(ws, aliases && aliases.daily);
  if (A.err) return { ok: false, missing: Object.keys(FIELDS), err: A.err };
  const out = { ok: !A.L.missing.length, missing: A.L.missing, shipMissing: [], robots: {}, fabs: {}, ship: {}, info: {} };
  let order = 0;
  A.blocks.forEach((b, bi) => {
    const f = parseBar(cellText(ws.getRow(b.bar).getCell(A.L.map.fab)));
    if (b.code) out.fabs[b.code] = { code: b.code, ...f, order: bi };
    b.robots.forEach(r => {
      const row = ws.getRow(r), o = {};
      Object.entries(A.L.map).forEach(([k, c]) => { const t = cellText(row.getCell(c)).trim(); if (t !== '') o[k] = t; });
      NUM_FIELDS.forEach(k => { if (o[k] !== undefined) { const n = Number(o[k]); o[k] = isNaN(n) ? '' : n; } });
      ['status', 'next', 'issues'].forEach(k => { if (o[k] === '—') o[k] = ''; });
      o.order = order++;
      out.robots[ridOf(o.fab, o.mr)] = o;
    });
  });
  const sh = findSheet(wb, /ship/i);
  if (sh) {
    const S = locate(sh, SHIP_FIELDS, aliases && aliases.ship, ['mr', 'site']);
    out.shipMissing = S.missing;
    if (S.row) {
      let i = 0;
      for (let r = S.row + 1; r <= sh.rowCount; r++) {
        const row = sh.getRow(r), mr = cellText(row.getCell(S.map.mr)).trim();
        if (!mr) { if (i) break; continue; }
        const o = { order: i++ };
        Object.entries(S.map).forEach(([k, c]) => { const t = cellText(row.getCell(c)).trim(); if (t !== '' && t !== '—') o[k] = t; });
        out.ship['S' + String(o.order).padStart(3, '0')] = o;
      }
    }
  }
  // 報告日期與今日重點（從 Excel 匯入更新時比對用）
  out.summary = {}; out.reportDate = '';
  for (let rr = 1; rr < A.L.row; rr++) {
    const row = ws.getRow(rr), COLS = Math.max(ws.columnCount, ...Object.values(A.L.map));
    for (let c = 1; c <= COLS; c++) {
      const t = norm(cellText(row.getCell(c))); if (!t) continue;
      let k = c + 1; while (k <= COLS && row.getCell(k).isMerged && row.getCell(k).master.address === row.getCell(c).master.address) k++;
      const v = row.getCell(k);
      if (t === 'reportdate') { const x = v.value; const d = x instanceof Date ? x : (x && x.result instanceof Date ? x.result : null); out.reportDate = d ? d.toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.test(cellText(v)) ? cellText(v).slice(0, 10) : ''; }
      const val = () => cellText(v).trim();
      if (/^highlights/.test(t)) out.summary.hl = val();
      if (/^supportneeded/.test(t)) out.summary.sup = val();
      if (/^plantomorrow/.test(t)) out.summary.plan = val();
      if (/^general/.test(t)) out.summary.gen = val();
    }
  }
  out.info = { robots: Object.keys(out.robots).length, fabs: Object.keys(out.fabs).length, ship: Object.keys(out.ship).length };
  return out;
}

// ── 範本檢查（更換範本時用） ──
export async function checkTemplate(ExcelJS, buf, aliases) {
  const p = await parseTemplate(ExcelJS, buf, aliases);
  return { ok: p.ok && !p.shipMissing.length, missing: p.missing, shipMissing: p.shipMissing, err: p.err, info: p.info };
}

// ── 匯出 ──
// D = { date:'YYYY-MM-DD', reportedBy, fabs:{code:{name,loc,po,order}}, robots:[{...}]（已排序）, onsite:{code:'A, B'},
//       summary:{hl,sup,plan,gen}, ship:[{...}] }
export async function buildExport(ExcelJS, buf, D, aliases) {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const ws = findSheet(wb, /daily/i) || wb.worksheets[0];
  const A = analyze(ws, aliases && aliases.daily);
  if (A.err) throw new Error(A.err);
  if (!A.blocks.length) throw new Error('範本內找不到案場列（▌ 開頭）');
  const COLS = Math.max(ws.columnCount, ...Object.values(A.L.map));
  const lastRow = ws.rowCount;

  // 1. 擷取樣式：每個案場的 BAR 列、機台列（單／雙數列）、間隔列
  const rowStyle = r => { const row = ws.getRow(r); return { h: row.height, cells: Array.from({ length: COLS }, (_, i) => clone(row.getCell(i + 1).style)) }; };
  const protos = {};
  A.blocks.forEach(b => {
    const minH = Math.min(...b.robots.map(r => ws.getRow(r).height || 30));
    const rob = [rowStyle(b.robots[0]), rowStyle(b.robots[1] || b.robots[0])]; rob.forEach(x => { x.h = minH; });
    protos[b.code] = { bar: rowStyle(b.bar), rob, sp: b.spacer ? rowStyle(b.spacer) : { h: 6.75, cells: [] } };
  });
  const firstProto = protos[A.blocks[0].code];
  const barMergesRel = (ws.model.merges || []).map(parseRange).filter(m => m.t === A.blocks[0].bar && m.b === A.blocks[0].bar).map(m => ({ l: m.l, r: m.r }));
  const dvProto = {}; const dvm = ws.dataValidations.model;
  Object.entries(A.L.map).forEach(([, c]) => { const k = colL(c) + A.blocks[0].robots[0]; if (dvm[k]) dvProto[c] = clone(dvm[k]); });

  // 2. 擷取尾段（LEGEND 前一列空白起到最後一列）
  const tailFrom = A.legend ? A.legend - 1 : lastRow + 1;
  const tail = [];
  for (let r = tailFrom; r <= lastRow; r++) { const row = ws.getRow(r); tail.push({ h: row.height, cells: Array.from({ length: COLS }, (_, i) => { const c = row.getCell(i + 1); return { v: clone(c.value), s: clone(c.style) }; }) }); }
  const allMerges = (ws.model.merges || []).map(parseRange);
  const tailMerges = allMerges.filter(m => m.t >= tailFrom).map(m => ({ ...m, t: m.t - tailFrom, b: m.b - tailFrom }));

  // 3. 清除機台區段與尾段
  allMerges.filter(m => m.t >= A.start).forEach(m => { try { ws.unMergeCells(m.t, m.l, m.b, m.r); } catch (e) {} });
  Object.keys(dvm).forEach(k => { if (parseAddr(k).r >= A.start) delete dvm[k]; });
  for (let r = A.start; r <= lastRow; r++) { const row = ws.getRow(r); row.height = undefined; for (let c = 1; c <= COLS; c++) { const cell = row.getCell(c); cell.value = null; cell.style = {}; } }

  // 4. 重建機台區段
  const M = A.L.map, applyRow = (r, st) => { const row = ws.getRow(r); if (st.h) row.height = st.h; st.cells.forEach((s, i) => { if (s) row.getCell(i + 1).style = clone(s); }); return row; };
  const fabList = Object.entries(D.fabs || {}).map(([code, f]) => ({ code, ...f })).sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.code.localeCompare(b.code));
  let r = A.start, firstRobot = 0, lastRobot = 0, untrans = 0, nRob = 0;
  const lines = s => String(s || '').split('\n').reduce((a, l) => a + Math.max(1, Math.ceil(l.length / 30)), 0);
  fabList.forEach((f, fi) => {
    const rs = (D.robots || []).filter(x => x.fab === f.code); if (!rs.length) return;
    const P = protos[f.code] || firstProto;
    const bar = applyRow(r, P.bar);
    bar.getCell(M.fab).value = barText(f, rs.length);
    barMergesRel.forEach(m => ws.mergeCells(r, m.l, r, m.r));
    // ONSITE TODAY：BAR 列中 'ONSITE' 標籤後面的合併格
    const onL = barMergesRel.find(m => m.l > M.fab), onV = barMergesRel.find(m => onL && m.l > onL.l);
    if (onL) bar.getCell(onL.l).value = 'ONSITE TODAY  ›';
    if (onV) bar.getCell(onV.l).value = (D.onsite && D.onsite[f.code]) || '';
    r++;
    rs.forEach((x, i) => {
      const row = applyRow(r, P.rob[i % 2]);
      if (!firstRobot) firstRobot = r; lastRobot = r; nRob++;
      Object.entries(M).forEach(([k, c]) => {
        let v = x[k];
        if (TEXT_FIELDS.includes(k)) { const t = enText(x, k); if (t === null) { untrans++; v = x[k]; } else v = t; if (k === 'issues' && !v) v = '—'; }
        else if (NUM_FIELDS.includes(k)) v = (v === '' || v === undefined || v === null || isNaN(Number(v))) ? null : Number(v);
        row.getCell(c).value = v === undefined || v === '' ? null : v;
        if (dvProto[c]) dvm[colL(c) + r] = clone(dvProto[c]);
      });
      const h = Math.max(...TEXT_FIELDS.map(k => lines(row.getCell(M[k]).value)));
      if (h > 2) row.height = Math.max(P.rob[i % 2].h || 30, Math.min(180, h * 13 + 10));
      r++;
    });
    applyRow(r, P.sp); r++;
  });
  if (!firstRobot) throw new Error('沒有任何機台資料可匯出');

  // 5. 放回尾段
  const newTail = r;
  tail.forEach((t, i) => { const row = ws.getRow(newTail + i); if (t.h) row.height = t.h; t.cells.forEach((c, j) => { const cell = row.getCell(j + 1); cell.value = c.v; if (c.s) cell.style = c.s; }); });
  tailMerges.forEach(m => ws.mergeCells(m.t + newTail, m.l, m.b + newTail, m.r));
  const newLast = newTail + tail.length - 1;

  // 6. 條件式格式、摘要公式範圍
  (ws.conditionalFormattings || []).forEach(cf => {
    cf.ref = String(cf.ref).split(/\s+/).map(rg => { const p = parseRange(rg); return p.t >= A.start - 1 && p.t <= A.start ? `${colL(p.l)}${p.t}:${colL(p.r)}${lastRobot}` : rg; }).join(' ');
  });
  const reRange = new RegExp(`\\$([A-Z]+)\\$(${A.start}|${A.start + 1}):\\$([A-Z]+)\\$(\\d+)`, 'g');
  A.sumRows.forEach(sr => {
    ws.getRow(sr).eachCell({ includeEmpty: false }, c => {
      if (c.value && c.value.formula) c.value = { formula: c.value.formula.replace(reRange, (m0, a, s, b) => `$${a}$${s}:$${b}$${lastRobot}`) };
    });
  });

  // 7. 報告日期、回報人、今日重點
  for (let rr = 1; rr < A.L.row; rr++) {
    const row = ws.getRow(rr);
    for (let c = 1; c <= COLS; c++) {
      const t = norm(cellText(row.getCell(c)));
      const nextCell = () => { let k = c + 1; while (k <= COLS && row.getCell(k).isMerged && row.getCell(k).master.address === row.getCell(c).master.address) k++; return row.getCell(k); };
      if (t === 'reportdate') { const v = nextCell(); v.value = new Date(D.date + 'T00:00:00Z'); }
      if (t === 'reportedby' && D.reportedBy) nextCell().value = D.reportedBy;
      const S = D.summary || {};
      const put = val => { const v = nextCell(); if (val !== undefined) v.value = val || ''; };
      if (/^highlights/.test(t.replace(/^[^a-z]+/, ''))) put(S.hl);
      if (/^supportneeded/.test(t)) put(S.sup);
      if (/^plantomorrow/.test(t)) put(S.plan);
      if (/^general/.test(t)) put(S.gen);
    }
  }

  // 8. Shipment List
  const sh = findSheet(wb, /ship/i);
  if (sh && D.ship) {
    const S = locate(sh, SHIP_FIELDS, aliases && aliases.ship, ['mr', 'site']);
    if (S.row) {
      const SC = Math.max(sh.columnCount, ...Object.values(S.map));
      let last = S.row; for (let rr = S.row + 1; rr <= sh.rowCount; rr++) if (cellText(sh.getRow(rr).getCell(S.map.mr)).trim()) last = rr; else if (last > S.row) break;
      const pr = sh.getRow(S.row + 1), pst = { h: pr.height, cells: Array.from({ length: SC }, (_, i) => clone(pr.getCell(i + 1).style)) };
      const after = []; for (let rr = last + 1; rr <= sh.rowCount; rr++) { const row = sh.getRow(rr); after.push({ h: row.height, cells: Array.from({ length: SC }, (_, i) => { const c = row.getCell(i + 1); return { v: clone(c.value), s: clone(c.style) }; }) }); }
      const shM = (sh.model.merges || []).map(parseRange).filter(m => m.t > S.row);
      shM.forEach(m => { try { sh.unMergeCells(m.t, m.l, m.b, m.r); } catch (e) {} });
      const oldLast = sh.rowCount;
      for (let rr = S.row + 1; rr <= oldLast; rr++) { const row = sh.getRow(rr); row.height = undefined; for (let c = 1; c <= SC; c++) { const cell = row.getCell(c); cell.value = null; cell.style = {}; } }
      let rr = S.row + 1;
      D.ship.forEach(o => { const row = sh.getRow(rr++); if (pst.h) row.height = pst.h; pst.cells.forEach((s, i) => { if (s) row.getCell(i + 1).style = clone(s); });
        Object.entries(S.map).forEach(([k, c]) => { row.getCell(c).value = (o[k] === undefined || o[k] === '') ? '—' : o[k]; }); });
      after.forEach((t, i) => { const row = sh.getRow(rr + i); if (t.h) row.height = t.h; t.cells.forEach((c, j) => { const cell = row.getCell(j + 1); cell.value = c.v; if (c.s) cell.style = c.s; }); });
      shM.forEach(m => { const d = rr - (last + 1); if (m.t > last) sh.mergeCells(m.t + d, m.l, m.b + d, m.r); });
    }
  }

  // 9. 列印範圍、開檔重算
  if (ws.pageSetup) ws.pageSetup.printArea = `A1:${colL(Math.max(...Object.values(A.L.map)))}${newLast}`;
  wb.calcProperties = { ...(wb.calcProperties || {}), fullCalcOnLoad: true };
  const out = await wb.xlsx.writeBuffer();
  return { buf: out, untranslated: untrans, rows: nRob };
}

// ── 從 Excel 匯入更新：比對檔案與目前資料 ──
// 回傳 [{ kind:'robot'|'newRobot'|'ship'|'newShip'|'sum', id, label, f, cur, val }]
const blank = v => v === undefined || v === null || v === '' || v === '—' || v === '-';
const same = (a, b) => (blank(a) && blank(b)) || String(a ?? '').replace(/\r/g, '').trim() === String(b ?? '').replace(/\r/g, '').trim();
export function diffImport(p, cur) {
  const out = [], robots = cur.robots || {};
  Object.entries(p.robots || {}).forEach(([rid, x]) => {
    const r = robots[rid];
    if (!r) { out.push({ kind: 'newRobot', id: rid, label: `${x.fab} ${x.mr}`, f: '', cur: '', val: x }); return; }
    Object.keys(FIELDS).filter(k => k !== 'fab' && k !== 'mr').forEach(k => {
      const now = TEXT_FIELDS.includes(k) ? (enText(r, k) ?? r[k]) : r[k];
      let v = x[k]; if (NUM_FIELDS.includes(k)) v = blank(v) ? '' : Number(v);
      if (!same(now, v) && !(NUM_FIELDS.includes(k) && Number(now) === Number(v) && !blank(now) && !blank(v))) out.push({ kind: 'robot', id: rid, label: `${r.fab} ${r.mr}`, f: k, cur: now ?? '', val: v ?? '', newer: r.upd && p.reportDate && r.upd.date > p.reportDate ? r.upd : null });
    });
  });
  const ship = cur.ship || {}, byMr = {}; Object.entries(ship).forEach(([k, s]) => { byMr[mrKey(s.mr)] = k; });
  Object.values(p.ship || {}).forEach(x => {
    const k = byMr[mrKey(x.mr)];
    if (!k) { out.push({ kind: 'newShip', id: mrKey(x.mr), label: x.mr, f: '', cur: '', val: x }); return; }
    Object.keys(SHIP_FIELDS).filter(f => f !== 'mr').forEach(f => { if (!same(ship[k][f], x[f])) out.push({ kind: 'ship', id: k, label: ship[k].mr, f, cur: ship[k][f] ?? '', val: x[f] ?? '' }); });
  });
  const S = cur.summary || {};
  ['hl', 'sup', 'plan', 'gen'].forEach(f => { if (p.summary && p.summary[f] !== undefined && !same(S[f], p.summary[f])) out.push({ kind: 'sum', id: f, label: 'Summary', f, cur: S[f] ?? '', val: p.summary[f] }); });
  return out;
}

// ── 日報 → 機台：判斷這筆日報的 EBO 更新是否比目前資料新 ──
export const isNewer = (upd, date, at) => !upd || !upd.date || date > upd.date || (date === upd.date && String(at || '') >= String(upd.at || ''));
export const fileName = date => `${String(date).replace(/-/g, '')}_EBO_AGV_Daily_Update.xlsx`;

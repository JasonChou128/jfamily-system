// J Family v2.9 — 個人績效評估（考績）：評核項目、分數換算、系統參考數據（網頁與 24 小時 PC 共用邏輯）
// 構面與權重依「2026 年終個人績效評估架構說明」；改架構只需改本檔 TEMPLATES
export const SCALE = [
  { v: 5, label: '5 卓越', pts: 100, desc: '明顯超過期待，有可具體舉出的重大貢獻' },
  { v: 4, label: '4 優良', pts: 88, desc: '穩定超過期待' },
  { v: 3, label: '3 達標', pts: 80, desc: '達到該組期待' },
  { v: 2, label: '2 待改善', pts: 65, desc: '部分未達期待，需訂改善目標' },
  { v: 1, label: '1 未達標', pts: 50, desc: '多項未達期待或有重大缺失' },
];
export const PTS = { 5: 100, 4: 88, 3: 80, 2: 65, 1: 50 };
export const GROUPS = { senior: '資深組', junior: '新進組', manager: '部門主管' };
export const gradeOf = t => t === null || t === undefined ? '' : t >= 90 ? 'A 卓越' : t >= 75 ? 'B 達標' : t >= 60 ? 'C 待改善' : 'D 未達標';

const ENG = (last) => [
  { code: '1', name: '工作成果', w: 0.40, items: [
    { id: '1.1', name: '負責案場的運作狀況與問題收斂', ref: ['siteN', 'field'] },
    { id: '1.2', name: '待追蹤事項的處理與結案', ref: ['tNew', 'tCl', 'tOpen', 'tOver'] },
    { id: '1.3', name: '重大異常處理與客戶反饋', ref: [] }] },
  { code: '2', name: '專業技術', w: 0.25, items: [
    { id: '2.1', name: '設備技術能力（MR teaching、safety、E84、BESS／BMS 等）', ref: [] },
    { id: '2.2', name: '獨立作業程度', ref: [] }] },
  { code: '3', name: '工作品質與紀律', w: 0.20, items: [
    { id: '3.1', name: '日報完整與即時', ref: ['rate', 'unfN', 'w1'] },
    { id: '3.2', name: '日報與文件內容品質（本人撰寫、具體清楚）', ref: ['simHiN', 'simHiLater'] },
    { id: '3.3', name: '費用申報正確（油資、雜項支出）', ref: [] }] },
  { code: '4', name: '團隊合作與成長', w: 0.15, items: [
    { id: '4.1', name: '支援其他案場與配合度', ref: ['custN', 'nonwork'] },
    last] },
];
export const TEMPLATES = {
  senior: ENG({ id: '4.2', name: '帶領新人', ref: ['coNew'] }),
  junior: ENG({ id: '4.2', name: '學習進度與成長', ref: [] }),
  manager: [
    { code: '1', name: '專案交付', w: 0.30, items: [
      { id: '1.1', name: 'TSMC MR 專案（F14、F20、F22）進度與異常收斂', ref: ['field'] },
      { id: '1.2', name: 'BESS 維運（年保、SOC 校正、日本案場）', ref: [] }] },
    { code: '2', name: '團隊管理與人力配置', w: 0.30, items: [
      { id: '2.1', name: '人力調度與工作負荷管理', ref: ['ot', 'long12'] },
      { id: '2.2', name: '新人培訓與工程師成長', ref: ['coNew'] }] },
    { code: '3', name: '客戶與原廠關係', w: 0.25, items: [
      { id: '3.1', name: '客戶溝通與滿意度', ref: [] },
      { id: '3.2', name: '原廠（Fabmatics、海辰）問題推進', ref: ['tNew', 'tCl', 'tOpen'] }] },
    { code: '4', name: '制度建立', w: 0.15, items: [
      { id: '4.1', name: 'J Family 系統與報表制度', ref: [] },
      { id: '4.2', name: '8D 與文件流程', ref: [] }] },
  ],
};
export const itemIds = g => TEMPLATES[g].flatMap(d => d.items.map(i => i.id));
export const keyOf = id => 'i' + id.replace('.', '_');      // 資料庫鍵不能含「.」

// 分數 → 構面平均 → 加權總分（四個構面都評完才算）
export function score(group, sc) {
  const dims = TEMPLATES[group].map(d => {
    const v = d.items.map(i => PTS[sc && sc[keyOf(i.id)]]).filter(x => x !== undefined);
    return { ...d, avg: v.length === d.items.length ? v.reduce((a, b) => a + b, 0) / v.length : null };
  });
  const total = dims.every(d => d.avg !== null) ? Math.round(dims.reduce((a, d) => a + d.w * d.avg, 0) * 10) / 10 : null;
  return { dims, total, grade: gradeOf(total) };
}

// 評估期間：H2（12/1 開放）＝ 6/1～11/30；H1（6/1 開放）＝ 前一年 12/1～5/31
export function periodRange(p) {
  const y = +p.slice(0, 4), h = p.slice(4);
  if (h === 'H1') return { from: `${y - 1}-12-01`, to: `${y}-05-31` };
  return { from: `${y}-06-01`, to: `${y}-11-30` };
}
export const periodLabel = p => p ? `${p.slice(0, 4)} ${p.slice(4) === 'H1' ? '上半年' : p.slice(4) === 'H2' ? '下半年' : '測試期'}` : '';

export const METRIC_LABEL = {
  expect: '應填日報日數', filled: '已填日報日數', unfN: '未填日報日數', rate: '填報率', leave: '請假日數',
  repdays: '出勤天數', field: '外勤天數', office: '內勤天數', nonwork: '非工作日出勤天數', cases: '外勤案件數',
  custN: '服務客戶數', siteN: '服務案場數', hours: '估算工時（小時）', ot: '估算加班（小時）', long12: '單日超過 12 小時天數',
  w1: '日報隔日內完成比例', tNew: '待追蹤：新增', tCl: '待追蹤：結案', tOpen: '待追蹤：未結（期末）', tOver: '待追蹤：逾期（期末）',
  simHiN: '與同事同日同案場內容相同（≥90%）', simHiLater: '　其中本人較晚填寫', coNew: '與新人同日同案場天數',
};
export const METRIC_ORDER = ['expect', 'filled', 'unfN', 'rate', 'leave', 'repdays', 'field', 'office', 'nonwork', 'cases', 'custN', 'siteN', 'hours', 'ot', 'long12', 'w1', 'tNew', 'tCl', 'tOpen', 'tOver', 'simHiN', 'simHiLater', 'coNew'];
export const fmtMetric = (k, v) => v === null || v === undefined ? '—' : (k === 'rate' || k === 'w1') ? Math.round(v * 1000) / 10 + '%' : (k === 'hours' || k === 'ot') ? (Math.round(v * 10) / 10).toFixed(1) : String(v);

// ── 系統參考數據（與 2026 年終考績表 v1 相同算法）──
const pad = n => String(n).padStart(2, '0');
const dstr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return dstr(d); };
const localDate = iso => { if (!iso) return ''; const d = new Date(iso); return dstr(new Date(d.getTime() + (8 * 60 + d.getTimezoneOffset()) * 60000)); };
const txt = r => (r.items || []).join(' / ');
// 字串相似度（與 Python difflib 的 ratio 相近：2×共同字元 ÷ 總長；以最長共同子字串遞迴計算）
function ratio(a, b) {
  if (!a.length && !b.length) return 1;
  const m = (s, t) => {
    if (!s.length || !t.length) return 0;
    let best = 0, bi = 0, bj = 0; const prev = new Array(t.length + 1).fill(0);
    for (let i = 1; i <= s.length; i++) { let last = 0; for (let j = 1; j <= t.length; j++) { const tmp = prev[j]; prev[j] = s[i - 1] === t[j - 1] ? last + 1 : 0; if (prev[j] > best) { best = prev[j]; bi = i; bj = j; } last = tmp; } }
    if (!best) return 0;
    return best + m(s.slice(0, bi - best), t.slice(0, bj - best)) + m(s.slice(bi), t.slice(bj));
  };
  return 2 * m(a, b) / (a.length + b.length);
}

// D: { uid, from, to, users, reports（扁平：id→日報）, holidays, workdays, closures, leaves, tracking, master, remindFrom, newUids:Set }
export function metrics(D) {
  const { uid, users, holidays = {}, workdays = {}, closures = {}, leaves = {}, tracking = {}, master = {} } = D;
  const u = users[uid] || {};
  let st = D.from; if (D.remindFrom && D.remindFrom > st) st = D.remindFrom; if (u.createdAt && u.createdAt > st) st = u.createdAt;
  const end = D.to;
  const isHol = s => !!(holidays[s.slice(0, 4)] && holidays[s.slice(0, 4)][s]);
  const isWork = s => { if (workdays[s.slice(0, 4)] && workdays[s.slice(0, 4)][s]) return true; const g = new Date(s + 'T00:00:00').getDay(); if (g === 0 || g === 6 || isHol(s)) return false; const c = closures[s]; return !(c && (c.scope === 'all' || c.scope === (u.office || 'tf') || c.scope === 'uid:' + uid)); };
  const onLeave = s => Object.values(leaves).some(l => l && l.uid === uid && l.from <= s && s <= l.to);
  const hrs = r => { if (!r.start || !r.end) return 0; const a = +r.start.slice(0, 2) * 60 + +r.start.slice(3), b = +r.end.slice(0, 2) * 60 + +r.end.slice(3) + (r.overnight ? 1440 : 0); return Math.max(0, (b - a) / 60); };
  const nm = (c, i) => (master[c] && master[c][i] && master[c][i].name) || '?';
  const R = Object.values(D.reports || {}).filter(r => r && r.date >= D.from && r.date <= end);
  const mine = R.filter(r => r.uid === uid);
  const byDay = {}; mine.forEach(r => { (byDay[r.date] = byDay[r.date] || []).push(r); });
  const expect = [], leaveD = [];
  for (let s = st; s <= end; s = addDays(s, 1)) { if (!isWork(s)) continue; if (onLeave(s)) leaveD.push(s); else expect.push(s); }
  const unf = expect.filter(s => !byDay[s]);
  const days = Object.keys(byDay);
  let hours = 0, ot = 0, long12 = 0;
  days.forEach(s => { const h = byDay[s].reduce((a, r) => a + hrs(r), 0), w = h - (h > 6 ? 1 : 0); hours += w; ot += isWork(s) ? Math.max(0, w - 8) : w; if (h > 12) long12++; });
  const fieldR = mine.filter(r => r.kind !== 'office');
  const sites = {}; const custs = new Set();
  fieldR.forEach(r => { if (r.site) { const k = `${nm('customers', r.cust)}／${nm('sites', r.site)}`; sites[k] = (sites[k] || 0) + 1; custs.add(r.cust); } });
  const dl = mine.filter(r => r.date >= '2026-10-05' && r.createdAt).map(r => Math.round((new Date(localDate(r.createdAt) + 'T00:00:00') - new Date(r.date + 'T00:00:00')) / 86400000));
  // 同日同案場內容相同（≥90%）
  const others = R.filter(r => r.uid !== uid && r.kind !== 'office' && txt(r));
  const sim = {};
  fieldR.filter(r => txt(r)).forEach(r => {
    others.filter(o => o.date === r.date && o.site === r.site).forEach(o => {
      const s = ratio(txt(r), txt(o));
      if (s >= 0.9 && (!sim[r.date] || s > sim[r.date].s)) sim[r.date] = { s, later: (r.createdAt || '') > (o.createdAt || '') };
    });
  });
  const co = new Set();
  if (D.newUids && !D.newUids.has(uid)) fieldR.forEach(r => { if (R.some(o => D.newUids.has(o.uid) && o.date === r.date && o.site === r.site && o.kind !== 'office')) co.add(r.date); });
  const T = Object.values(tracking).filter(t => t && t.uid === uid);
  const clIn = t => t.closedAt && localDate(t.closedAt) <= end;
  const tOpenL = T.filter(t => t.date <= end && !clIn(t));
  const top = Object.entries(sites).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k}（${n}）`).join('、');
  return {
    from: st, to: end, expect: expect.length, filled: expect.length - unf.length, unfN: unf.length, unf, rate: expect.length ? (expect.length - unf.length) / expect.length : null,
    leave: leaveD.length, repdays: days.length, field: days.filter(s => byDay[s].some(r => r.kind !== 'office')).length,
    office: days.filter(s => byDay[s].every(r => r.kind === 'office')).length, nonwork: days.filter(s => !isWork(s)).length,
    cases: fieldR.length, custN: custs.size, siteN: Object.keys(sites).length, top,
    hours: Math.round(hours * 10) / 10, ot: Math.round(ot * 10) / 10, long12,
    w1: dl.length ? dl.filter(x => x <= 1).length / dl.length : null,
    tNew: T.filter(t => t.date >= D.from && t.date <= end).length, tCl: T.filter(t => t.closedAt && localDate(t.closedAt) >= D.from && localDate(t.closedAt) <= end).length,
    tOpen: tOpenL.length, tOver: tOpenL.filter(t => t.due && t.due < end).length,
    simHiN: Object.keys(sim).length, simHiLater: Object.values(sim).filter(x => x.later).length, coNew: D.newUids && D.newUids.has(uid) ? null : co.size,
  };
}

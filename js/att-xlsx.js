// J Family v2.12 — 差勤 Excel（請假卡、加班單、年度結算）與共用計算環境
// 網頁（js/att.js）與 24 小時 PC（att-xlsx.mjs，內容相同）共用；不依賴瀏覽器或 Firebase
import * as A from './att-core.js?v=2.13.0';
const fmtD = s => s ? s.slice(0, 10).replace(/-/g, '/') : '';
const fmtDT = s => s ? `${s.slice(5, 10).replace('-', '/')} ${s.slice(11, 16)}` : '';
const WK = '日一二三四五六';

// 計算環境：把資料包成共用的查詢函式
// data：{ users, staff, leaves:[{id, uid, ...}], picks:{uid:{date:{pick,tsmc}}}, cal:{holidays,workdays,closures}, bossUid, today:()=>YYYY-MM-DD, reportsFor:async(from,to)=>[] }
export function makeCtx(data) {
  const X = { ...data };
  // v2.13.0：台積電假日進場由日報客戶自動判斷（data.customers＝master/customers）
  X.isTsmc = r => !!(r && r.cust && X.customers && X.customers[r.cust] && A.isTsmcName(X.customers[r.cust].name));
  const U = () => X.users || {};
  X.tierNum = uid => { const u = U()[uid] || {}, t = Number(u.tier); return t >= 1 && t <= 4 ? t : (u.role === 'admin' ? 4 : 1); };
  X.office = uid => (U()[uid] && U()[uid].office) === 'tn' ? 'tn' : 'tf';
  X.officeName = uid => X.office(uid) === 'tn' ? '南部' : '北部';
  X.cn = uid => (U()[uid] && (U()[uid].cname || U()[uid].name || U()[uid].email)) || '（未知）';
  X.signOf = uid => ({ '申請人': X.cn(uid), '主管': X.tierNum(uid) === 1 ? X.cn(X.bossUid) : '' });
  X.hireOf = uid => ((X.staff || {})[uid] && X.staff[uid].hire) || '';
  const cal = X.cal || {}, H = cal.holidays || {}, W = cal.workdays || {}, CL = cal.closures || {};
  X.isWorkday = s0 => { if (W[s0.slice(0, 4)] && W[s0.slice(0, 4)][s0]) return true; const g = new Date(s0 + 'T00:00:00').getDay(); return g !== 0 && g !== 6 && !(H[s0.slice(0, 4)] && H[s0.slice(0, 4)][s0]); };
  X.isWorkdayFor = (uid, s0) => { if (!X.isWorkday(s0)) return false; const c = CL[s0]; return !(c && (c.scope === 'all' || c.scope === X.office(uid) || c.scope === 'uid:' + uid)); };
  X.leaves = () => (X.leavesList || []).map(l => ({ ...l, st: A.leaveStatus(l, Date.now()) }));
  X.inYear = (l, Y) => { const P = A.attYear(Y), d = l.start.slice(0, 10); return d >= P.from && d <= P.to; };
  X.usage = (uid, Y) => { const u = {}; X.leaves().filter(l => l.uid === uid && A.COUNTED(l.st) && X.inYear(l, Y)).forEach(l => { u[l.type] = (u[l.type] || 0) + l.hours; }); Object.keys(u).forEach(k => u[k] = Math.round(u[k] * 10) / 10); return u; };
  X.balances = (uid, Y) => { const u = X.usage(uid, Y), ent = A.entitleYear(X.hireOf(uid), Y); return { ent, used: u, annual: Math.round((ent.hours - (u['特休'] || 0)) * 10) / 10 }; };
  X.cardData = (uid, Y) => {
    const b = X.balances(uid, Y), ls = X.leaves().filter(l => l.uid === uid && X.inYear(l, Y)).sort((a, c) => a.start.localeCompare(c.start));
    const rows = A.TYPES.map(t => { const used = b.used[t] || 0; let q = A.QUOTA[t] ?? null; if (t === '特休') q = X.hireOf(uid) ? b.ent.hours : null; let left = q == null ? null : Math.round((q - used - (t === '事假' ? (b.used['家庭照顧假'] || 0) : 0)) * 10) / 10; if (t === '補休') { q = null; left = null; } return { t, q, used, left, note: A.QUOTA_NOTE[t] }; });
    return { b, ls, rows };
  };
  X.compUsed = (uid, from, to) => X.leaves().filter(l => l.uid === uid && l.type === '補休' && A.COUNTED(l.st) && l.start.slice(0, 10) >= from && l.start.slice(0, 10) <= to).reduce((a, l) => a + l.hours, 0);
  X.otView = async (uid, P) => {
    const reps = await X.reportsFor(P.from < A.OT_START ? A.OT_START : P.from, P.to), picks = ((X.picks || {})[uid]) || {};
    const rows = A.otRows(reps, uid, P.from < A.OT_START ? A.OT_START : P.from, P.to, X.isWorkdayFor, picks, X.customers ? X.isTsmc : null);
    const T = A.otTotals(rows, X.compUsed(uid, P.from, P.to)), mt = A.monthTotals(rows);
    return { uid, P, rows, T, mt };
  };
  X.compAvail = async (uid, date) => { const c = A.cycleOf(date), v = await X.otView(uid, c); return Math.round((v.T.comp.earned - v.T.comp.used) * 10) / 10; };
  X.compConvOfCycle = async (uid, key) => (await X.otView(uid, A.cycleByKey(key))).T.comp.convH;
  return X;
}

// 年度特休結算表（12/24 年度終結，寄給管理部）
export function buildSettleSheet(wb, X, uids, Y) {
  const P = A.attYear(Y), ws = wb.addWorksheet('特休結算', { views: [{ showGridLines: false }] });
  ws.columns = [14, 10, 12, 12, 12, 12, 30].map(w => ({ width: w }));
  hdr(ws, 1, 1, 7, `竑瑞科技　售後服務部　${Y} 差勤年度特休結算（${P.label}）`, NAVY, 13); ws.getRow(1).height = 28;
  row(ws, 3, ['姓名', '辦公室', '到職日', '核給(小時)', '已休(小時)', '未休(小時)', '說明'], { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: MID });
  let r = 4;
  uids.forEach(uid => { const b = X.balances(uid, Y), h = X.hireOf(uid), left = h ? Math.max(0, b.annual) : '';
    row(ws, r, [X.cn(uid), X.officeName(uid), h.replace(/-/g, '/'), h ? b.ent.hours : '—', b.used['特休'] || 0, left, h ? '未休時數 × 月薪 ÷ 30 ÷ 8' : '未設定到職日'], left > 0 ? { fill: YEL } : {}); r++; });
  r++; ws.mergeCells(r, 1, r, 7); const n = ws.getCell(r, 1);
  n.value = '依勞動基準法第 38 條第 4 項及施行細則第 24 條之 1：年度終結未休之特休，按未休日數乘以一日工資（月薪 ÷ 30）計發，於契約約定之工資給付日（次月 5 日）或年度終結後 30 日內發給，並以書面通知勞工。補休未休時數已依原加班費率併入本期加班單。';
  n.font = { name: FONT, size: 9, color: { argb: 'FF595959' } }; n.alignment = { wrapText: true, vertical: 'top' }; ws.getRow(r).height = 42;
  ws.pageSetup = { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true };
  return ws;
}

const FONT = 'Microsoft YaHei Light', NAVY = 'FF1F3864', MID = 'FF2E75B6', YEL = 'FFFFF2CC';
const thin = { style: 'thin', color: { argb: 'FFA6A6A6' } }, BD = { top: thin, left: thin, bottom: thin, right: thin };
function hdr(ws, r, c1, c2, text, color = NAVY, size = 11) { ws.mergeCells(r, c1, r, c2); const c = ws.getCell(r, c1); c.value = text; c.font = { name: FONT, bold: true, color: { argb: 'FFFFFFFF' }, size }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; }
function row(ws, r, vals, opt = {}) { vals.forEach((v, i) => { const c = ws.getCell(r, i + 1); c.value = v; c.font = { name: FONT, size: 10, ...(opt.font || {}) }; c.border = BD; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; if (opt.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: opt.fill } }; }); }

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
export async function buildCardSheet(wb, X, uid, Y, L) {
  const nm = X.cn(uid), ws = wb.addWorksheet(nm.slice(0, 30), { views: [{ showGridLines: false }] });
  const { b, ls } = X.cardData(uid, Y), hire = X.hireOf(uid), roc = Y - 1911, sg = X.signOf(uid), PY = A.attYear(Y);
  const rocD = d => `${+d.slice(0, 4) - 1911}年${d.slice(5, 7)}月${d.slice(8, 10)}日`;
  const recs = ls.filter(l => A.COUNTED(l.st));
  // 欄：1-9 假別勾選、10 自/至、11 月、12 日、13 時、14 時數、15 事由、16 請假人、17 代理人、18-26 時數計、27 部門主管、28 管理部、29 總經理
  const W = [4, 4, 4, 4, 4, 4, 4, 4, 5, 4, 4, 4, 6.5, 6.5, 20, 9, 9, 5.5, 5.5, 5.5, 5.5, 5, 5, 5, 5, 5.5, 11.36, 9.79, 11.07];
  ws.columns = W.map(w => ({ width: w }));
  const F = (sz = 10, bold = false, color) => ({ name: FONT, size: sz, bold, ...(color ? { color: { argb: color } } : {}) });
  const cell = (r, c, v, o = {}) => { const x = ws.getCell(r, c); x.value = v; x.font = F(o.sz || 10, o.bold, o.color); x.alignment = { horizontal: o.h || 'center', vertical: 'middle', wrapText: true }; if (o.border !== false) x.border = BD; if (o.fill) fillC(x, o.fill); return x; };
  const box = (r1, c1, r2, c2, v, o = {}) => { ws.mergeCells(r1, c1, r2, c2); const x = cell(r1, c1, v, o); if (o.border !== false) for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) ws.getCell(r, c).border = BD; return x; };
  // 標題
  box(1, 1, 1, 29, '竑瑞科技股份有限公司\nGBG Technology Co., Ltd.', { sz: 14, bold: true, border: false }); ws.getRow(1).height = 40;
  // 左上：每月統計
  box(3, 1, 3, 2, '', {}); for (let m = 1; m <= 12; m++) cell(3, 2 + m, `${m}月`, { sz: 9, fill: 'FFD9E1F2' });
  box(4, 1, 4, 2, '特休期末\n剩餘(H)', { sz: 8 }); box(5, 1, 5, 2, '補休未休\n轉加班費(H)', { sz: 8 });
  const now = X.today(); const usedTo = d => recs.filter(l => l.type === '特休' && l.start.slice(0, 10) <= d).reduce((a, l) => a + l.hours, 0);
  for (let m = 1; m <= 12; m++) {
    const ck = `${Y}-${A.pad(m)}`, c = A.cycleByKey(ck), end = c.to, past = c.from <= now;   // 每期 25 日至 24 日，以結束月份命名
    cell(4, 2 + m, past && hire && c.to >= A.LEAVE_START ? Math.round((b.ent.hours - usedTo(end)) * 10) / 10 : '', { sz: 9 });
    cell(5, 2 + m, c.to < now && c.to >= A.OT_START ? await X.compConvOfCycle(uid, ck) || 0 : '', { sz: 9 });
  }
  ws.getRow(2).height = 8; ws.getRow(3).height = 18; ws.getRow(4).height = 37.15; ws.getRow(5).height = 36.4;
  // 中：標題
  box(3, 15, 4, 16, '員工請假卡', { sz: 16, bold: true, border: false }); box(5, 15, 5, 16, `${roc} 年度`, { sz: 12, border: false });
  // 右上：到職日、核給特休、剩餘
  box(3, 18, 3, 21, '到職日期', { fill: 'FFD9E1F2' }); box(3, 22, 3, 29, hire ? `${+hire.slice(0, 4) - 1911} 年 ${hire.slice(5, 7)} 月 ${hire.slice(8, 10)} 日（${hire.replace(/-/g, '/')}）` : '（未設定）', {});
  box(4, 18, 4, 21, '核給特休假', { fill: 'FFD9E1F2' }); box(4, 22, 4, 29, hire ? `${rocD(PY.from)}～${rocD(PY.to)}　${b.ent.hours} 小時（約 ${Math.round(b.ent.days * 10) / 10} 天）` : '—', { fill: YEL });
  box(5, 18, 5, 21, '特休剩餘', { fill: 'FFD9E1F2' }); box(5, 22, 5, 29, hire ? `${Math.round((b.ent.hours - (b.used['特休'] || 0)) * 10) / 10} 小時` : '—', {});
  box(6, 18, 6, 29, `姓名：${nm}（${X.officeName(uid)}）`, { sz: 14, bold: true, border: false, h: 'left' }); ws.getRow(6).height = 26;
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
    box(r, 16, r + 1, 16, l ? sg['申請人'] : '', { sz: 9 }); box(r, 17, r + 1, 17, l && l.agent ? X.cn(l.agent) : '', { sz: 9 });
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
  const u = b.used, cb = A.attYearOf(X.today()) === Y ? await X.compAvail(uid, X.today()) : null;
  const quota = { '事': 112, '病': 240, '特': hire ? b.ent.hours : null, '補': null, '婚': 112 };
  const left = { '事': 112 - (u['事假'] || 0) - (u['家庭照顧假'] || 0), '病': 240 - (u['病假（未住院）'] || 0), '特': hire ? Math.round((b.ent.hours - (u['特休'] || 0)) * 10) / 10 : null, '補': cb, '婚': 112 - (u['婚假'] || 0) };
  box(r, 1, r, 17, '年度額度（小時）', { sz: 9, bold: true, fill: 'FFD9E1F2' });
  CARD_TYPES.forEach((t, i) => cell(r, 18 + i, quota[t] ?? '—', { sz: 9 })); box(r, 27, r + 1, 29, '病假：未住院 240 小時\n事假：含家庭照顧假\n補休：本期（25 日至隔月 24 日）餘額', { sz: 8, h: 'left' });
  ws.getRow(r).height = 26; r++;
  box(r, 1, r, 17, '剩餘（小時；8 小時＝1 天）', { sz: 9, bold: true, fill: 'FFE2EFDA' });
  CARD_TYPES.forEach((t, i) => { const v = left[t]; const x = cell(r, 18 + i, v ?? '—', { sz: 9, bold: v != null, fill: v != null && v < 0 ? 'FFC00000' : 'FFE2EFDA' }); if (v != null && v < 0) x.font = F(9, true, 'FFFFFFFF'); });
  ws.getRow(r).height = 26; r += 2;
  // 流程與注意事項（依 2026-12 決議更正）
  cell(r++, 1, '流程與注意事項：', { bold: true, border: false, h: 'left' }); ws.mergeCells(r - 1, 1, r - 1, 29);
  ['1. 請假流程：於 J Family 系統填寫假單。事前請假經部門主管核准後通知管理部；當天臨時請假與補假單送出即通知。部門主管 48 小時內未處理，系統自動通知。',
   '2. 請假以小時為單位，依南北上班時間（北部 09:00–18:00、南部 08:30–17:30）扣除午休 12:00–13:00 計算。',
   '3. 請假 3 個工作天（含）以上者，通知副本總經理，並由總經理簽核。',
   '4. 差勤年度為前一年 12/25 至當年 12/24（2027 年為 1/1 至 12/24），與加班週期一致。特休依勞動基準法第 38 條按到職日比例給假；年度未休時數依同法施行細則第 24 條之 1 折發工資，於 1/5 發給。',
   '5. 補休須於當期（每月 25 日至隔月 24 日）內休畢，不得跨期；當期未休時數依原加班費率轉為加班費（勞動基準法第 32 條之 1）。台積電假日進場亦可選擇補休。',
   '6. 其他法定假別依勞工請假規則、性別平等工作法等現行規定辦理，法規修正時依生效日更新。「其他」欄註記：家照＝家庭照顧假、生理＝生理假、產檢＝產檢假、陪產＝陪產檢及陪產假、公傷＝公傷病假。']
    .forEach(t => { ws.mergeCells(r, 1, r, 29); const x = cell(r, 1, t, { sz: 9, border: false, h: 'left' }); x.alignment = { horizontal: 'left', vertical: 'middle', wrapText: false }; r++; });   // 每點一行，列高用 Excel 預設
  ws.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: slots <= 12 ? 1 : 0, horizontalCentered: true,
    margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.5, header: 0.2, footer: 0.25 }, printArea: `A1:AC${r - 1}`, printTitlesRow: '8:9' };
  ws.headerFooter = { oddFooter: '&C第 &P 頁，共 &N 頁' };
}
export function buildOtSheet(wb, X, view, sheetName) {
  const { uid, P, rows, T } = view, nm = X.cn(uid), ws = wb.addWorksheet((sheetName || '加班單').slice(0, 30), { views: [{ showGridLines: false }] });
  const W = [12, 6, 26, 9, 10, 11, 9, 10, 13, 16]; ws.columns = W.map(w => ({ width: w }));
  hdr(ws, 1, 1, 10, '竑瑞科技　售後服務部　加班單', NAVY, 14); ws.getRow(1).height = 30;
  const info = [[1, 1, '姓名'], [2, 3, nm], [4, 4, '辦公室'], [5, 5, X.officeName(uid)], [6, 6, '期間'], [7, 8, P.label], [9, 9, '時薪（人資填）'], [10, 10, '']];
  info.forEach(([a, z, v], j) => { if (a !== z) ws.mergeCells(3, a, 3, z); const c = ws.getCell(3, a); if (j % 2 === 0) { c.value = v; labelC(c); } else valC(c, v); for (let k = a; k <= z; k++) ws.getCell(3, k).border = BD; });
  fillC(ws.getCell(3, 10), YEL); ws.getRow(3).height = 22;
  row(ws, 5, ['日期', '星期', '日報時段', '加班\n(小時)', 'A 平日\n前2小時', 'B 平日\n第3小時起', 'C 假日', 'D 台積進場\n(小時)', '加班費／補休', '備註'], { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: NAVY }); ws.getRow(5).height = 32;
  let r = 6;
  rows.forEach(x => { const pay = x.pick !== 'comp'; const v = [fmtD(x.date), WK[x.dow], x.times, x.ot, pay ? x.A || '' : '', pay ? x.B || '' : '', pay && !x.tsmc ? x.C || '' : '', pay && x.tsmc ? x.C : '', x.pick === 'comp' ? '補休' : x.tsmc ? '加班費（2000／C×2 取高）' : '加班費', x.sunday ? '週日例假出勤' : ''];
    row(ws, r, v, x.dow === 6 ? { fill: 'FFDDEBF7' } : x.dow === 0 ? { fill: 'FFFCE4E4' } : {}); ws.getRow(r).height = fitH(v, W); r++; });
  if (T.comp.convH) { row(ws, r, ['', '', '未休補休轉加班費', T.comp.convH, T.comp.conv.A || '', T.comp.conv.B || '', T.comp.conv.C || '', '', '期間結束轉入', ''], { fill: YEL }); ws.getRow(r++).height = 20; }
  if (!rows.length) { row(ws, r, ['', '', '本期無加班', '', '', '', '', '', '', '']); ws.getRow(r++).height = 20; }
  const t = r; row(ws, t, ['合計', '', '', T.total, T.A, T.B, T.C, T.D ? `${T.D} 次` : 0, '', ''], { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: MID }); ws.mergeCells(t, 1, t, 3); ws.getRow(t).height = 22;
  r = t + 2;
  const sum = [['本期加班總時數', `${T.total} 小時${T.total > A.OT_CAP ? '（超過 46 小時上限）' : ''}`], ['加權時數＝A×1.33＋B×1.66＋C×2', T.weighted], ['台積電假日進場（每次 2000 元與時數×2×時薪取高）', T.D ? `${T.D} 次（${T.tsmcH.join('、')} 小時），至少 ${T.tsmcAmt.toLocaleString()} 元` : '0 次'], ['★ 加班費合計＝加權時數 × 時薪＋台積電假日進場', null], ['補休（取得／已休）', `${T.comp.earned}／${T.comp.used} 小時`]];
  const sStart = r;
  sum.forEach(([k, v], i) => { ws.mergeCells(r, 1, r, 4); ws.mergeCells(r, 5, r, 6); const a = ws.getCell(r, 1), c = ws.getCell(r, 5);
    a.value = k; a.font = { name: FONT, size: 10, bold: i === 3 }; a.alignment = { vertical: 'middle' }; for (let k2 = 1; k2 <= 6; k2++) ws.getCell(r, k2).border = BD;
    c.font = { name: FONT, size: 10, bold: i === 3 }; c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.value = i === 3 ? { formula: `IF(J3="","（待人資填入時薪）",ROUND(${T.weighted}*J3${(T.tsmcH || []).map(h => `+MAX(2000,ROUND(${h}*2*J3,0))`).join('')},0))` } : v; if (i === 3) { c.numFmt = '#,##0'; fillC(c, 'FFE2EFDA'); }
    ws.getRow(r).height = 20; r++; });
  // 簽名欄
  [['申請人', 7, 8], ['主管', 9, 9], ['管理部', 10, 10]].forEach(([k, a, z]) => { if (a !== z) { ws.mergeCells(sStart, a, sStart, z); ws.mergeCells(sStart + 1, a, sStart + 4, z); } else ws.mergeCells(sStart + 1, a, sStart + 4, a);
    const c = ws.getCell(sStart, a); c.value = k; labelC(c); for (let rr = sStart; rr <= sStart + 4; rr++) for (let cc = a; cc <= z; cc++) ws.getCell(rr, cc).border = BD;
    const v = X.signOf(uid)[k]; if (v) valC(ws.getCell(sStart + 1, a), v); });
  r++; ws.mergeCells(r, 1, r, 10); const nt = ws.getCell(r, 1);
  nt.value = '費率：平日前 2 小時 1.33、第 3 小時起 1.66、假日 2 倍；台積電假日進場（系統依日報客戶自動判斷）每次取 2,000 元與「時數×2×時薪」較高者，也可選補休；跨夜算開始當天一次。工時依日報，單日超過 6 小時扣 1 小時午休；工作日超過 8 小時的部分為加班。';
  nt.font = { name: FONT, size: 9, color: { argb: 'FF595959' } }; nt.alignment = { vertical: 'top', wrapText: true }; ws.getRow(r).height = 30;
  PRINT(ws, 'landscape', 'J', r, '5:5');
  return ws;
}

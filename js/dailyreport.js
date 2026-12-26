// J Family v1.6 第二階段 — 工作日報、主檔、油資報表
// 資料節點：master/{customers,sites,products}、reports/{YYYY-MM}/{id}、settings、exportLog
import { db, today } from './config.js';
import { buildWeekly } from './weekly-builder.js';
import { tierOf, needsReport, canViewAll, canMaster, isBoss } from './perm.js';
import { onFab, fabData, fabSiteStats, isMine, overdueDays, linkOf, ballDot, fmtTime } from './fabtickets.js';
import { monthStats, bufCfg, claimKm, dayClaim } from './stats-core.js';
import { eboForm, onEbo } from './ebo.js';
import { ref, set, push, update, remove, onValue, get } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

const DEFAULTS = {
  rate: 8,
  offices: {
    tf: { name: '頭份辦公室', xls: 'GBG頭份', addr: '351苗栗縣頭份市建國里大同路162號' },
    tn: { name: '南部辦公室', xls: 'GBG南部辦公室', addr: '741臺南市善化區蓮潭里陽光南一路1巷66號' },
  },
};
// 公司「客戶服務日報表」Google 表單（預先填入連結）。表單欄位若被重建，需更新以下編號
const GFORM = {
  url: 'https://docs.google.com/forms/d/e/1FAIpQLSdJmwpN4YI_mFD7mMpTUxKzpPHIUhdboWw7qQUIN9UqT7RSNQ/viewform',
  date: 'entry.1692184938', who: 'entry.1138657570', scope: 'entry.2137328229', place: 'entry.1936715460',
  equip: 'entry.513482749', problem: 'entry.1241252801', work: 'entry.124862251', due: 'entry.423160338',
  names: ['Jason', 'Roy', 'Evin', 'Ken', 'Kai', 'Rex'],   // 預設值；管理頁可維護（settings/gformNames）
};
const gformNames = () => (Array.isArray(settings.gformNames) && settings.gformNames.length ? settings.gformNames : GFORM.names);
// Google Routes API 金鑰：v1.7.2 起改存於資料庫 settings/gmapsKey，由管理頁設定，程式碼不再包含金鑰
const gmapsKey = () => String(settings.gmapsKey || '').trim();
const EXP_CATS = ['停車費', '住宿費', '運費', '餐費', '公共交通運輸費', '五金', '零件/耗材', '其他'];
const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';

let me = null, users = {}, master = { customers: {}, sites: {}, products: {} }, settings = DEFAULTS;
let monthData = {}, unsubMonth = {};        // reports by month: { '2026-10': {id: report} }
let exportLog = {};
let editing = null;                          // { month, id }
let editingEbo = null, formSeq = 0;          // v2.7：修改日報時原本的 EBO 更新；每開一次表單 +1
let route = null, items = [''], exps = [], meta = [{ st: 'done' }];
let equipment = {}, badges = {}, srLog = {};
let tracking = {}, holidays = {}, workdays = {}, closures = {}, leaves = {}, tickets = {}, officeMode = false;
let contactAuto = true, prodAuto = true;
let statsCache = {}, advice = {};   // v2.6：PC 每晚統計（近 6 個月）、Hana 小叮嚀

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ym = d => d.slice(0, 7);
const isAdmin = () => isBoss(me);          // 4 主管：成員設定、系統設定、人力負荷
const isMgr = () => canViewAll(me);         // 2 助理以上：看全員、匯出、請假／停班管理
const isMasterMgr = () => canMaster(me);    // 3 副管理以上：客戶／案場／產品主檔
const rate = () => Number(settings.rate) || DEFAULTS.rate;
const offices = () => ({ ...DEFAULTS.offices, ...(settings.offices || {}) });
const userOffice = uid => (users[uid] && users[uid].office) || (me && uid === me.uid && me.office) || 'tf';
// 預設起點（管理員設定）：'' 依所屬辦公室、'office:tf'、'office:tn'、'site:<案場編號>'
const userOrigin = uid => {
  const d = (users[uid] && users[uid].defaultOrigin) || (me && uid === me.uid && me.defaultOrigin) || '';
  const u = users[uid] || (me && uid === me.uid ? me : {});
  if (d === 'custom' && u.originName) return { type: 'custom', name: u.originName, addr: u.originAddr || '' };
  if (d.startsWith('site:') && master.sites[d.slice(5)]) return { type: 'site', site: d.slice(5) };
  if (d.startsWith('office:')) return { type: 'office', office: d.slice(7) };
  return { type: 'office', office: userOffice(uid) };
};
const userName = uid => (users[uid] && users[uid].name) || '（未知成員）';
const userCname = uid => (users[uid] && (users[uid].cname || users[uid].name)) || '';
const nm = (coll, id) => (master[coll] && master[coll][id] && master[coll][id].name) || '（已刪除）';
const norm = s => String(s).toLowerCase().replace(/[\s\-_]/g, '');
// ── 日期與工作日 ──
const WD = ['日', '一', '二', '三', '四', '五', '六'];
const dstr = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s0, n) => { const d = new Date(s0 + 'T00:00:00'); d.setDate(d.getDate() + n); return dstr(d); };
const wdOf = s0 => WD[new Date(s0 + 'T00:00:00').getDay()];
const mdw = s0 => `${+s0.slice(5, 7)}/${+s0.slice(8, 10)}（${wdOf(s0)}）`;
const isHoliday = s0 => !!(holidays[s0.slice(0, 4)] && holidays[s0.slice(0, 4)][s0]);
// 補班日（官方日曆週末上班）優先；國定假日、週末為休
const isMakeup = s0 => !!(workdays[s0.slice(0, 4)] && workdays[s0.slice(0, 4)][s0]);
const isWorkday = s0 => { if (isMakeup(s0)) return true; const g = new Date(s0 + 'T00:00:00').getDay(); return g !== 0 && g !== 6 && !isHoliday(s0); };
// 公司停班（颱風假等）：全公司或指定辦公室
const closureFor = (uid, s0) => { const c = closures[s0]; return c && (c.scope === 'all' || c.scope === userOffice(uid) || c.scope === 'uid:' + uid) ? c : null; };
const isWorkdayFor = (uid, s0) => isWorkday(s0) && !closureFor(uid, s0);
const leaveOf = (uid, s0) => Object.values(leaves).find(l => l.uid === uid && l.from <= s0 && s0 <= l.to);
const members = () => Object.entries(users).filter(([, u]) => u.role === 'admin' || u.role === 'eng');
const reporters = () => members().filter(([, u]) => needsReport(u));   // v2.5：需填日報者才列入回報、出勤統計
// ── 外勤／內勤 ──
const isOfficeR = r => r && r.kind === 'office';
const custName = r => isOfficeR(r) ? '內勤' : nm('customers', r.cust);
const siteName = r => isOfficeR(r) ? ((offices()[r.office] || offices().tf).name) : nm('sites', r.site);
const prodName = r => isOfficeR(r) ? '-' : nm('products', r.prod);
const round1 = n => Math.round(n * 10) / 10;

function toast(m) {
  let t = $('drToast');
  if (!t) { t = document.createElement('div'); t.id = 'drToast'; t.className = 'dr-toast'; document.body.appendChild(t); }
  t.textContent = m; t.classList.add('on');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2000);
}

// ═════════════ 初始化 ═════════════
export function initDailyReport(currentUser) {
  me = currentUser;
  buildPanels();
  onValue(ref(db, 'master'), s => {
    const v = s.val() || {};
    master = { customers: v.customers || {}, sites: v.sites || {}, products: v.products || {} };
    refreshSelects(); renderMaster(); renderMembers(); renderList(); renderFuel(); renderExpense(); renderTrack();
  });
  onValue(ref(db, 'settings'), s => { settings = { ...DEFAULTS, ...(s.val() || {}) }; if (route) renderRoute(); renderFuel(); renderMembers(); renderDash(); });
  onValue(ref(db, 'exportLog'), s => { exportLog = s.val() || {}; renderFuel(); });
  onValue(ref(db, 'tracking'), s => { tracking = s.val() || {}; renderTrack(); renderSiteOpen(); renderDash(); });
  onValue(ref(db, 'holidays'), s => { holidays = s.val() || {}; renderLeave(); renderDash(); });
  onValue(ref(db, 'workdays'), s => { workdays = s.val() || {}; renderLeave(); renderDash(); });
  onValue(ref(db, 'closures'), s => { closures = s.val() || {}; renderClosures(); renderDash(); });
  onValue(ref(db, 'leave'), s => { leaves = s.val() || {}; renderLeave(); renderDash(); });
  onValue(ref(db, 'tickets'), s => { tickets = s.val() || {}; renderDash(); });
  onValue(ref(db, 'equipment'), s => { equipment = s.val() || {}; });
  onValue(ref(db, 'badges'), s => { badges = s.val() || {}; });
  onValue(ref(db, 'srLog'), s => { srLog = s.val() || {}; renderSRLog(); });
  if (+today().slice(8) <= 5) watchMonth(ym(addDays(today().slice(0, 8) + '01', -1)));
  { const w = ym(addDays(today(), -7)); watchMonth(w); }
  watchMonth(ym(today()));
  watchMonth(ym(addDays(today().slice(0, 8) + '01', -1)));   // v2.6：總覽可切換上月
  onFab(() => renderDash());
  onEbo(() => syncEbo());
  watchStats();
  resetForm();
}

// v2.6：近 6 個月統計（2 級以上讀團隊、每人只讀自己的、4 級讀全部）與 Hana 小叮嚀
function watchStats() {
  const cm = ym(today());
  for (let i = 1; i <= 5; i++) {
    const d = new Date(+cm.slice(0, 4), +cm.slice(5, 7) - 1 - i, 1), m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    statsCache[m] = { users: {} };
    const ok = () => renderDash();
    if (isMgr()) onValue(ref(db, `stats/${m}/team`), s => { statsCache[m].team = s.val() || undefined; ok(); }, () => {});
    if (isAdmin()) onValue(ref(db, `stats/${m}/users`), s => { statsCache[m].users = s.val() || {}; ok(); }, () => {});
    else onValue(ref(db, `stats/${m}/users/${me.uid}`), s => { if (s.val()) statsCache[m].users[me.uid] = s.val(); ok(); }, () => {});
  }
  if (isAdmin()) onValue(ref(db, 'advice'), s => { advice = s.val() || {}; renderDash(); }, () => {});
  else onValue(ref(db, `advice/${me.uid}`), s => { advice = s.val() ? { [me.uid]: s.val() } : {}; renderDash(); }, () => {});
}

export function setUsers(u) {
  users = u || {};
  if (me && users[me.uid]) me = { ...me, ...users[me.uid] };
  if (route && !editing && !route.stops.length) { route.origin = userOrigin(me.uid); if ($('drDrive') && $('drDrive').checked) renderRoute(); }
  fillUserFilters(); renderMembers(); renderList(); renderFuel(); renderExpense(); renderTrack(); renderLeave(); renderDash(); renderClosures();
  if ($('drWeeklyCard')) $('drWeeklyCard').hidden = !isMgr();
  applyAdminCards();
}

// v2.5：管理頁卡片依等級顯示（停班：2 級以上；主檔：3 級以上；成員設定：4 級）
function applyAdminCards() {
  const show = (id, ok) => { const el = $(id); if (el) el.hidden = !ok; };
  show('drCardClosure', isMgr()); show('drCardMaster', isMasterMgr()); show('drCardMembers', isAdmin());
  renderMaster(); renderMembers(); renderClosures();
}

export function newReport() { resetForm(); $('drForm').scrollIntoView({ behavior: 'smooth', block: 'start' }); }

function watchMonth(m) {
  if (!m || unsubMonth[m]) return;
  unsubMonth[m] = onValue(ref(db, `reports/${m}`), s => {
    monthData[m] = s.val() || {};
    if (route) renderRoute();
    renderList(); renderFuel(); renderExpense(); renderLeave(); renderDash();
  });
}

// ═════════════ 畫面骨架 ═════════════
function buildPanels() {
  $('panel-report').innerHTML = `
  <div class="card" id="drForm">
    <div class="card-title"><span id="drFormTitle">📝 填寫工作日報</span>
      <span class="dr-mode" role="group" aria-label="日報類型"><button type="button" class="dr-mode-btn on" data-mode="field">外勤</button><button type="button" class="dr-mode-btn" data-mode="office">內勤</button></span></div>
    <div class="dr-grid">
      <div class="form-group"><label>日期 *</label><input type="date" id="drDate"></div>
      <div class="form-group"><label>人員</label><input id="drUser" disabled></div>
    </div>
    <div id="drSecOffice" hidden>
      <div class="dr-sec">內勤</div>
      <div class="dr-grid"><div class="form-group"><label>辦公室</label><select id="drOfficeSel"></select></div></div>
      <div class="dr-hint">內勤不需填客戶、案場、產品與路線，也不需交公司日報表；處理事項可簡單記錄或留空。</div>
    </div>
    <div id="drSecCase">
    <div class="dr-sec">案件</div>
    <div class="dr-grid">
      <div class="form-group"><label>客戶 *</label><div class="dr-with-add"><select id="drCust"></select><button type="button" class="btn btn-ghost btn-sm" data-add="cust">新增</button></div></div>
      <div class="form-group"><label>案場 *</label><div class="dr-with-add"><select id="drSite"></select><button type="button" class="btn btn-ghost btn-sm" data-add="site">新增</button></div></div>
      <div class="form-group"><label>產品 *</label><div class="dr-with-add"><select id="drProd"></select><button type="button" class="btn btn-ghost btn-sm" data-add="prod">新增</button></div></div>
      <div class="form-group"><label>拜訪人員</label><input id="drContact" placeholder="客戶端聯絡人"></div>
    </div>
    <div class="dr-adder" id="drAdd-cust"><div class="form-group"><label>新客戶名稱</label><input id="drNew-cust"></div>
      <button type="button" class="btn btn-primary btn-sm" data-save="cust">加入客戶</button> <button type="button" class="btn btn-ghost btn-sm" data-cancel="cust">取消</button></div>
    <div class="dr-adder" id="drAdd-site"><div class="dr-grid"><div class="form-group"><label>新案場名稱</label><input id="drNew-site"></div>
      <div class="form-group"><label>地址（選填）</label><input id="drNew-siteAddr" placeholder="之後自動算距離用"></div></div>
      <button type="button" class="btn btn-primary btn-sm" data-save="site">加入案場</button> <button type="button" class="btn btn-ghost btn-sm" data-cancel="site">取消</button></div>
    <div class="dr-adder" id="drAdd-prod"><div class="form-group"><label>新產品名稱</label><input id="drNew-prod"></div>
      <button type="button" class="btn btn-primary btn-sm" data-save="prod">加入產品</button> <button type="button" class="btn btn-ghost btn-sm" data-cancel="prod">取消</button></div>
    </div>

    <div class="dr-sec">工時</div>
    <div class="dr-grid">
      <div class="form-group"><label>開始 *</label><input type="time" id="drStart"></div>
      <div class="form-group"><label>結束 *</label><input type="time" id="drEnd"></div>
      <div class="form-group"><label>交通時間（小時）</label><input type="number" id="drTravel" min="0" step="0.5"></div>
    </div>
    <label class="dr-check"><input type="checkbox" id="drOvernight"> 結束於隔日</label>
    <div class="dr-hint" id="drHours"></div>

    <div id="drSecFuel">
    <div class="dr-sec">油資</div>
    <label class="dr-check"><input type="checkbox" id="drDrive"> 自行開車（勾選後填寫路線，計算油資）</label>
    <div id="drRouteBox" hidden>
      <div class="dr-route" id="drRoute"></div>
      <div class="dr-adds">
        <button type="button" class="btn btn-ghost btn-sm" id="drAddSite">加入本案場</button>
        <button type="button" class="btn btn-ghost btn-sm" data-office="tf">加入頭份辦公室</button>
        <button type="button" class="btn btn-ghost btn-sm" data-office="tn">加入南部辦公室</button>
        <button type="button" class="btn btn-ghost btn-sm" id="drAddCustom">加入其他地點</button>
      </div>
      <div class="dr-auto"><button type="button" class="btn btn-primary btn-sm" id="drAutoKm">自動計算公里</button><span class="dr-hint" id="drAutoMsg">計算空白的路段；要重算某段，先清空該段公里數</span></div>
      <div class="dr-total"><span>總里程 <b id="drKm">0</b> 公里 × <span id="drRate">8</span> 元<span class="dr-hint" id="drKmBuf"></span></span><span class="dr-big">NT$ <span id="drFuel">0</span></span></div>
    </div>

    </div>
    <div id="drEbo"></div>
    <div class="dr-sec" id="drItemsLabel">處理事項 *</div>
    <div id="drSiteOpen"></div>
    <ol class="dr-items" id="drItems"></ol>
    <div class="dr-hint" style="margin-bottom:6px">每條預設為「完成」；沒處理完的請點一下改為「待追蹤」，可選填預計完成日。</div>
    <button type="button" class="btn btn-ghost btn-sm" id="drAddItem">新增一條</button>

    <div class="dr-sec">雜項支出</div>
    <div id="drExps"></div>
    <button type="button" class="btn btn-ghost btn-sm" id="drAddExp">新增一筆雜項支出</button>
    <div class="dr-hint">油資由系統依路線計算，不用填在雜項支出。</div>

    <div class="dr-err" id="drErr" role="alert"></div>
    <div class="modal-actions" style="justify-content:flex-start">
      <button type="button" class="btn btn-primary" id="drSubmit">送出日報</button>
      <button type="button" class="btn btn-ghost" id="drReset">清空重填</button>
    </div>
  </div>
  <div class="card" id="drLeaveCard">
    <div class="card-title"><span>🏖 休假紀錄</span></div>
    <p class="dr-hint" style="margin-bottom:10px">請假請到「🗓 差勤」頁籤申請；全天假生效後會自動顯示在這裡，當天不需填日報。半天假不會列出，另外半天照常填日報。</p>
    <div id="drLeaveList" style="margin-top:12px"></div>
  </div>
  <div class="card">
    <div class="card-title"><span>📋 日報紀錄</span></div>
    <div class="dr-grid">
      <div class="form-group"><label>月份</label><input type="month" id="drListMonth"></div>
      <div class="form-group"><label>人員</label><select id="drListUser"></select></div>
    </div>
    <div id="drList"></div>
  </div>
  <div class="card">
    <div class="card-title"><span>📄 Service Report 紀錄</span></div>
    <p class="dr-hint" style="margin-bottom:10px">客戶要求時，在上方日報紀錄按該筆的「Service Report」產出。最近 20 張可在此重新匯出。</p>
    <div id="srLogList"></div>
  </div>
  <div class="modal-overlay" id="srModal"><div class="modal dr-sr-modal">
    <div class="modal-title">產出 Service Report</div>
    <div class="dr-sec" style="margin-top:0;border-top:0;padding-top:0">報告資訊</div>
    <div class="dr-grid">
      <div class="form-group"><label>CSR No.</label><input class="dr-in" id="srCsr"></div>
      <div class="form-group"><label>PO No.</label><input class="dr-in" id="srPo" placeholder="選填"></div>
      <div class="form-group"><label>Issue date</label><input class="dr-in" type="date" id="srIssue"></div>
    </div>
    <div class="dr-grid">
      <div class="form-group"><label>客戶全名</label><input class="dr-in" id="srFull"></div>
      <div class="form-group"><label>客戶地址</label><input class="dr-in" id="srAddr"></div>
    </div>
    <div class="dr-sec">包含的日報（同案場前後 30 天，可勾選多天或多位同仁）</div>
    <div id="srReports" class="dr-sr-reps"></div>
    <div class="dr-sec">機台資料</div>
    <div class="dr-grid">
      <div class="form-group"><label>Tool Name</label><input class="dr-in" id="srTool" list="srToolList" placeholder="例如 MR#4"><datalist id="srToolList"></datalist></div>
      <div class="form-group"><label>Make</label><input class="dr-in" id="srMake" placeholder="例如 Fabmatics"></div>
      <div class="form-group"><label>Model</label><input class="dr-in" id="srModel"></div>
      <div class="form-group"><label>S/N</label><input class="dr-in" id="srSn"></div>
      <div class="form-group"><label>Equipment type</label><input class="dr-in" id="srType" placeholder="例如 Mobile Robot"></div>
      <div class="form-group"><label>Warranty</label><select class="dr-in" id="srWarranty"><option value="">未指定</option><option value="in">In（保固內）</option><option value="out">Out（保固外）</option></select></div>
    </div>
    <label class="dr-check"><input type="checkbox" id="srRemember" checked> 記住這台機台，下次選 Tool Name 自動帶出</label>
    <div class="dr-sec">服務內容</div>
    <div class="form-group"><label>Customer Service Items（摘要）</label><textarea class="dr-in" id="srItems" rows="2"></textarea></div>
    <div class="form-group"><label>Customer Service Details（明細）</label><textarea class="dr-in" id="srDetails" rows="5"></textarea></div>
    <div class="dr-sec">進場人員（休息時數：工時超過 6 小時預設 1，可修改）</div>
    <div style="overflow-x:auto"><table class="data-table dr-sr-table"><thead><tr><th>No.</th><th>人員</th><th>卡號</th><th>進場日期</th><th>進場時間</th><th>出場日期</th><th>出場時間</th><th>休息</th><th>交通</th></tr></thead><tbody id="srPeople"></tbody></table></div>
    <div class="modal-actions"><button class="btn btn-ghost" onclick="closeModal('srModal')">取消</button><button class="btn btn-primary" id="srExport">匯出 Excel</button></div>
  </div></div>
  <div class="modal-overlay" id="drLineModal"><div class="modal">
    <div class="modal-title">日報已儲存</div>
    <p class="dr-hint" style="margin-bottom:10px">以下文字與群組格式相同，可直接複製貼到 LINE。</p>
    <pre class="dr-line" id="drLineText"></pre>
    <div class="modal-actions"><button class="btn btn-ghost" onclick="closeModal('drLineModal')">關閉</button><a class="btn btn-ghost" id="drGform" target="_blank" rel="noopener" style="text-decoration:none">填寫公司日報表</a><button class="btn btn-primary" id="drCopy">複製文字</button></div>
  </div></div>`;

  $('panel-track').innerHTML = `
  <div class="card" id="drWeeklyCard" hidden>
    <div class="card-title"><span>📊 工作週報</span><button class="btn btn-primary btn-sm" id="drWeeklyXlsx">匯出 Excel</button></div>
    <div class="dr-grid">
      <div class="form-group"><label>週別（選該週任一天）</label><input type="date" id="drWeekDay"></div>
      <div class="form-group"><label>期間</label><input class="dr-in" id="drWeekRange" disabled></div>
    </div>
    <p class="dr-hint">三頁：「案場週況」本週有動態或有未結案事項的案場與燈號；「行程」每位工程師一週出勤表；「案場履歷」所有曾有服務紀錄的案場（累積）。</p>
  </div>
  <div class="card">
    <div class="card-title"><span>📌 待追蹤事項</span></div>
    <div id="drTrackStat"></div>
    <div class="dr-grid">
      <div class="form-group"><label>狀態</label><select id="drTrackMode"><option value="open">未結案</option><option value="closed">已結案</option></select></div>
      <div class="form-group"><label>人員</label><select id="drTrackUser"></select></div>
    </div>
    <div id="drTrackOut"></div>
  </div>`;

  $('panel-fuel').innerHTML = `
  <div class="card">
    <div class="card-title"><span>⛽ 油資報表</span><button class="btn btn-primary btn-sm" id="drXlsx">匯出 Excel</button></div>
    <div class="dr-grid">
      <div class="form-group"><label>期間</label><select id="drFuelMode"><option value="month">依月份</option><option value="range">自訂日期區間</option></select></div>
      <div class="form-group" id="drFuelMonthBox"><label>月份</label><input type="month" id="drFuelMonth"></div>
      <div class="form-group" id="drFuelFromBox" hidden><label>起始日</label><input type="date" id="drFuelFrom"></div>
      <div class="form-group" id="drFuelToBox" hidden><label>結束日</label><input type="date" id="drFuelTo"></div>
      <div class="form-group"><label>人員</label><select id="drFuelUser"></select></div>
    </div>
    <div id="drFuelWarn"></div>
    <div id="drFuelOut"></div>
  </div>
  <div class="card">
    <div class="card-title"><span>💰 雜項支出報表</span><button class="btn btn-primary btn-sm" id="drExpXlsx">匯出 Excel</button></div>
    <div class="dr-grid">
      <div class="form-group"><label>期間</label><select id="drExpMode"><option value="month">依月份</option><option value="range">自訂日期區間</option></select></div>
      <div class="form-group" id="drExpMonthBox"><label>月份</label><input type="month" id="drExpMonth"></div>
      <div class="form-group" id="drExpFromBox" hidden><label>起始日</label><input type="date" id="drExpFrom"></div>
      <div class="form-group" id="drExpToBox" hidden><label>結束日</label><input type="date" id="drExpTo"></div>
      <div class="form-group"><label>人員</label><select id="drExpUser"></select></div>
    </div>
    <div id="drExpOut"></div>
  </div>`;

  const adminHost = $('drAdminHost');
  if (adminHost) adminHost.innerHTML = `
  <div class="card" id="drCardClosure">
    <div class="card-title"><span>🌀 公司停班登記</span></div>
    <p class="dr-hint" style="margin-bottom:12px">颱風假等公司停班日在此登記。登記範圍內的成員不列入未回報、不提醒補填；當天仍有出勤者照常填日報。</p>
    <div class="dr-grid">
      <div class="form-group"><label>日期</label><input type="date" class="dr-in" id="drClosureDate"></div>
      <div class="form-group"><label>名稱</label><input class="dr-in" id="drClosureName" value="颱風假"></div>
      <div class="form-group"><label>範圍</label><select class="dr-in" id="drClosureScope"></select></div>
    </div>
    <button type="button" class="btn btn-primary btn-sm" id="drClosureAdd">登記停班</button>
    <div id="drClosureList" style="margin-top:12px"></div>
  </div>` + `
  <div class="card" id="drCardMaster" hidden>
    <div class="card-title"><span>🏢 客戶／案場／產品</span></div>
    <p class="dr-hint" style="margin-bottom:12px">所有人都可以在日報中新增；只有管理員可以停用或刪除。停用後下拉選單不再出現、清單預設隱藏，舊日報保留原名稱。要刪除須先停用，且沒有任何日報使用才能刪除。</p>
    <div class="dr-master"><div><h4>客戶</h4><ul id="drMCust"></ul></div><div><h4>案場</h4><ul id="drMSite"></ul></div><div><h4>產品</h4><ul id="drMProd"></ul></div></div>
  </div>
  <div class="card" id="drCardMembers" hidden>
    <div class="card-title"><span>👤 日報成員設定</span></div>
    <p class="dr-hint" style="margin-bottom:12px">中文姓名印在油資報表的申請人欄；所屬辦公室是路線起點的預設值；公司日報表填表人是開啟公司 Google 表單時自動選取的名字。</p>
    <div class="dr-gnames">
      <div class="form-group" style="flex:1;margin:0"><label>未填提醒起算日（此日之前的空白日不提醒，建議設為正式啟用日）</label><input type="date" class="dr-in" id="drRemindFrom"></div>
      <button class="btn btn-primary btn-sm" id="drRemindSave">儲存起算日</button>
    </div>
    <div class="dr-gnames">
      <div class="form-group" style="flex:1;margin:0"><label>工作週報收件人（每週一 08:30 自動寄出上週週報 Excel；留空則不寄）</label><input class="dr-in" id="drWeeklyTo" placeholder="例如 boss@gbgtek.com.tw, jason.chou@gbgtek.com.tw"></div>
      <button class="btn btn-primary btn-sm" id="drWeeklyToSave">儲存收件人</button>
    </div>
    <div class="dr-gnames">
      <div class="form-group" style="flex:1;margin:0"><label>月報收件人（每月 1 號 08:30 自動寄出上月一頁式月報 PDF；留空則不寄）</label><input class="dr-in" id="drMonthlyTo" placeholder="例如 boss@gbgtek.com.tw, jason.chou@gbgtek.com.tw"></div>
      <button class="btn btn-primary btn-sm" id="drMonthlyToSave">儲存收件人</button>
    </div>
    <div class="dr-gnames">
      <div class="form-group" style="flex:1;margin:0"><label>每日彙整信收件人（以逗號分隔，留空則只寄給 Jason）</label><input class="dr-in" id="drDigestTo" placeholder="jason.chou@gbgtek.com.tw"></div>
      <button class="btn btn-primary btn-sm" id="drDigestToSave">儲存收件人</button>
    </div>
    <div class="dr-gnames">
      <div class="form-group" style="flex:1;margin:0"><label>Google 路線金鑰（自動計算公里用）　<span id="drGKeyState" style="text-transform:none;letter-spacing:0"></span></label><input class="dr-in" id="drGKey" type="password" autocomplete="off" placeholder="輸入新金鑰以設定或更換"></div>
      <button class="btn btn-primary btn-sm" id="drGKeySave">儲存金鑰</button>
      <button class="btn btn-danger btn-sm" id="drGKeyClear">清除</button>
    </div>
    <div class="dr-gnames dr-mile">
      <div class="form-group" style="margin:0"><label>里程緩衝生效日（留空＝不加緩衝）</label><input type="date" class="dr-in" id="drMileFrom"></div>
      <div class="form-group" style="margin:0"><label>門檻（公里）</label><input type="number" min="0" step="0.5" class="dr-in" id="drMileTh"></div>
      <div class="form-group" style="margin:0"><label>未滿門檻加（公里）</label><input type="number" min="0" step="0.5" class="dr-in" id="drMileS"></div>
      <div class="form-group" style="margin:0"><label>門檻以上加（公里）</label><input type="number" min="0" step="0.5" class="dr-in" id="drMileL"></div>
      <button class="btn btn-primary btn-sm" id="drMileSave">儲存里程緩衝</button>
    </div>
    <div class="dr-gnames">
      <div class="form-group" style="flex:1;margin:0"><label>公司日報表填表人名單（需與 Google 表單選項完全相同，以逗號分隔）</label><input class="dr-in" id="drGNames"></div>
      <button class="btn btn-primary btn-sm" id="drGNamesSave">儲存名單</button>
    </div>
    <table class="data-table"><thead><tr><th>成員</th><th>中文姓名</th><th>所屬辦公室</th><th>預設起點</th><th>公司日報表填表人</th><th></th></tr></thead><tbody id="drMembers"></tbody></table>
  </div>`;

  bindForm();
  bindSR();
  const m = ym(today());
  $('drListMonth').value = m; $('drFuelMonth').value = m; $('drExpMonth').value = m;
  $('drExpMonth').onchange = () => { watchMonth($('drExpMonth').value); renderExpense(); };
  $('drExpUser').onchange = renderExpense;
  $('drExpXlsx').onclick = exportExpense;
  $('drTrackMode').onchange = renderTrack; $('drTrackUser').onchange = renderTrack;
  $('drWeekDay').value = addDays(weekStart(today()), -7); showWeekRange();
  $('drWeekDay').onchange = showWeekRange;
  $('drWeeklyXlsx').onclick = exportWeekly;
  const onTrackClick = e => {
    const c = e.target.closest('[data-close]'), o = e.target.closest('[data-reopen]'), n = e.target.closest('[data-note]');
    if (c) setClosed(c.dataset.close, true); if (o) setClosed(o.dataset.reopen, false);
    if (n) addNote(n.dataset.note, e.currentTarget.id === 'drSiteOpen' ? $('drDate').value : today());
  };
  $('panel-track').addEventListener('click', onTrackClick);
  $('drSiteOpen').addEventListener('click', onTrackClick);
  $('drListMonth').onchange = () => { watchMonth($('drListMonth').value); renderList(); };
  $('drListUser').onchange = renderList;
  $('drFuelMonth').onchange = () => { watchMonth($('drFuelMonth').value); renderFuel(); };
  [['Fuel', () => renderFuel()], ['Exp', () => renderExpense()]].forEach(([px, fn]) => {
    $(`dr${px}Mode`).onchange = () => {
      const rg = $(`dr${px}Mode`).value === 'range';
      $(`dr${px}MonthBox`).hidden = rg; $(`dr${px}FromBox`).hidden = !rg; $(`dr${px}ToBox`).hidden = !rg;
      if (rg && !$(`dr${px}From`).value) { const mm = $(`dr${px}Month`).value; $(`dr${px}From`).value = mm + '-01'; $(`dr${px}To`).value = today().slice(0, 7) === mm ? today() : monthEnd(mm); }
      fn();
    };
    $(`dr${px}From`).onchange = fn; $(`dr${px}To`).onchange = fn;
  });
  $('drFuelUser').onchange = renderFuel;
  $('drXlsx').onclick = exportXlsx;
  fillUserFilters();
}

function fillUserFilters() {
  ['drListUser', 'drFuelUser', 'drExpUser', 'drTrackUser'].forEach(id => {
    const sel = $(id); if (!sel || !me) return;
    const cur = sel.value;
    const list = isMgr() ? Object.keys(users) : [me.uid];
    const all = (id === 'drListUser' || id === 'drExpUser' || id === 'drTrackUser') && isMgr() ? '<option value="">全部人員</option>' : '';
    sel.innerHTML = all + list.filter(uid => users[uid] || uid === me.uid)
      .map(uid => `<option value="${uid}">${esc(uid === me.uid ? me.name : userName(uid))}</option>`).join('');
    if (cur !== undefined && [...sel.options].some(o => o.value === cur)) sel.value = cur;
    else sel.value = (id === 'drListUser' || id === 'drExpUser' || id === 'drTrackUser') && isMgr() ? '' : me.uid;
  });
}

// ═════════════ 表單 ═════════════
function activeList(coll, filter, keepId) {
  return Object.entries(master[coll] || {})
    .filter(([id, x]) => (x.active !== false || id === keepId) && (!filter || filter(x)))
    .map(([id, x]) => ({ id, ...x }));
}
function fill(sel, list, val, ph) {
  sel.innerHTML = `<option value="">${ph}</option>` + list.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
  if (val && list.some(x => x.id === val)) sel.value = val;
}
function refreshSelects(keep = {}) {
  if (!$('drCust')) return;
  const cust = keep.cust ?? $('drCust').value, site = keep.site ?? $('drSite').value, prod = keep.prod ?? $('drProd').value;
  fill($('drCust'), activeList('customers', null, cust).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant')), cust, '請選擇客戶');
  const cid = $('drCust').value;
  fill($('drSite'), activeList('sites', s => s.cust === cid, site), site, cid ? '請選擇案場' : '請先選客戶');
  fill($('drProd'), activeList('products', null, prod).sort((a, b) => (b.uses || 0) - (a.uses || 0)), prod, '請選擇產品');
}

function bindForm() {
  $('drCust').onchange = () => { refreshSelects({ site: '' }); syncSiteStops(); autoContact(); autoProd(); renderSiteOpen(); };
  $('drSite').onchange = () => { syncSiteStops(); autoContact(); autoProd(); renderSiteOpen(); };
  $('drProd').addEventListener('change', () => { prodAuto = !$('drProd').value; });
  $('drContact').oninput = function () { contactAuto = !this.value; };
  document.querySelectorAll('#panel-report [data-add]').forEach(b => b.onclick = () => {
    const k = b.dataset.add;
    if (k === 'site' && !$('drCust').value) { toast('請先選客戶'); return; }
    ['cust', 'site', 'prod'].forEach(x => $('drAdd-' + x).classList.toggle('on', x === k && !$('drAdd-' + x).classList.contains('on')));
    $('drNew-' + k).focus();
  });
  document.querySelectorAll('#panel-report [data-cancel]').forEach(b => b.onclick = () => $('drAdd-' + b.dataset.cancel).classList.remove('on'));
  document.querySelectorAll('#panel-report [data-save]').forEach(b => b.onclick = () => saveMaster(b.dataset.save));
  ['drStart', 'drEnd', 'drOvernight'].forEach(id => { $(id).addEventListener('input', showHours); $(id).addEventListener('change', showHours); });
  $('drDrive').onchange = function () { $('drRouteBox').hidden = !this.checked; if (this.checked) { if (!route.stops.length) syncSiteStops(); renderRoute(); } };
  $('drDate').onchange = () => { watchMonth(ym($('drDate').value)); if ($('drDrive').checked) renderRoute(); };
  $('drAddSite').onclick = () => { const sid = $('drSite').value; if (!sid) { toast('請先選案場'); return; } route.stops.push({ type: 'site', site: sid, auto: true }); route.legs.push(''); renderRoute(); };
  document.querySelectorAll('#panel-report [data-office]').forEach(b => b.onclick = () => { route.stops.push({ type: 'office', office: b.dataset.office }); route.legs.push(''); renderRoute(); });
  $('drAddCustom').onclick = () => { route.stops.push({ type: 'custom', name: '', addr: '' }); route.legs.push(''); renderRoute(); const ins = $('drRoute').querySelectorAll('[data-stop-name]'); if (ins.length) ins[ins.length - 1].focus(); };
  bindRoute();
  $('drAutoKm').onclick = autoKm;
  $('drItems').addEventListener('input', e => { const d = e.target.dataset; if (d.item !== undefined) items[+d.item] = e.target.value; if (d.itemDue !== undefined) meta[+d.itemDue].due = e.target.value; });
  $('drItems').addEventListener('click', e => {
    const b = e.target.closest('[data-item-del]'); if (b) { items.splice(+b.dataset.itemDel, 1); meta.splice(+b.dataset.itemDel, 1); renderItems(); return; }
    const t = e.target.closest('[data-item-st]'); if (t) { const m2 = meta[+t.dataset.itemSt]; if (m2.closedAt) { toast('此事項已結案，請到「待追蹤」頁重新開啟'); return; } m2.st = m2.st === 'open' ? 'done' : 'open'; renderItems(); }
  });
  $('drItems').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.item !== undefined) { e.preventDefault(); $('drAddItem').click(); } });
  $('drAddItem').onclick = () => { items.push(''); meta.push({ st: 'done' }); renderItems(); const l = $('drItems').querySelectorAll('input'); l[l.length - 1].focus(); };
  $('drExps').addEventListener('input', e => { const t = e.target; if (t.dataset.expAmt !== undefined) exps[+t.dataset.expAmt].amt = t.value; if (t.dataset.expNote !== undefined) exps[+t.dataset.expNote].note = t.value; if (t.dataset.expCat !== undefined) exps[+t.dataset.expCat].cat = t.value; });
  $('drExps').addEventListener('change', e => { const t = e.target; if (t.dataset.expCat !== undefined) exps[+t.dataset.expCat].cat = t.value; });
  $('drExps').addEventListener('click', e => { const b = e.target.closest('[data-exp-del]'); if (b) { exps.splice(+b.dataset.expDel, 1); renderExps(); } });
  $('drAddExp').onclick = () => { exps.push({ cat: '', amt: '', note: '' }); renderExps(); };
  $('drSubmit').onclick = submit;
  document.querySelectorAll('.dr-mode-btn').forEach(b => b.onclick = () => setMode(b.dataset.mode === 'office'));
  // v2.12.6：舊的「登記休假」已移除，請假一律走差勤頁籤（addLeave 保留未使用）
  $('drLeaveList').addEventListener('click', e => { const b = e.target.closest('[data-leave-del]'); if (b) delLeave(b.dataset.leaveDel); });
  $('drReset').onclick = () => { if (confirm('確定清空目前填寫的內容？')) resetForm(); };
  $('drCopy').onclick = copyLine;
  $('drList').addEventListener('click', listClick);
}

async function saveMaster(k) {
  const name = $('drNew-' + k).value.trim();
  if (!name) { toast('請輸入名稱'); return; }
  const coll = { cust: 'customers', site: 'sites', prod: 'products' }[k];
  const cid = $('drCust').value;
  const pool = Object.values(master[coll]).filter(x => k !== 'site' || x.cust === cid);
  const n = norm(name);
  const sim = pool.filter(x => { const y = norm(x.name); return y === n || (n.length > 2 && (y.includes(n) || n.includes(y))); });
  if (sim.length && !confirm(`已有相似名稱：${sim.map(x => x.name).join('、')}\n確定仍要新增「${name}」？`)) return;
  const r = push(ref(db, `master/${coll}`));
  const rec = { name, active: true, createdBy: me.uid, createdAt: today() };
  if (k === 'site') { rec.cust = cid; rec.addr = $('drNew-siteAddr').value.trim(); }
  try {
    await set(r, rec);
    master[coll][r.key] = rec;
    refreshSelects({ [k]: r.key, ...(k === 'cust' ? { site: '' } : {}) });
    $('drNew-' + k).value = ''; if (k === 'site') $('drNew-siteAddr').value = '';
    $('drAdd-' + k).classList.remove('on');
    if (k === 'site') { syncSiteStops(); autoContact(); }
    toast(`已新增「${name}」`);
  } catch (e) { toast('新增失敗：' + (e.message || e)); }
}

function autoProd() {
  if (!prodAuto && $('drProd').value) return;
  const s2 = master.sites[$('drSite').value], pid = s2 && s2.prod;
  if (pid && master.products[pid] && master.products[pid].active !== false) refreshSelects({ prod: pid });
  else if (prodAuto) refreshSelects({ prod: '' });
  prodAuto = true;
}
function autoContact() {
  if (!contactAuto && $('drContact').value) return;
  const s = master.sites[$('drSite').value];
  $('drContact').value = (s && s.lastContact) || '';
  contactAuto = true;
}

function hours() {
  const s = $('drStart').value, e = $('drEnd').value; if (!s || !e) return null;
  const a = +s.slice(0, 2) * 60 + +s.slice(3), b = +e.slice(0, 2) * 60 + +e.slice(3) + ($('drOvernight').checked ? 1440 : 0);
  return (b - a) / 60;
}
function showHours() {
  const h = hours();
  $('drHours').textContent = h == null ? '' : h <= 0 ? '結束時間早於開始時間；若做到隔天，請勾選「結束於隔日」' : h >= 24 ? '⚠ ' + '勾了「結束於隔日」，結束時間要早於開始時間（例如 22:00～06:00）；當天就下班請取消勾選' : `工作時數 ${round1(h)} 小時${h > 16 ? '（超過 16 小時，請確認時間與「結束於隔日」）' : ''}`;
}

// ── 路線 ──
const newRoute = () => ({ origin: userOrigin(editing ? editing.uid : me.uid), stops: [], legs: [] });
function label(p, forXls) {
  if (!p) return '';
  const o = offices();
  if (p.type === 'office') { const x = o[p.office] || o.tf; return forXls ? x.xls : x.name; }
  if (p.type === 'site') return (master.sites[p.site] && master.sites[p.site].name) || '（案場）';
  return p.name || p.addr || '（未命名地點）';
}
function todaysSites() {
  const d = $('drDate').value, rs = monthData[ym(d)] || {}, out = [];
  Object.entries(rs).forEach(([id, r]) => {
    if (r.uid === me.uid && r.date === d && !(editing && editing.id === id) && !out.includes(r.site)) out.push(r.site);
  });
  return out;
}
function syncSiteStops() {
  if (!$('drDrive').checked) return;
  const sid = $('drSite').value;
  route.stops.forEach(st => { if (st.type === 'site' && st.auto) st.site = sid; });
  if (sid && !route.stops.some(st => st.type === 'site')) { route.stops.push({ type: 'site', site: sid, auto: true }); route.legs.push(''); }
  renderRoute();
}
function renderRoute() {
  if (!route || !$('drRoute')) return;
  const r = route, o = offices();
  const dOrg = userOrigin(editing ? editing.uid : me.uid), ts = todaysSites();
  const opts = Object.entries(o).map(([k, x]) => `<option value="office:${k}">${esc(x.name)}</option>`).join('') +
    (dOrg.type === 'site' && !ts.includes(dOrg.site) ? `<option value="site:${dOrg.site}">預設起點：${esc(label(dOrg))}</option>` : '') +
    (dOrg.type === 'custom' ? `<option value="default">預設起點：${esc(dOrg.name)}</option>` : '') +
    (r.origin.type === 'site' && r.origin.site !== dOrg.site && !ts.includes(r.origin.site) ? `<option value="site:${r.origin.site}">${esc(label(r.origin))}</option>` : '') +
    ts.map(s => `<option value="site:${s}">今日案場：${esc(label({ type: 'site', site: s }))}</option>`).join('') +
    '<option value="custom">其他地點</option>';
  const isDef = dOrg.type === 'custom' && r.origin.type === 'custom' && r.origin.name === dOrg.name && (r.origin.addr || '') === (dOrg.addr || '');
  const ov = isDef ? 'default' : r.origin.type === 'site' ? 'site:' + r.origin.site : r.origin.type === 'office' ? 'office:' + r.origin.office : 'custom';
  const addrLine = p => p.type === 'office' && o[p.office] ? `<div class="dr-hint">${esc(o[p.office].addr)}</div>` : '';
  const customIns = (p, key) => `<input data-${key}-name placeholder="地點簡稱（印在報表上），例如 GBG宜蘭利澤" value="${esc(p.name)}"><input data-${key}-addr placeholder="地址（選填）" value="${esc(p.addr)}">`;
  let h = `<div class="dr-stop dr-origin"><div class="dr-stop-h"><span>起點</span></div><select data-origin>${opts}</select>${addrLine(r.origin)}${isDef ? `<div class="dr-hint">${esc(dOrg.addr)}</div>` : r.origin.type === 'custom' ? customIns(r.origin, 'origin') : ''}</div>`;
  r.stops.forEach((st, i) => {
    const mn = (r.mins || [])[i];
    h += `<div class="dr-leg">這段 <input type="number" min="0" step="0.1" inputmode="decimal" data-leg="${i}" value="${esc(r.legs[i])}"> 公里${mn != null && r.legs[i] !== '' ? `<span class="dr-auto-tag">自動・約 ${mn} 分鐘</span>` : ''}</div>`;
    h += `<div class="dr-stop"><div class="dr-stop-h"><span>目的地 ${i + 1}</span><span>
      <button type="button" class="btn btn-ghost btn-sm" data-up="${i}" ${i === 0 ? 'disabled' : ''}>上移</button>
      <button type="button" class="btn btn-ghost btn-sm" data-down="${i}" ${i === r.stops.length - 1 ? 'disabled' : ''}>下移</button>
      <button type="button" class="btn btn-danger btn-sm" data-del="${i}">移除</button></span></div>
      ${st.type === 'custom' ? `<input data-stop-name="${i}" placeholder="地點簡稱（印在報表上）" value="${esc(st.name)}"><input data-stop-addr="${i}" placeholder="地址（選填）" value="${esc(st.addr)}">` : `<div>${esc(label(st))}</div>${addrLine(st)}`}</div>`;
  });
  if (!r.stops.length) h += '<div class="dr-hint" style="margin-bottom:10px">尚未加入目的地，請用下方按鈕加入。</div>';
  $('drRoute').innerHTML = h;
  const sel = $('drRoute').querySelector('[data-origin]');
  if ([...sel.options].some(x => x.value === ov)) sel.value = ov; else { route.origin = userOrigin(editing ? editing.uid : me.uid); sel.value = route.origin.type === 'site' ? 'site:' + route.origin.site : 'office:' + route.origin.office; }
  calcFuel();
}
function bindRoute() {
  const box = $('drRoute');
  box.addEventListener('change', e => {
    if (e.target.dataset.origin === undefined) return;
    const v = e.target.value;
    route.origin = v === 'default' ? userOrigin(editing ? editing.uid : me.uid) : v.startsWith('office:') ? { type: 'office', office: v.slice(7) } : v === 'custom' ? { type: 'custom', name: '', addr: '' } : { type: 'site', site: v.slice(5) };
    renderRoute();
  });
  box.addEventListener('input', e => {
    const d = e.target.dataset;
    if (d.leg !== undefined) { route.legs[+d.leg] = e.target.value; (route.mins = route.mins || [])[+d.leg] = null; const t = e.target.parentElement.querySelector('.dr-auto-tag'); if (t) t.remove(); calcFuel(); }
    if (d.originName !== undefined) route.origin.name = e.target.value;
    if (d.originAddr !== undefined) route.origin.addr = e.target.value;
    if (d.stopName !== undefined) route.stops[+d.stopName].name = e.target.value;
    if (d.stopAddr !== undefined) route.stops[+d.stopAddr].addr = e.target.value;
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const s = route.stops, l = route.legs; let i;
    const sw = (a, c) => { [s[a], s[c]] = [s[c], s[a]]; l[a] = ''; l[c] = ''; };
    if (b.dataset.up !== undefined) { i = +b.dataset.up; sw(i, i - 1); if (i + 1 < l.length) l[i + 1] = ''; }
    else if (b.dataset.down !== undefined) { i = +b.dataset.down; sw(i, i + 1); if (i + 2 < l.length) l[i + 2] = ''; }
    else if (b.dataset.del !== undefined) { i = +b.dataset.del; s.splice(i, 1); l.splice(i, 1); (route.mins = route.mins || []).splice(i, 1); if (i < l.length) l[i] = ''; }
    else return;
    route.mins = (route.mins || []).slice(0, l.length);
    l.forEach((v, k) => { if (v === '') route.mins[k] = null; });
    renderRoute();
  });
}
const kmOf = r => (r && r.legs ? r.legs : []).reduce((a, b) => a + (parseFloat(b) || 0), 0);
const mileCfg = () => bufCfg(settings.mileBuf);
function calcFuel() {
  const c = claimKm(route.legs, $('drDate') ? $('drDate').value : today(), mileCfg());
  $('drKm').textContent = c.claim; $('drRate').textContent = rate(); $('drFuel').textContent = Math.round(c.claim * rate()).toLocaleString();
  const b = $('drKmBuf'); if (b) b.textContent = c.on ? `（已依里程規則加計：${mileShort()}）` : '';
}

// ── 自動計算公里（Google Routes API，結果快取於 distCache，同一路段只查一次） ──
function addrOf(p) {
  if (!p) return '';
  if (p.type === 'office') { const o = offices()[p.office]; return o ? o.addr : ''; }
  if (p.type === 'site') { const x = master.sites[p.site]; return (x && x.addr) || ''; }
  return p.addr || '';
}
const BAD_ADDR = /國外|一帶|園區$/;
async function legKey(from, to) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${from}→${to}`));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function googleLeg(from, to) {
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': gmapsKey(), 'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration' },
    body: JSON.stringify({ origin: { address: from }, destination: { address: to }, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', languageCode: 'zh-TW', regionCode: 'TW' }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((j.error && j.error.message) || `HTTP ${res.status}`);
  const rt = j.routes && j.routes[0];
  if (!rt || rt.distanceMeters == null) throw new Error('Google 找不到這兩點之間的路線');
  return { km: round1(rt.distanceMeters / 1000), min: Math.round(parseInt(rt.duration || '0', 10) / 60) };
}
async function autoKm() {
  const msg = $('drAutoMsg'), btn = $('drAutoKm');
  if (!route.stops.length) { msg.textContent = '請先加入目的地'; return; }
  if (!gmapsKey()) { msg.textContent = '尚未設定 Google 金鑰（管理頁 → 日報成員設定），請先手動輸入公里數'; return; }
  const pts = [route.origin, ...route.stops];
  route.mins = route.mins || [];
  const todo = route.stops.map((_, i) => i).filter(i => route.legs[i] === '' || route.legs[i] == null);
  if (!todo.length) { msg.textContent = '每段都已有公里數；要重算請先清空該段'; return; }
  btn.disabled = true; msg.textContent = '計算中…';
  const fails = []; let hit = 0, call = 0;
  for (const i of todo) {
    const from = addrOf(pts[i]), to = addrOf(pts[i + 1]), nm2 = `${label(pts[i])} → ${label(pts[i + 1])}`;
    if (!from || !to) { fails.push(`${nm2}：缺少地址`); continue; }
    if (BAD_ADDR.test(from) || BAD_ADDR.test(to)) { fails.push(`${nm2}：地址不夠精確`); continue; }
    try {
      const key = await legKey(from, to);
      const c = (await get(ref(db, `distCache/${key}`))).val();
      let v = c;
      if (c) hit++;
      else { v = await googleLeg(from, to); call++; await set(ref(db, `distCache/${key}`), { from, to, km: v.km, min: v.min, at: new Date().toISOString() }); }
      route.legs[i] = String(v.km); route.mins[i] = v.min;
    } catch (e) { fails.push(`${nm2}：${e.message}`); }
  }
  btn.disabled = false;
  renderRoute();
  const allAuto = route.stops.every((_, i) => route.legs[i] !== '' && route.mins[i] != null);
  if (allAuto) { const h = route.mins.reduce((a, m) => a + (m || 0), 0) / 60; $('drTravel').value = Math.max(0.5, Math.round(h * 2) / 2); }
  msg.textContent = (fails.length ? '以下路段請手動輸入：' + fails.join('；') + '。' : '計算完成。') +
    `（沿用紀錄 ${hit} 段、查詢 Google ${call} 段${allAuto ? '，已帶入交通時間' : ''}）`;
}

function renderItems() {
  while (meta.length < items.length) meta.push({ st: 'done' });
  $('drItems').innerHTML = items.map((t, i) => {
    const m2 = meta[i], open = m2.st === 'open', closed = !!m2.closedAt;
    return `<li class="${open ? 'dr-open' : ''}"><input data-item="${i}" value="${esc(t)}">
      <button type="button" class="dr-chip ${open ? (closed ? 'closed' : 'open') : ''}" data-item-st="${i}">${open ? (closed ? '已結案' : '待追蹤') : '完成'}</button>
      ${items.length > 1 ? `<button type="button" class="btn btn-danger btn-sm" data-item-del="${i}">刪除</button>` : ''}
      ${open && !closed ? `<label class="dr-due">預計完成 <input type="date" data-item-due="${i}" value="${esc(m2.due || '')}"></label>` : ''}</li>`;
  }).join('');
}
function renderExps() {
  $('drExps').innerHTML = exps.map((x, i) => `<div class="dr-exp"><select data-exp-cat="${i}"><option value="">類別</option>${EXP_CATS.map(c => `<option ${x.cat === c ? 'selected' : ''}>${c}</option>`).join('')}</select><input type="number" min="0" step="1" inputmode="numeric" placeholder="金額" data-exp-amt="${i}" value="${esc(x.amt)}"><input placeholder="說明（選填）" data-exp-note="${i}" value="${esc(x.note)}"><button type="button" class="btn btn-danger btn-sm" data-exp-del="${i}">刪除</button></div>`).join('');
}

function resetForm() {
  if (!me || !$('drDate')) return;
  editing = null; editingEbo = null; formSeq++;
  $('drDate').value = today(); $('drUser').value = me.name || me.email;
  $('drStart').value = '09:00'; $('drEnd').value = '18:00'; $('drTravel').value = '0';
  $('drOvernight').checked = false; $('drDrive').checked = false; $('drRouteBox').hidden = true;
  $('drContact').value = ''; contactAuto = true; prodAuto = true;
  route = newRoute(); items = ['']; meta = [{ st: 'done' }]; exps = [];
  refreshSelects({ cust: '', site: '', prod: '' });
  $('drErr').textContent = ''; $('drSubmit').textContent = '送出日報'; $('drFormTitle').textContent = '📝 填寫工作日報';
  setMode(false);
  renderItems(); renderExps(); showHours();
}
function setMode(off) {
  officeMode = !!off;
  document.querySelectorAll('.dr-mode-btn').forEach(b => b.classList.toggle('on', (b.dataset.mode === 'office') === officeMode));
  $('drSecCase').hidden = officeMode; $('drSecFuel').hidden = officeMode; $('drSecOffice').hidden = !officeMode;
  $('drItemsLabel').textContent = officeMode ? '處理事項（選填）' : '處理事項 *';
  const sel = $('drOfficeSel'), o = offices();
  if (sel) { const cur = sel.value; sel.innerHTML = Object.entries(o).map(([k, x]) => `<option value="${k}">${esc(x.name)}</option>`).join(''); sel.value = cur && o[cur] ? cur : userOffice(editing ? editing.uid : me.uid); }
  if (officeMode) { $('drDrive').checked = false; $('drRouteBox').hidden = true; }
  renderSiteOpen();
}
// 由總覽頁開始填寫：可指定日期與內勤
export function startReport(opt = {}) {
  window.switchTab('report', document.querySelector('.nav-tab[data-tab="report"]'));
  resetForm();
  if (opt.date) { $('drDate').value = opt.date; watchMonth(ym(opt.date)); }
  if (opt.office) setMode(true);
  $('drForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function validate() {
  if (!$('drDate').value) return '請選日期';
  if (leaveOf(editing ? editing.uid : me.uid, $('drDate').value)) return '這天已登記休假；若當天有上班，請先到「🗓 差勤」取消假單，或刪除下方的休假紀錄';
  if (officeMode) {
    const h0 = hours(); if (h0 == null) return '請填工作時間'; if (h0 <= 0) return '結束時間早於開始時間；若做到隔天，請勾選「結束於隔日」'; if (h0 >= 24) return '勾了「結束於隔日」，結束時間要早於開始時間（例如 22:00～06:00）；當天就下班請取消勾選';
    return validateExps();
  }
  if (!$('drCust').value) return '請選客戶';
  if (!$('drSite').value) return '請選案場';
  if (!$('drProd').value) return '請選產品';
  const h = hours(); if (h == null) return '請填工作時間'; if (h <= 0) return '結束時間早於開始時間；若做到隔天，請勾選「結束於隔日」'; if (h >= 24) return '勾了「結束於隔日」，結束時間要早於開始時間（例如 22:00～06:00）；當天就下班請取消勾選';
  if (!items.some(t => t.trim())) return '處理事項至少填一條';
  if ($('drDrive').checked) {
    if (route.origin.type === 'custom' && !String(route.origin.name || '').trim()) return '請填起點的地點簡稱';
    if (!route.stops.length) return '自行開車請至少加入一個目的地';
    for (let i = 0; i < route.stops.length; i++) {
      if (route.stops[i].type === 'custom' && !String(route.stops[i].name || '').trim()) return `目的地 ${i + 1} 請填地點簡稱`;
      const n = parseFloat(route.legs[i]); if (isNaN(n) || n < 0) return `第 ${i + 1} 段請填公里數`;
    }
  }
  return validateExps();
}
function validateExps() {
  for (let j = 0; j < exps.length; j++) {
    const x = exps[j]; if (x.amt === '' && x.note === '' && !x.cat) continue;
    if (!x.cat) return `雜項支出第 ${j + 1} 筆請選類別`;
    if (isNaN(parseFloat(x.amt))) return `雜項支出第 ${j + 1} 筆請填金額`;
  }
  return '';
}

async function submit() {
  const m = validate(); $('drErr').textContent = m; if (m) return;
  { const h = hours(); if (h > 16 && !confirm(`這筆工作時數 ${round1(h)} 小時，超過 16 小時。\n請確認上下班時間與「結束於隔日」是否正確，確定要送出嗎？`)) return; }   // v2.12.8
  const now = new Date().toISOString(), date = $('drDate').value, month = ym(date);
  const drive = !officeMode && $('drDrive').checked;
  const rec = {
    uid: editing ? editing.uid : me.uid, date, kind: officeMode ? 'office' : 'field',
    cust: officeMode ? '' : $('drCust').value, site: officeMode ? '' : $('drSite').value, prod: officeMode ? '' : $('drProd').value,
    contact: officeMode ? '' : $('drContact').value.trim(),
    start: $('drStart').value, end: $('drEnd').value, overnight: $('drOvernight').checked, travel: parseFloat($('drTravel').value) || 0,
    drive, route: drive ? JSON.parse(JSON.stringify(route)) : null,
    items: items.map(x => x.trim()).filter(Boolean),
    itemMeta: items.map((x, i) => [x.trim(), meta[i] || { st: 'done' }]).filter(([x]) => x).map(([, m2]) => {
      const o = { st: m2.st === 'open' ? 'open' : 'done' };
      if (o.st === 'open') { if (m2.due) o.due = m2.due; if (m2.closedAt) { o.closedAt = m2.closedAt; o.closedBy = m2.closedBy || ''; if (m2.closeNote) o.closeNote = m2.closeNote; } }
      return o;
    }),
    exps: exps.filter(x => x.amt !== '' || x.note !== '' || x.cat).map(x => ({ cat: x.cat, amt: parseFloat(x.amt) || 0, note: x.note.trim() })),
    updatedAt: now, updatedBy: me.uid,
  };
  if (officeMode) rec.office = $('drOfficeSel').value || userOffice(rec.uid);
  const ebo = officeMode ? null : eboForm.collect(); if (ebo) rec.ebo = ebo;
  const eboLabel = formSiteLabel(), oldRec = editing ? ((monthData[editing.month] || {})[editing.id] || null) : null;
  const oldLabel = oldRec && oldRec.site ? `${nm('customers', oldRec.cust)}／${nm('sites', oldRec.site)}` : '';
  if (drive) rec.route.legs = rec.route.legs.map(x => parseFloat(x) || 0);
  $('drSubmit').disabled = true;
  try {
    let rid;
    if (editing) {
      rid = editing.id;
      const old = (monthData[editing.month] || {})[editing.id] || {};
      rec.createdAt = old.createdAt || now;
      if (editing.month !== month) {
        await set(ref(db, `reports/${month}/${editing.id}`), rec);
        await remove(ref(db, `reports/${editing.month}/${editing.id}`));
      } else await set(ref(db, `reports/${month}/${editing.id}`), rec);
    } else {
      rec.createdAt = now;
      const nr = push(ref(db, `reports/${month}`)); rid = nr.key;
      await set(nr, rec);
      const p = !officeMode && master.products[rec.prod];
      if (p) await update(ref(db, `master/products/${rec.prod}`), { uses: (p.uses || 0) + 1 });
    }
    await syncTracking(rid, month, rec);
    try { await eboForm.apply(rec, eboLabel, month, rid, oldRec, oldLabel, userName(rec.uid)); } catch (e) { toast('EBO 進度更新失敗：' + (e.message || e)); }
    if (rec.contact && rec.site) await update(ref(db, `master/sites/${rec.site}`), { lastContact: rec.contact });
    const st = rec.site && master.sites[rec.site];
    if (st && !st.prod && rec.prod) await update(ref(db, `master/sites/${rec.site}`), { prod: rec.prod });
    watchMonth(month);
    showLine(rec);
    resetForm();
  } catch (e) { $('drErr').textContent = '儲存失敗：' + (e.message || e); }
  finally { $('drSubmit').disabled = false; }
}

// 處理事項加註狀態：待追蹤事項後加「（待追蹤，預計 10/05）」
function itemLabel(r, i) {
  const m2 = (r.itemMeta || [])[i], x = (r.items || [])[i];
  if (!m2 || m2.st !== 'open') return x;
  return `${x}（${m2.closedAt ? '已結案' : '待追蹤'}${m2.due && !m2.closedAt ? '，預計 ' + m2.due.slice(5).replace('-', '/') : ''}）`;
}
function lineText(r) {
  const sum = (r.exps || []).reduce((a, x) => a + (parseFloat(x.amt) || 0), 0);
  const notes = (r.exps || []).map(x => `${x.cat || x.note || '其他'}${x.cat && x.note ? '(' + x.note + ')' : ''} ${x.amt}`);
  return `日期：${r.date.replace(/-/g, '/')}\n人員：${userName(r.uid)}\n客戶：${custName(r)}\n案場：${siteName(r)}\n產品：${prodName(r)}\n` +
    `工作時間：${r.start}~${r.end}${r.overnight ? '（隔日）' : ''}\n交通時間：${r.travel || 0}h\n處理事項：\n` +
    ((r.items || []).length ? (r.items || []).map((x, i) => `${i + 1}. ${itemLabel(r, i)}`).join('\n') : '（無）') + `\n支出：${sum}${notes.length ? '（' + notes.join('、') + '）' : ''}`;
}
function scopeOf(prodName) {
  if (/FMX/i.test(prodName || '')) return '半導體';
  if (/海辰|中和|kWh/i.test(prodName || '')) return '能源';
  return '其他';
}
function gformUrl(r) {
  const prod = r.prod ? nm('products', r.prod) : '';
  const items = r.items || [];
  const q = new URLSearchParams({ usp: 'pp_url' });
  q.set(GFORM.date, r.date);
  const who = users[r.uid] && users[r.uid].formName;
  if (who) q.set(GFORM.who, who);
  q.set(GFORM.scope, scopeOf(prod));
  q.set(GFORM.place, `${nm('customers', r.cust)}_${nm('sites', r.site)}`);
  if (prod) q.set(GFORM.equip, prod);
  q.set(GFORM.problem, items.map((x, i) => itemLabel(r, i)).join('；'));
  q.set(GFORM.work, items.map((x, i) => `${i + 1}. ${itemLabel(r, i)}`).join('\n'));
  const dues = items.map((x, i) => [i, (r.itemMeta || [])[i]]).filter(([, m2]) => m2 && m2.st === 'open' && !m2.closedAt)
    .map(([i, m2]) => `第${i + 1}項 ${m2.due ? m2.due.replace(/-/g, '/') : '未定'}`);
  if (dues.length) q.set(GFORM.due, dues.join('；'));
  return `${GFORM.url}?${q.toString()}`;
}
function showLine(r) {
  $('drLineText').textContent = lineText(r);
  const a = $('drGform');
  a.href = gformUrl(r);
  a.style.display = r.uid === me.uid && !isOfficeR(r) ? '' : 'none';
  $('drLineModal').classList.add('open');
}

function copyLine() {
  const txt = $('drLineText').textContent;
  const done = () => toast('已複製');
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, fb); else fb();
  function fb() { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); done(); } catch { toast('請手動選取文字複製'); } ta.remove(); }
}

function loadForEdit(month, id) {
  const r = (monthData[month] || {})[id]; if (!r) return;
  editing = { month, id, uid: r.uid }; editingEbo = r.ebo || null; formSeq++;
  window.switchTab('report', document.querySelector('.nav-tab[data-tab="report"]'));
  $('drDate').value = r.date; $('drUser').value = userName(r.uid);
  setMode(isOfficeR(r)); if (isOfficeR(r) && r.office) $('drOfficeSel').value = r.office;
  refreshSelects({ cust: r.cust, site: r.site, prod: r.prod });
  $('drContact').value = r.contact || ''; contactAuto = !r.contact; prodAuto = false;
  $('drStart').value = r.start; $('drEnd').value = r.end; $('drOvernight').checked = !!r.overnight; $('drTravel').value = r.travel || 0;
  $('drDrive').checked = !!r.drive; $('drRouteBox').hidden = !r.drive;
  route = r.drive && r.route ? JSON.parse(JSON.stringify({ stops: [], legs: [], ...r.route })) : newRoute();
  route.legs = (route.legs || []).map(String);
  route.mins = route.stops.map((_, i) => { const v = (route.mins || {})[i]; return v == null ? null : v; });
  items = (r.items || []).slice(); if (!items.length) items = [''];
  meta = items.map((_, i) => ({ st: 'done', ...((r.itemMeta || [])[i] || {}) }));
  exps = (r.exps || []).map(x => ({ cat: x.cat || (x.note ? '其他' : ''), amt: String(x.amt), note: x.note || '' }));
  renderItems(); renderExps(); showHours(); if (r.drive) renderRoute(); syncEbo(true);
  $('drSubmit').textContent = '儲存修改'; $('drFormTitle').textContent = '✏️ 修改工作日報';
  $('drForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ═════════════ 待追蹤事項 ═════════════
// tracking/{reportId_index}：{ uid, month, rid, idx, text, cust, site, date, due, closedAt, closedBy, closeNote }
async function clearTracking(rid) {
  const ups = {};
  Object.keys(tracking).forEach(k => { if (tracking[k].rid === rid) ups[k] = null; });
  if (Object.keys(ups).length) await update(ref(db, 'tracking'), ups);
}
async function syncTracking(rid, month, rec) {
  const ups = {};
  Object.keys(tracking).forEach(k => { if (tracking[k].rid === rid) ups[k] = null; });
  (rec.itemMeta || []).forEach((m2, i) => {
    if (m2.st !== 'open') return;
    const t = { uid: rec.uid, month, rid, idx: i, text: rec.items[i], cust: rec.cust, site: rec.site, date: rec.date, due: m2.due || '' };
    if (isOfficeR(rec)) { t.kind = 'office'; t.office = rec.office; }
    if (m2.closedAt) Object.assign(t, { closedAt: m2.closedAt, closedBy: m2.closedBy || '', closeNote: m2.closeNote || '' });
    // 保留既有的進度紀錄：同一筆日報、相同事項文字者沿用
    const old = tracking[`${rid}_${i}`] && tracking[`${rid}_${i}`].text === t.text ? tracking[`${rid}_${i}`] : Object.values(tracking).find(x => x.rid === rid && x.text === t.text);
    if (old && old.notes) t.notes = old.notes;
    ups[`${rid}_${i}`] = t;
  });
  if (Object.keys(ups).length) await update(ref(db, 'tracking'), ups);
}
const daysSince = d => Math.max(0, Math.floor((new Date(today()) - new Date(d)) / 86400000));
const canEdit = t => isMgr() || t.uid === me.uid;
async function setClosed(key, close) {
  const t = tracking[key]; if (!t || !canEdit(t)) return;
  let note = '';
  if (close) { note = prompt(`結案：${t.text}\n可填寫結案說明（選填）`, ''); if (note === null) return; }
  const now = new Date().toISOString();
  const patch = close ? { closedAt: now, closedBy: me.uid, closeNote: note.trim() } : { closedAt: null, closedBy: null, closeNote: null };
  try {
    await update(ref(db, `tracking/${key}`), patch);
    await update(ref(db, `reports/${t.month}/${t.rid}/itemMeta/${t.idx}`), patch);
    toast(close ? '已結案' : '已重新開啟');
  } catch (e) { toast('更新失敗：' + e.message); }
}
async function addNote(key, date) {
  const t = tracking[key]; if (!t || !canEdit(t)) return;
  const text = prompt(`更新進度：${t.text}\n請簡述這次的進展（例如：料件已到，預計 10/6 更換）`, '');
  if (text === null || !text.trim()) return;
  try { await set(push(ref(db, `tracking/${key}/notes`)), { date: date || today(), text: text.trim(), by: me.uid, at: new Date().toISOString() }); toast('已更新進度'); }
  catch (e) { toast('更新失敗：' + e.message); }
}
const notesOf = t => Object.values(t.notes || {}).sort((a, b) => a.date.localeCompare(b.date) || (a.at || '').localeCompare(b.at || ''));
function renderSiteOpen() {
  const box = $('drSiteOpen'); if (!box || !me) return;
  syncEbo();
  const sid = officeMode ? '__none__' : $('drSite').value;
  const list = Object.entries(tracking).filter(([, t]) => t.site === sid && !t.closedAt && canEdit(t) && !(editing && t.rid === editing.id));
  box.innerHTML = list.length ? `<div class="dr-siteopen"><b>此案場尚有 ${list.length} 件待追蹤</b>` + list.map(([k, t]) =>
    `<div class="dr-siteopen-row"><span>${esc(t.text)}<span class="dr-hint">　${esc(userName(t.uid))}・${esc(t.date.slice(5).replace('-', '/'))} 起・${daysSince(t.date)} 天</span></span><span style="display:flex;gap:4px"><button type="button" class="btn btn-ghost btn-sm" data-note="${k}">更新進度</button><button type="button" class="btn btn-ghost btn-sm" data-close="${k}">結案</button></span></div>`).join('') + '</div>' : '';
}
// v2.7：EBO 案場顯示機台進度區塊
const formSiteLabel = () => (!officeMode && $('drCust') && $('drSite').value) ? `${nm('customers', $('drCust').value)}／${nm('sites', $('drSite').value)}` : '';
function syncEbo(force) { if ($('drEbo')) eboForm.render(formSiteLabel(), editingEbo, String(formSeq), force); }
function renderTrack() {
  const out = $('drTrackOut'); if (!out || !me) return;
  const u = isMgr() ? $('drTrackUser').value : me.uid, mode = $('drTrackMode').value;
  let list = Object.entries(tracking).filter(([, t]) => (!u || t.uid === u) && (mode === 'open' ? !t.closedAt : !!t.closedAt));
  const openAll = Object.values(tracking).filter(t => !t.closedAt && (!u || t.uid === u));
  const overdue = openAll.filter(t => t.due && t.due < today()).length, aged = openAll.filter(t => daysSince(t.date) > 7).length;
  $('drTrackStat').innerHTML = `<div class="dr-stats"><div><b>${openAll.length}</b><span>未結案</span></div><div class="${aged ? 'warn' : ''}"><b>${aged}</b><span>超過 7 天</span></div><div class="${overdue ? 'warn' : ''}"><b>${overdue}</b><span>已逾預計完成日</span></div></div>`;
  if (!list.length) { out.innerHTML = `<div class="empty-state"><div class="icon">📌</div>${mode === 'open' ? '沒有未結案的待追蹤事項' : '沒有已結案的紀錄'}</div>`; return; }
  const groups = {};
  list.forEach(([k, t]) => { const g = `${custName(t)}／${siteName(t)}`; (groups[g] = groups[g] || []).push([k, t]); });
  const order = Object.keys(groups).sort((a, b) => Math.max(...groups[b].map(([, t]) => daysSince(t.date))) - Math.max(...groups[a].map(([, t]) => daysSince(t.date))));
  out.innerHTML = order.map(g => `<div class="dr-sec">${esc(g)}（${groups[g].length}）</div>` + groups[g]
    .sort((a, b) => a[1].date.localeCompare(b[1].date))
    .map(([k, t]) => {
      const d = daysSince(t.date), od = t.due && t.due < today() && !t.closedAt;
      return `<div class="dr-card ${od ? 'dr-overdue' : ''}"><div class="dr-card-h"><b>${esc(t.text)}</b><span class="dr-tag">${esc(userName(t.uid))}</span></div>
        <div class="dr-hint">${esc(t.date.replace(/-/g, '/'))} 起${t.closedAt ? `・${esc(new Date(t.closedAt).toLocaleDateString('zh-TW'))} 結案（${esc(userName(t.closedBy))}）` : `・已 ${d} 天`}${t.due ? `・預計完成 ${esc(t.due.replace(/-/g, '/'))}${od ? '（已逾期）' : ''}` : ''}</div>
        ${notesOf(t).length ? `<div class="dr-notes">${notesOf(t).map(n => `<div><span>${esc(n.date.slice(5).replace('-', '/'))}</span>${esc(n.text)}</div>`).join('')}</div>` : ''}
        ${t.closeNote ? `<div class="dr-hint">結案說明：${esc(t.closeNote)}</div>` : ''}
        ${canEdit(t) ? `<div class="dr-actions">${t.closedAt ? `<button class="btn btn-ghost btn-sm" data-reopen="${k}">重新開啟</button>` : `<button class="btn btn-ghost btn-sm" data-note="${k}">更新進度</button><button class="btn btn-primary btn-sm" data-close="${k}">結案</button>`}</div>` : ''}</div>`;
    }).join('')).join('');
}

// ═════════════ 休假登記 ═════════════
function renderLeave() {
  const box = $('drLeaveList'); if (!box || !me) return;
  const sel = $('drLeaveUser');
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = members().map(([uid, u]) => `<option value="${uid}">${esc(u.name)}</option>`).join('');
    sel.value = cur && users[cur] ? cur : me.uid;
    $('drLeaveUserBox').hidden = !isMgr();
  }
  const since = addDays(today(), -60);
  const list = Object.entries(leaves).filter(([, l]) => (isMgr() || l.uid === me.uid) && l.to >= since).sort((a, b) => b[1].from.localeCompare(a[1].from));
  if (!list.length) { box.innerHTML = '<div class="dr-hint">近期沒有休假紀錄</div>'; return; }
  box.innerHTML = list.map(([k, l]) => {
    let n = 0; for (let d = l.from; d <= l.to && n < 400; d = addDays(d, 1)) if (isWorkday(d)) n++;
    const can = isMgr() || l.uid === me.uid;
    return `<div class="dr-leave-row"><span><b>${esc(userName(l.uid))}</b>　${esc(mdw(l.from))}${l.to !== l.from ? ' ～ ' + esc(mdw(l.to)) : ''}<span class="dr-hint">　工作日 ${n} 天${l.note ? '・' + esc(l.note) : ''}</span></span>${can ? `<button type="button" class="btn btn-ghost btn-sm" data-leave-del="${k}">刪除</button>` : ''}</div>`;
  }).join('');
}
async function addLeave() {
  const from = $('drLeaveFrom').value, to = $('drLeaveTo').value || from;
  const uid = isMgr() ? ($('drLeaveUser').value || me.uid) : me.uid;
  if (!from) { toast('請選擇起始日'); return; }
  if (from > to) { toast('起始日不能晚於結束日'); return; }
  if (to >= '2027-01-01') { toast('2027 年起的假請到「🗓 差勤」頁籤申請；這裡只保留 2026 年以前的休假登記'); return; }   // v2.12
  const overlap = Object.values(leaves).find(l => l.uid === uid && !(to < l.from || from > l.to));
  if (overlap) { toast(`與已登記的休假 ${overlap.from}～${overlap.to} 重疊`); return; }
  const had = []; for (let d = from; d <= to && had.length < 400; d = addDays(d, 1)) if (Object.values(monthData[ym(d)] || {}).some(r => r.uid === uid && r.date === d)) had.push(d);
  if (had.length && !confirm(`${had.map(mdw).join('、')} 已有日報，仍要登記休假嗎？\n（日報不會被刪除）`)) return;
  try {
    await set(push(ref(db, 'leave')), { uid, from, to, note: $('drLeaveNote').value.trim(), by: me.uid, at: new Date().toISOString() });
    $('drLeaveFrom').value = ''; $('drLeaveTo').value = ''; $('drLeaveNote').value = '';
    toast('已登記休假');
  } catch (e) { toast('登記失敗：' + e.message); }
}
async function delLeave(k) {
  if (leaves[k] && leaves[k].att) { toast('這筆由差勤系統同步，請到「🗓 差勤」頁籤取消假單'); return; }   // v2.12
  const l = leaves[k]; if (!l || !confirm(`刪除 ${userName(l.uid)} ${l.from}～${l.to} 的休假登記？`)) return;
  try { await remove(ref(db, `leave/${k}`)); toast('已刪除'); } catch (e) { toast('刪除失敗：' + e.message); }
}

// ═════════════ 日報紀錄 ═════════════
function renderList() {
  const out = $('drList'); if (!out || !me) return;
  const m = $('drListMonth').value, u = $('drListUser').value;
  if (!monthData[m]) { out.innerHTML = '<div class="empty-state"><div class="icon">⏳</div>載入中...</div>'; return; }
  const rs = Object.entries(monthData[m]).filter(([, r]) => isMgr() ? (!u || r.uid === u) : r.uid === me.uid)
    .sort((a, b) => b[1].date.localeCompare(a[1].date) || (b[1].start || '').localeCompare(a[1].start || ''));
  if (!rs.length) { out.innerHTML = '<div class="empty-state"><div class="icon">📝</div>這個月份還沒有日報</div>'; return; }
  out.innerHTML = rs.map(([id, r]) => {
    const mine = r.uid === me.uid, km = r.drive ? round1(kmOf(r.route)) : 0;
    return `<div class="dr-card"><div class="dr-card-h"><b>${esc(r.date.replace(/-/g, '/'))}　${esc(custName(r))}／${esc(siteName(r))}</b><span class="dr-tag">${esc(userName(r.uid))}</span></div>
      <div class="dr-hint">${esc(prodName(r))}　${esc(r.start)}~${esc(r.end)}${r.overnight ? '（隔日）' : ''}${r.contact ? '　拜訪：' + esc(r.contact) : ''}${r.drive ? `　${km} km` : ''}</div>
      <ol class="dr-ol">${(r.items || []).map((x, i) => { const m2 = (r.itemMeta || [])[i]; return `<li>${esc(x)}${m2 && m2.st === 'open' ? ` <span class="dr-chip ${m2.closedAt ? 'closed' : 'open'}">${m2.closedAt ? '已結案' : '待追蹤'}</span>` : ''}</li>`; }).join('')}</ol>
      <div class="dr-hint">最後修改：${esc(new Date(r.updatedAt).toLocaleString('zh-TW'))}（${esc(userName(r.updatedBy))}）</div>
      <div class="dr-actions">
        ${mine ? `<button class="btn btn-ghost btn-sm" data-edit="${m}|${id}">修改</button>` : ''}
        <button class="btn btn-ghost btn-sm" data-copy="${m}|${id}">LINE 文字／公司日報表</button>
        ${!isOfficeR(r) && (mine || isMgr()) ? `<button class="btn btn-ghost btn-sm" data-sr="${m}|${id}">Service Report</button>` : ''}
        ${mine ? `<button class="btn btn-danger btn-sm" data-rm="${m}|${id}">刪除</button>` : ''}
      </div></div>`;
  }).join('');
}
async function listClick(e) {
  const b = e.target.closest('button'); if (!b) return;
  const [m, id] = (b.dataset.edit || b.dataset.copy || b.dataset.rm || b.dataset.sr || '').split('|');
  if (b.dataset.edit) loadForEdit(m, id);
  if (b.dataset.copy) showLine(monthData[m][id]);
  if (b.dataset.sr) { const [m2, id2] = b.dataset.sr.split('|'); openSR(m2, id2); }
  if (b.dataset.rm && confirm('確定刪除這筆日報？\n（此日報的待追蹤事項也會一併移除）')) { try { await clearTracking(id); await remove(ref(db, `reports/${m}/${id}`)); toast('已刪除'); } catch (er) { toast('刪除失敗：' + er.message); } }
}

// ═════════════ 油資報表 ═════════════
// ── 油資報表期間：依月份或自訂日期區間 ──
function monthEnd(m) { const d = new Date(+m.slice(0, 4), +m.slice(5, 7), 0); return `${m}-${String(d.getDate()).padStart(2, '0')}`; }
function monthsBetween(from, to) {
  const out = []; let y = +from.slice(0, 4), mo = +from.slice(5, 7);
  const ey = +to.slice(0, 4), em = +to.slice(5, 7);
  while ((y < ey || (y === ey && mo <= em)) && out.length < 24) { out.push(`${y}-${String(mo).padStart(2, '0')}`); mo++; if (mo > 12) { mo = 1; y++; } }
  return out;
}
function fuelPeriod() { return period('Fuel'); }
const mileShort = () => { const c = mileCfg(); return `單程未滿 ${c.th} 公里加 ${c.s}、${c.th} 公里以上加 ${c.l}，每日合計後無條件進位`; };
const mileNote = () => { const c = mileCfg(); return `公里數＝路線距離＋每段單程緩衝（未滿 ${c.th} 公里加 ${c.s} 公里，${c.th} 公里以上加 ${c.l} 公里），每日合計後無條件進位；${c.from.replace(/-/g, '/')} 起適用`; };
function period(px) {
  if ($(`dr${px}Mode`).value !== 'range') {
    const m = $(`dr${px}Month`).value;
    return { ok: !!m, months: [m], from: m + '-01', to: monthEnd(m), key: m, sheet: `${m.replace('-', '')}出差紀錄`, file: m.replace('-', ''),
      title: `${m.slice(0, 4)}.${+m.slice(5, 7)}月份`, label: m };
  }
  const from = $(`dr${px}From`).value, to = $(`dr${px}To`).value;
  if (!from || !to) return { ok: false, err: '請選擇起始日與結束日' };
  if (from > to) return { ok: false, err: '起始日不能晚於結束日' };
  const months = monthsBetween(from, to);
  if (months.length > 12) return { ok: false, err: '日期區間最長 12 個月' };
  const f = from.replace(/-/g, ''), t = to.replace(/-/g, '');
  return { ok: true, months, from, to, key: `${from}_${to}`, sheet: `${f}-${t}出差紀錄`, file: `${f}-${t}`,
    title: `${from.replace(/-/g, '.')}～${to.slice(5).replace('-', '.')}`, label: `${from.replace(/-/g, '/')}～${to.replace(/-/g, '/')}` };
}
function dayRows(uid, pd) {
  if (typeof pd === 'string') pd = { months: [pd], from: pd + '-01', to: monthEnd(pd) };
  const rs = pd.months.flatMap(m => Object.values(monthData[m] || {})).filter(r => r.drive && r.uid === uid && r.route && r.date >= pd.from && r.date <= pd.to)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start || '').localeCompare(b.start || ''));
  const by = {}, order = [];
  rs.forEach(r => { if (!by[r.date]) { by[r.date] = []; order.push(r.date); } by[r.date].push(r); });
  const uj = (a, s) => a.filter((x, i) => x && a.indexOf(x) === i).join(s);
  return order.map(d => {
    const cs = by[d]; let chain = [];
    cs.forEach(r => { const pts = [r.route.origin, ...(r.route.stops || [])].map(p => label(p, true)); if (chain.length && chain[chain.length - 1] === pts[0]) pts.shift(); chain = chain.concat(pts); });
    return {
      date: d, company: uj(cs.map(r => nm('sites', r.site)), '/'), contact: uj(cs.map(r => r.contact), '/'),
      reason: cs.map(r => (r.items || []).join('/')).join('；'), route: chain.join('--'),
      ...(c => ({ km: c.claim, rawKm: c.raw, buf: c.buf, bufOn: c.on }))(dayClaim(cs, d, mileCfg())),
      legs: cs.flatMap(r => Object.values((r.route && r.route.legs) || {}).map(x => parseFloat(x) || 0)).filter(x => x > 0), updatedAt: cs.reduce((a, r) => r.updatedAt > a ? r.updatedAt : a, ''),
    };
  });
}
function renderFuel() {
  const out = $('drFuelOut'); if (!out || !me) return;
  const pd = fuelPeriod(), uid = $('drFuelUser').value || me.uid;
  if (!pd.ok) { $('drFuelWarn').innerHTML = ''; out.innerHTML = `<div class="empty-state"><div class="icon">📅</div>${esc(pd.err || '請選擇期間')}</div>`; return; }
  pd.months.forEach(watchMonth);
  if (pd.months.some(m => !monthData[m])) { out.innerHTML = '<div class="empty-state"><div class="icon">⏳</div>載入中...</div>'; return; }
  const rows = dayRows(uid, pd), key = `${uid}_${pd.key}`, exp = exportLog[key];
  const changed = exp ? rows.filter(r => r.updatedAt > exp).length : 0;
  $('drFuelWarn').innerHTML = changed ? `<div class="dr-warn">此報表已於 ${esc(new Date(exp).toLocaleString('zh-TW'))} 匯出過，之後有 ${changed} 天的日報被修改，已匯出的檔案數字可能不一致。</div>` : '';
  if (!rows.length) { out.innerHTML = `<div class="empty-state"><div class="icon">⛽</div>${esc(userName(uid))} 在 ${esc(pd.label)} 沒有自行開車的日報</div>`; return; }
  const tot = round1(rows.reduce((a, r) => a + r.km, 0));
  out.innerHTML = `<div style="overflow-x:auto"><table class="data-table"><thead><tr><th>日期</th><th>拜訪公司</th><th>拜訪人員</th><th>起點/終點</th><th style="text-align:right">公里</th><th style="text-align:right">油資</th></tr></thead><tbody>` +
    rows.map(r => `<tr><td>${esc((pd.months.length > 1 && r.date.slice(0, 4) !== pd.from.slice(0, 4) ? r.date.slice(0, 4) + '/' : '') + r.date.slice(5).replace('-', '/'))}</td><td>${esc(r.company)}</td><td>${esc(r.contact)}</td><td>${esc(r.route)}</td><td style="text-align:right">${r.km}</td><td style="text-align:right">${Math.round(r.km * rate()).toLocaleString()}</td></tr>`).join('') +
    `<tr class="dr-sum"><td colspan="4">合計 ${rows.length} 天</td><td style="text-align:right">${tot}</td><td style="text-align:right">NT$ ${Math.round(tot * rate()).toLocaleString()}</td></tr></tbody></table></div>
    <div class="dr-hint" style="margin-top:8px">${exp ? '上次匯出：' + esc(new Date(exp).toLocaleString('zh-TW')) : '尚未匯出'}</div>`;
}

function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = EXCELJS_URL; s.onload = res; s.onerror = () => rej(new Error('Excel 元件載入失敗')); document.head.appendChild(s); });
}
async function exportXlsx() {
  const pd = fuelPeriod(), uid = $('drFuelUser').value || me.uid;
  if (!pd.ok) { toast(pd.err || '請選擇期間'); return; }
  const rows = dayRows(uid, pd);
  if (!rows.length) { toast('這個期間沒有可匯出的資料'); return; }
  try { await loadExcelJS(); } catch (e) { toast(e.message); return; }
  const R = rate();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(pd.sheet, { pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.25, right: 0.25, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 } } });
  const F = '微软雅黑', thin = { style: 'thin' }, med = { style: 'medium' }, center = { horizontal: 'center', vertical: 'middle' };
  [13.375, 15.75, 14.5, 59.75, 45.625, 10.125, 8.25, 9.5, 8.25].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  for (let r = 1; r <= 4; r++) ws.getRow(r).height = 23.25;
  ws.getRow(5).height = 27;
  ws.mergeCells('A2:I4');
  Object.assign(ws.getCell('A2'), { value: `竑瑞科技 ${pd.title}出差記錄表`, font: { name: F, size: 22, bold: true }, alignment: center });
  const hr = ws.getRow(6); hr.height = 30;
  ['日期', '拜訪公司', '拜訪人員', '事由', '起點/終點', '行車公里數', '油費金額', '總額', '有無報告'].forEach((h, i) => {
    Object.assign(hr.getCell(i + 1), { value: h, font: { name: F, size: 10 }, alignment: center, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8EA9DB' } }, border: { top: med, bottom: thin, left: i === 0 ? med : thin, right: i === 8 ? med : thin } });
  });
  const n = Math.max(rows.length, 21), first = 7, last = first + n - 1;
  for (let k = 0; k < n; k++) {
    const row = ws.getRow(first + k), d = rows[k]; row.height = 30;
    const vals = d ? [new Date(Date.UTC(+d.date.slice(0, 4), +d.date.slice(5, 7) - 1, +d.date.slice(8, 10))), d.company, d.contact, d.reason, d.route, d.bufOn && d.legs.length ? { formula: `ROUNDUP(${d.legs.map(k => `${k}+${k < mileCfg().th ? mileCfg().s : mileCfg().l}`).join('+')},0)`, result: d.km } : d.km, R, { formula: `F${first + k}*G${first + k}` }, 'NA'] : Array(9).fill(null);
    vals.forEach((v, i) => {
      const c = row.getCell(i + 1);
      Object.assign(c, { value: v, font: { name: F, size: 10 }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: i === 3 || i === 4 }, border: { top: thin, bottom: thin, left: i === 0 ? med : thin, right: i === 8 ? med : thin } });
      if (i === 0) c.numFmt = 'm"月"d"日"';
    });
  }
  const tr = last + 1; ws.getRow(tr).height = 30;
  ws.mergeCells(`A${tr}:B${tr}`); ws.mergeCells(`C${tr}:I${tr}`);
  Object.assign(ws.getCell(`A${tr}`), { value: '總計', font: { name: F, size: 14 }, alignment: center });
  Object.assign(ws.getCell(`C${tr}`), { value: { formula: `SUM(H${first}:H${last})` }, font: { name: F, size: 14 }, alignment: center, numFmt: '"NT$"#,##0' });
  for (let ci = 1; ci <= 9; ci++) ws.getCell(tr, ci).border = { top: thin, bottom: med, left: ci === 1 ? med : thin, right: ci === 9 ? med : thin };
  const sr = tr + 1;
  [['A', '總經理：', 14, true], ['D', '部門主管：', 14, true], ['F', '申請人：', 12, false], ['G', userCname(uid), 12, false]].forEach(([c, v, sz, b]) => Object.assign(ws.getCell(c + sr), { value: v, font: { name: F, size: sz, bold: b }, alignment: { vertical: 'middle' } }));
  ['備註：', `1.每公里補助${R}元`, '2.每月31日前送到財務部'].forEach((t, i) => Object.assign(ws.getCell('A' + (sr + 1 + i)), { value: t, font: { name: F, size: 14 }, alignment: { vertical: 'middle' } }));
  for (let q = sr; q <= sr + 3; q++) ws.getRow(q).height = 26.25;
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${pd.file}_出差油資_${userName(uid)}.xlsx`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  try { await set(ref(db, `exportLog/${uid}_${pd.key}`), new Date().toISOString()); } catch {}
}

// ═════════════ 雜項支出報表 ═════════════
const catOf = x => EXP_CATS.includes(x.cat) ? x.cat : '其他';
function expenseData(pd, uidFilter) {
  const rs = pd.months.flatMap(m => Object.values(monthData[m] || {})).filter(r => (!uidFilter || r.uid === uidFilter) && r.date >= pd.from && r.date <= pd.to);
  const uids = [...new Set(rs.map(r => r.uid))].sort((a, b) => userName(a).localeCompare(userName(b), 'zh-Hant'));
  return uids.map(uid => {
    const lines = [];
    rs.filter(r => r.uid === uid).sort((a, b) => a.date.localeCompare(b.date) || (a.start || '').localeCompare(b.start || ''))
      .forEach(r => (r.exps || []).forEach(x => { if (parseFloat(x.amt)) lines.push({ date: r.date, cust: custName(r), site: siteName(r), cat: catOf(x), note: x.note || '', amt: parseFloat(x.amt) || 0 }); }));
    const byCat = Object.fromEntries(EXP_CATS.map(c => [c, 0]));
    lines.forEach(x => { byCat[x.cat] += x.amt; });
    return { uid, lines, byCat, expSum: lines.reduce((a, x) => a + x.amt, 0) };
  }).filter(p => p.lines.length);
}
function renderExpense() {
  const out = $('drExpOut'); if (!out || !me) return;
  const pd = period('Exp'), u = isMgr() ? $('drExpUser').value : me.uid;
  if (!pd.ok) { out.innerHTML = `<div class="empty-state"><div class="icon">📅</div>${esc(pd.err || '請選擇期間')}</div>`; return; }
  pd.months.forEach(watchMonth);
  if (pd.months.some(m => !monthData[m])) { out.innerHTML = '<div class="empty-state"><div class="icon">⏳</div>載入中...</div>'; return; }
  const ps = expenseData(pd, u);
  if (!ps.length) { out.innerHTML = `<div class="empty-state"><div class="icon">💰</div>${esc(pd.label)} 沒有雜項支出紀錄</div>`; return; }
  const n = v => v ? Math.round(v).toLocaleString() : '';
  const R = 'style="text-align:right"';
  const tot = c => ps.reduce((a, p) => a + p.byCat[c], 0), all = ps.reduce((a, p) => a + p.expSum, 0);
  let h = `<div style="overflow-x:auto"><table class="data-table"><thead><tr><th>人員</th>${EXP_CATS.map(c => `<th ${R}>${c}</th>`).join('')}<th ${R}>合計</th></tr></thead><tbody>` +
    ps.map(p => `<tr><td>${esc(userName(p.uid))}</td>${EXP_CATS.map(c => `<td ${R}>${n(p.byCat[c])}</td>`).join('')}<td ${R}>${n(p.expSum)}</td></tr>`).join('') +
    (ps.length > 1 ? `<tr class="dr-sum"><td>合計</td>${EXP_CATS.map(c => `<td ${R}>${n(tot(c))}</td>`).join('')}<td ${R}>NT$ ${n(all)}</td></tr>` : '') +
    `</tbody></table></div>`;
  ps.forEach(p => {
    h += `<div class="dr-sec">${esc(userName(p.uid))} 雜項支出明細</div><div style="overflow-x:auto"><table class="data-table"><thead><tr><th>日期</th><th>客戶／案場</th><th>類別</th><th>說明</th><th ${R}>金額</th></tr></thead><tbody>` +
      p.lines.map(x => `<tr><td>${esc(x.date.slice(5).replace('-', '/'))}</td><td>${esc(x.cust)}／${esc(x.site)}</td><td>${esc(x.cat)}</td><td>${esc(x.note)}</td><td ${R}>${n(x.amt)}</td></tr>`).join('') + '</tbody></table></div>';
  });
  out.innerHTML = h;
}
function sheetName(s, used) {
  let b = String(s).replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 31) || '人員', n = b, i = 2;
  while (used.has(n)) n = b.slice(0, 28) + '_' + (i++);
  used.add(n); return n;
}
async function exportExpense() {
  const pd = period('Exp'), u = isMgr() ? $('drExpUser').value : me.uid;
  if (!pd.ok) { toast(pd.err || '請選擇期間'); return; }
  const ps = expenseData(pd, u);
  if (!ps.length) { toast('這個期間沒有可匯出的資料'); return; }
  try { await loadExcelJS(); } catch (e) { toast(e.message); return; }
  const F = '微软雅黑', thin = { style: 'thin' }, box = { top: thin, bottom: thin, left: thin, right: thin };
  const head = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } }, money = '#,##0;-#,##0;"-"';
  const wb = new ExcelJS.Workbook(), used = new Set(['雜項支出總表']);
  const title = (ws, text, cols) => { ws.mergeCells(1, 1, 1, cols); Object.assign(ws.getCell(1, 1), { value: text, font: { name: F, size: 16, bold: true }, alignment: { horizontal: 'center', vertical: 'middle' } }); ws.getRow(1).height = 32; };
  const header = (ws, row, labels) => { ws.getRow(row).height = 30; labels.forEach((h, i) => Object.assign(ws.getCell(row, i + 1), { value: h, font: { name: F, size: 10, bold: true, color: { argb: 'FFFFFFFF' } }, fill: head, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }, border: box })); };
  const cell = (ws, r, c, v, fmt, align, bold) => { const x = ws.getCell(r, c); Object.assign(x, { value: v, font: { name: F, size: 10, bold: !!bold }, border: box, alignment: { vertical: 'middle', horizontal: align || 'left', wrapText: true } }); if (fmt) x.numFmt = fmt; return x; };
  const col = i => String.fromCharCode(65 + i);
  const names = {}; ps.forEach(p => { names[p.uid] = sheetName(userName(p.uid), used); });

  // 總表：人員 × 類別
  const sum = wb.addWorksheet('雜項支出總表');
  const nc = EXP_CATS.length + 2;
  title(sum, `竑瑞科技 ${pd.title}雜項支出總表`, nc);
  sum.getColumn(1).width = 16; EXP_CATS.forEach((c, i) => { sum.getColumn(i + 2).width = c.length > 4 ? 14 : 11; }); sum.getColumn(nc).width = 13;
  header(sum, 3, ['人員', ...EXP_CATS, '合計']);
  ps.forEach((p, i) => {
    const r = 4 + i, sn = names[p.uid].replace(/'/g, "''"), last = 3 + p.lines.length;
    cell(sum, r, 1, userName(p.uid));
    EXP_CATS.forEach((c, j) => cell(sum, r, j + 2, { formula: `SUMIF('${sn}'!D4:D${last},"${c}",'${sn}'!F4:F${last})` }, money, 'right'));
    cell(sum, r, nc, { formula: `SUM(B${r}:${col(nc - 2)}${r})` }, money, 'right', true);
  });
  const tr = 4 + ps.length;
  cell(sum, tr, 1, '合計', null, 'left', true);
  for (let c = 2; c <= nc; c++) cell(sum, tr, c, { formula: `SUM(${col(c - 1)}4:${col(c - 1)}${tr - 1})` }, money, 'right', true);
  Object.assign(sum.getCell(tr + 2, 1), { value: '不含油資（油資請見出差油資報表）；明細見各人員工作表。', font: { name: F, size: 9, color: { argb: 'FF666666' } } });

  // 各人明細
  ps.forEach(p => {
    const ws = wb.addWorksheet(names[p.uid]);
    title(ws, `${userName(p.uid)} ${pd.title}雜項支出明細`, 6);
    [12, 16, 18, 16, 30, 12].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    header(ws, 3, ['日期', '客戶', '案場', '類別', '說明', '金額']);
    p.lines.forEach((x, i) => {
      const r = 4 + i;
      cell(ws, r, 1, new Date(Date.UTC(+x.date.slice(0, 4), +x.date.slice(5, 7) - 1, +x.date.slice(8, 10))), 'm"月"d"日"', 'center');
      cell(ws, r, 2, x.cust); cell(ws, r, 3, x.site); cell(ws, r, 4, x.cat, null, 'center'); cell(ws, r, 5, x.note); cell(ws, r, 6, x.amt, money, 'right');
    });
    const r = 4 + p.lines.length;
    cell(ws, r, 5, '合計', null, 'right', true);
    cell(ws, r, 6, { formula: `SUM(F4:F${r - 1})` }, money, 'right', true);
  });

  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `${pd.file}_雜項支出_${u ? userName(u) : '全員'}.xlsx`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ═════════════ 總覽（依身分切換） ═════════════
function reportsOf(uid, d) { return Object.values(monthData[ym(d)] || {}).filter(r => r.uid === uid && r.date === d); }
function remindStart() {
  const t = today(); let st = t.slice(0, 8) + '01';
  if (+t.slice(8) <= 5) st = addDays(st, -1).slice(0, 8) + '01';
  if (settings.remindFrom && settings.remindFrom > st) st = settings.remindFrom;
  return st;
}
function missingDays(uid) {
  const out = [], t = today(), u = users[uid] || (me && uid === me.uid ? me : {});
  if (!needsReport(u)) return out;   // v2.5：不需填日報者（助理）不提醒
  let st = remindStart(); if (u.createdAt && u.createdAt > st) st = u.createdAt;
  for (let d = st, n = 0; d < t && n < 62; d = addDays(d, 1), n++) {
    if (!isWorkdayFor(uid, d) || leaveOf(uid, d) || !monthData[ym(d)]) continue;
    if (!reportsOf(uid, d).length) out.push(d);
  }
  return out;
}
const hoursOf = r => { if (!r.start || !r.end) return 0; const a = +r.start.slice(0, 2) * 60 + +r.start.slice(3), b = +r.end.slice(0, 2) * 60 + +r.end.slice(3) + (r.overnight ? 1440 : 0); return Math.max(0, (b - a) / 60); };
const monthReports = m => Object.values(monthData[m] || {});
function lastWorkday() { let d = addDays(today(), -1); for (let i = 0; i < 14 && !isWorkday(d); i++) d = addDays(d, -1); return d; }
// ═════════════ 公司停班登記（管理員） ═════════════
function renderClosures() {
  const box = $('drClosureList'); if (!box || !isMgr()) return;
  if (!renderClosures.bound) {
    renderClosures.bound = true;
    $('drClosureAdd').onclick = async () => {
      const d = $('drClosureDate').value, name = $('drClosureName').value.trim() || '颱風假', scope = $('drClosureScope').value || 'all';
      if (!d) { toast('請選擇日期'); return; }
      try { await set(ref(db, `closures/${d}`), { name, scope, by: me.uid, at: new Date().toISOString() }); $('drClosureDate').value = ''; toast('已登記停班'); } catch (e) { toast('登記失敗：' + e.message); }
    };
    box.addEventListener('click', async e => {
      const b = e.target.closest('[data-closure-del]'); if (!b) return;
      if (!confirm(`刪除 ${b.dataset.closureDel} 的停班登記？`)) return;
      try { await remove(ref(db, `closures/${b.dataset.closureDel}`)); toast('已刪除'); } catch (er) { toast('刪除失敗：' + er.message); }
    });
  }
  const o = offices(), since = addDays(today(), -60);
  const list = Object.entries(closures).filter(([d]) => d >= since).sort((a, b) => b[0].localeCompare(a[0]));
  const scopeName = sc => sc === 'all' ? '全公司' : sc.startsWith('uid:') ? '只有' + userName(sc.slice(4)) : '只有' + ((o[sc] || {}).name || sc);
  box.innerHTML = list.length ? list.map(([d, c]) => `<div class="dr-leave-row"><span><b>${esc(mdw(d))}</b>　${esc(c.name)}<span class="dr-hint">　${esc(scopeName(c.scope))}</span></span><button type="button" class="btn btn-ghost btn-sm" data-closure-del="${d}">刪除</button></div>`).join('') : '<div class="dr-hint">近期沒有停班登記</div>';
  const sel = $('drClosureScope');
  if (sel) { const cur = sel.value; sel.innerHTML = '<option value="all">全公司</option>' + Object.entries(o).map(([k, x]) => `<option value="${k}">只有${esc(x.name)}</option>`).join('') + members().map(([uid, u]) => `<option value="uid:${uid}">只有 ${esc(u.name)}</option>`).join(''); if (cur && [...sel.options].some(x => x.value === cur)) sel.value = cur; }
}
const money = n => 'NT$ ' + Math.round(n).toLocaleString();
function trackTag(t) {
  const d = daysSince(t.date);
  if (t.due && t.due < today()) return { cls: 'over', tag: `已逾期 ${t.due.slice(5).replace('-', '/')}`, d };
  if (d > 7) return { cls: 'old', tag: '超過 7 天', d };
  return { cls: '', tag: t.due ? `預計 ${t.due.slice(5).replace('-', '/')}` : '未定完成日', d };
}
function trackRows(list, withOwner, canClose) {
  return list.map(([k, t]) => {
    const g = trackTag(t);
    return `<div class="dd-track ${g.cls}"><div class="dd-days"><b>${g.d}</b><span>天</span></div>
      <div class="dd-main"><div class="dd-t">${esc(t.text)}</div><div class="dd-s">${esc(custName(t))}／${esc(siteName(t))}${withOwner ? '・' + esc(userName(t.uid)) : ''}</div></div>
      <span class="dd-tag ${g.cls}">${esc(g.tag)}</span>${canClose ? `<button type="button" class="btn btn-ghost btn-sm" data-close="${k}">結案</button>` : ''}</div>`;
  }).join('');
}
function sortTracks(list) {
  return list.sort((a, b) => { const A = trackTag(a[1]), B = trackTag(b[1]); const w = x => x.cls === 'over' ? 2 : x.cls === 'old' ? 1 : 0; return w(B) - w(A) || B.d - A.d; });
}
function missStrip(uid, title) {
  const miss = missingDays(uid); if (!miss.length) return '';
  return `<div class="dd-miss"><b>${title || `還有 ${miss.length} 天的日報沒填`}</b><span class="dd-miss-hint">已排除週末、國定假日、公司停班與登記的休假</span>
    <div class="dd-miss-btns">${miss.slice(0, 8).map(d => `<button type="button" class="dd-miss-btn" data-start="${d}">補填 ${esc(mdw(d))}</button>`).join('')}${miss.length > 8 ? `<span class="dr-hint">另有 ${miss.length - 8} 天</span>` : ''}</div></div>`;
}
function renderDash() {
  const box = $('drDash'); if (!box || !me) return;
  const m = dashMonth();
  if (!monthData[m]) { box.innerHTML = '<div class="empty-state"><div class="icon">⏳</div>載入中...</div>'; return; }
  box.innerHTML = isMgr() ? dashWar(m) : dashEng(m);
  if (!renderDash.bound) {
    renderDash.bound = true;
    box.addEventListener('click', e => {
      const st = e.target.closest('[data-start]'); if (st) { startReport({ date: st.dataset.start === 'today' ? '' : st.dataset.start, office: st.dataset.office === '1' }); return; }
      const c = e.target.closest('[data-close]'); if (c) { setClosed(c.dataset.close, true); return; }
      const g = e.target.closest('[data-go]'); if (g) window.switchTab(g.dataset.go, document.querySelector(`.nav-tab[data-tab="${g.dataset.go}"]`));
    });
    box.addEventListener('change', e => { if (e.target.id === 'drDashMonth') { dashPrev = e.target.value === 'prev'; renderDash(); } });
  }
}
// ═════════════ v2.6 戰情總覽 ═════════════
let dashPrev = false;
const prevMonth = () => ym(addDays(today().slice(0, 8) + '01', -1));
const dashMonth = () => dashPrev ? prevMonth() : ym(today());
const PAL = ['#4C8DF6', '#3FB68B', '#E8C14A', '#B07CF0', '#F08A3C', '#5BC0DE', '#E5484D', '#8C96A8'];
const heatColor = h => h > 12 ? '#F08A3C' : h > 10 ? '#E8C14A' : h > 8 ? '#3FB68B' : '#1F4A3C';
const mono = s => `<span class="wr-mono">${s}</span>`;
function statsOf(m) {
  return monthStats({ m, today: today(), reports: monthData[m] || {}, users, holidays, workdays, closures, leaves, tracking, master, offices: offices(), rate: rate(), remindFrom: settings.remindFrom, mileBuf: settings.mileBuf });
}
function spark(vals, color) {
  const v = vals.filter(x => x !== null && x !== undefined);
  if (v.filter(x => x).length < 2) return '';
  const mx = Math.max(...v), mn = Math.min(...v);
  const pts = v.map((x, i) => `${(i * 110 / (v.length - 1) + 4).toFixed(1)},${(34 - (x - mn) / ((mx - mn) || 1) * 28).toFixed(1)}`).join(' ');
  return `<svg class="wr-spark" viewBox="0 0 118 38" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
const pctDelta = (a, b) => !b ? '' : `${a >= b ? '▲' : '▼'} ${Math.abs(Math.round((a - b) / b * 100))}%　較上月`;
function monthSelect() {
  const pm = prevMonth(), cm = ym(today());
  return `<select class="dr-in wr-sel" id="drDashMonth" aria-label="統計月份"><option value="cur" ${dashPrev ? '' : 'selected'}>本月（${+cm.slice(5)} 月）</option><option value="prev" ${dashPrev ? 'selected' : ''}>上月（${+pm.slice(5)} 月）</option></select>`;
}
function trendSeries(key, sub) {   // 近 6 個月；本月與上月用即時資料，其餘用 PC 每晚統計
  const cm = ym(today()), out = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(+cm.slice(0, 4), +cm.slice(5, 7) - 1 - i, 1), m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const live = monthData[m] ? statsOf(m) : null;
    const st = live || statsCache[m];
    let v = null; try { v = st ? sub(st) : null; } catch { v = null; }
    out.push({ m, v });
  }
  return out;
}
// v2.12.7：前一天的跨夜日報延續到這一天（只用於熱力圖與日曆顯示；時數、加班、未填判斷仍算在開始那天）
function carryOf(uid, d) {
  const p = addDays(d, -1), md = monthData[ym(p)] || {};
  const ends = Object.values(md).filter(r => r && r.uid === uid && r.date === p && r.overnight && r.end && r.end > '00:00').map(r => r.end).sort();
  return ends.length ? ends[ends.length - 1] : '';
}
function heatmap(ms, m, rows) {
  const mEnd = new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate(), t = today();
  const days = Array.from({ length: mEnd }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`);
  const head = `<div class="wr-hrow"><span class="wr-hname"></span>${days.map(d => `<span class="wr-hd ${isWorkday(d) ? '' : 'off'}">${+d.slice(8)}</span>`).join('')}</div>`;
  const body = rows.map(([uid, u]) => {
    const s = ms.users[uid] || { daily: {}, unfilled: [] };
    return `<div class="wr-hrow"><span class="wr-hname">${esc(u.name)}</span>${days.map(d => {
      const h = s.daily[d.slice(8)], wd = isWorkdayFor(uid, d), cv = carryOf(uid, d), ct = cv ? `前日跨夜延續 00:00–${cv}（時數算在前一天）` : '';
      if (h !== undefined) return `<span class="wr-hc" style="background:${heatColor(h)}" title="${esc(mdw(d))} ${h} 小時${wd ? '' : '（假日）'}${ct ? '；另有' + ct : ''}"></span>`;
      if (isWorkday(d) && (leaveOf(uid, d) || closureFor(uid, d))) return `<span class="wr-hc" style="background:#2B4C7E" title="${esc(mdw(d))} ${leaveOf(uid, d) ? '休假' : '停班'}${ct ? '；' + ct : ''}"></span>`;
      if (cv) return `<span class="wr-hc carry${s.unfilled.includes(d) ? ' miss' : ''}" title="${esc(mdw(d))} ${ct}${s.unfilled.includes(d) ? '；當天未填' : ''}"></span>`;
      if (s.unfilled.includes(d)) return `<span class="wr-hc miss" title="${esc(mdw(d))} 未填"></span>`;
      return `<span class="wr-hc ${d > t ? 'fut' : 'none'}"></span>`;
    }).join('')}</div>`;
  }).join('');
  return `<div class="wr-heat">${head}${body}</div>`;
}
const heatLegend = () => `<div class="wr-legend"><span><i style="background:#1F4A3C"></i>8 小時內</span><span><i style="background:#3FB68B"></i>8～10</span><span><i style="background:#E8C14A"></i>10～12</span><span><i style="background:#F08A3C"></i>12 以上</span><span><i style="background:#2B4C7E"></i>休假／停班</span><span><i class="carry"></i>前日跨夜</span><span><i class="miss"></i>未填</span></div>`;
function donut(items, total, label) {
  let acc = 0;
  const grad = items.map((c, i) => { const a = acc; acc += c.pd / (total || 1) * 100; return `${PAL[i % PAL.length]} ${a.toFixed(1)}% ${acc.toFixed(1)}%`; }).join(', ');
  return `<div class="wr-donut-wrap"><div class="wr-donut" style="background:conic-gradient(${grad || '#1B2030 0 100%'})"><div class="wr-donut-in">${mono(total)}<small>${label}</small></div></div>
    <div class="wr-donut-leg">${items.map((c, i) => `<span><i style="background:${PAL[i % PAL.length]}"></i>${esc(c.name)}<em>${c.pd}</em></span>`).join('')}</div></div>`;
}
function dailyBars(m) {
  const rs = monthReports(m), by = {};
  rs.forEach(r => { const o = by[r.date] = by[r.date] || { f: new Set(), o: new Set() }; (isOfficeR(r) ? o.o : o.f).add(r.uid); });
  const ds = Object.keys(by).sort(); if (!ds.length) return '<div class="dr-hint">此月份尚無日報</div>';
  const mx = Math.max(...ds.map(d => by[d].f.size + by[d].o.size)), H = 130;
  return `<div class="wr-bars">${ds.map(d => { const f = by[d].f.size, o = [...by[d].o].filter(u => !by[d].f.has(u)).length;
    return `<div class="wr-bar" title="${esc(mdw(d))} 外勤 ${f}、內勤 ${o}"><span class="wr-bar-n">${f + o}</span><div style="height:${o / mx * H}px;background:#8C7A3C;border-radius:3px 3px 0 0"></div><div style="height:${f / mx * H}px;background:#4C8DF6;border-radius:2px"></div><span class="wr-bar-d ${isWorkday(d) ? '' : 'off'}">${+d.slice(8)}</span></div>`; }).join('')}</div>`;
}
function agingCard(open) {
  const t = today(), b = [0, 0, 0, 0];
  open.forEach(([, x]) => { const d = daysSince(x.date); b[d <= 7 ? 0 : d <= 14 ? 1 : d <= 30 ? 2 : 3]++; });
  const mx = Math.max(1, ...b), cols = ['#3FB68B', '#E8C14A', '#F08A3C', '#E5484D'], lab = ['0～7 天', '8～14 天', '15～30 天', '30 天以上'];
  const over = open.filter(([, x]) => x.due && x.due < t);
  return `<div class="wr-aging">${b.map((n, i) => `<div class="wr-age"><span class="wr-mono" style="color:${cols[i]}">${n}</span><div style="height:${Math.max(3, n / mx * 100)}px;background:${cols[i]}"></div><em>${lab[i]}</em></div>`).join('')}</div>
    ${over.length ? `<div class="wr-alert">已逾期 ${over.length} 件：${esc([...new Set(over.map(([, x]) => `${custName(x)}／${siteName(x)}`))].join('、'))}</div>` : '<div class="dr-hint">沒有逾期的待追蹤</div>'}`;
}
function fmxCard() {
  const f = fabData(), st = fabSiteStats(f.items), mx = Math.max(1, ...st.map(o => o.open));
  const open = st.reduce((a, o) => a + o.open, 0);
  const need = Object.values(f.items || {}).filter(x => !x.c && x.ball === 'gbg').sort((a, b) => overdueDays(b) - overdueDays(a) || (a.due || '9999').localeCompare(b.due || '9999')).slice(0, 5);
  return `<div class="wr-row">
    <div class="card wr-card wr-wide"><div class="wr-ct"><h3>FMX Issue Ticket（開啟 ${open} 張）</h3><div class="wr-legend"><span><i style="background:#4C8DF6"></i>等 GBG 回覆</span><span><i style="background:#E5484D"></i>等原廠回覆</span></div></div>
      ${st.length ? st.map(o => `<div class="wr-fmx"><span class="wr-fmx-s">${esc(o.site)}</span><div class="wr-fmx-b" style="width:${o.open / mx * 100}%"><div style="flex:${o.gbg};background:#4C8DF6">${o.gbg || ''}</div><div style="flex:${o.fab};background:#E5484D">${o.fab || ''}</div></div><span class="wr-fmx-o">${o.over ? '逾期 ' + o.over : ''}</span></div>`).join('') : '<div class="dr-hint">尚無資料</div>'}
      <div class="dr-hint" style="margin-top:8px">${f.meta && f.meta.at ? '同步 ' + esc(fmtTime(f.meta.at)) : '尚未同步'}</div></div>
    <div class="card wr-card wr-narrow"><div class="wr-ct"><h3>等 GBG 回覆</h3><button type="button" class="btn btn-ghost btn-sm" data-go="tickets">全部</button></div>
      ${need.length ? need.map(x => `<div class="fb-mini">${ballDot(x)}<a href="${linkOf(x)}" target="_blank" rel="noopener noreferrer">#${esc(x.id)}</a><span class="fb-site">${esc(x.site || x.p)}</span><span class="fb-mini-t">${esc(String(x.s || '').trim())}</span><span class="dr-hint">${esc(x.a)}${overdueDays(x) ? `・<span class="fb-over">逾期 ${overdueDays(x)} 天</span>` : ''}</span></div>`).join('') : '<div class="dr-hint">目前沒有等 GBG 回覆的工單</div>'}</div></div>`;
}
function adviceHtml(a, short) {
  if (!a || !a.body) return '';
  return `<div class="wr-adv-b">${esc(a.body)}</div><div class="wr-adv-f">${esc(a.period || '')}・${esc(a.at ? fmtTime(a.at) : '')} 發佈</div>`;
}
function dashWar(m) {
  const t = today(), lw = lastWorkday(), mem = reporters(), boss = isAdmin();
  const ms = statsOf(m), pm = ym(addDays(m + '-01', -1)), pms = monthData[pm] ? statsOf(pm) : statsCache[pm];
  const expected = mem.filter(([uid]) => !leaveOf(uid, lw) && !closureFor(uid, lw));
  const reported = expected.filter(([uid]) => reportsOf(uid, lw).length);
  const missing = expected.filter(([uid]) => !reportsOf(uid, lw).length).map(([, u]) => u.name);
  const open = Object.entries(tracking).filter(([, x]) => !x.closedAt);
  const unfilledAll = mem.map(([uid, u]) => [u.name, (ms.users[uid] || { unfilled: [] }).unfilled.length]).filter(x => x[1]);
  const T = ms.team, P = pms && pms.team;
  const f = fabData(), fOpen = Object.values(f.items || {}).filter(x => !x.c), fGbg = fOpen.filter(x => x.ball === 'gbg').length, fOver = fOpen.filter(overdueDays).length;
  const kpis = [
    { l: `${+m.slice(5)} 月出勤人天`, v: T.pd, u: '人天', c: '#E7EAF2', d: P ? pctDelta(T.pd, P.pd) : `外勤 ${T.field}・內勤 ${T.office}`, dc: '#6FD3AE', s: spark(trendSeries('pd', s0 => s0.team.pd).map(x => x.v), '#E7EAF2') },
    { l: '未結案待追蹤', v: open.length, u: '件', c: '#E8C14A', d: `已逾期 ${open.filter(([, x]) => x.due && x.due < t).length} 件・超過 7 天 ${open.filter(([, x]) => daysSince(x.date) > 7).length} 件`, dc: '#FF8A80', s: spark(trendSeries('o', s0 => s0.team.trk.openEnd).map(x => x.v), '#E8C14A') },
    { l: 'FMX 等 GBG 回覆', v: fGbg, u: '張', c: '#4C8DF6', d: `開啟 ${fOpen.length} 張・逾期 ${fOver} 張`, dc: fOver ? '#FF8A80' : '#9AA3B5', s: '' },
    { l: `${+m.slice(5)} 月費用（估算）`, v: '約 ' + (T.fuel + T.exp).toLocaleString(), u: 'NT$', c: '#E7EAF2', d: `油資 ${T.fuel.toLocaleString()}（${T.km} km）・雜項 ${T.exp.toLocaleString()}`, dc: '#9AA3B5', s: spark(trendSeries('c', s0 => s0.team.fuel + s0.team.exp).map(x => x.v), '#E7EAF2') },
  ];
  const rate0 = expected.length ? reported.length / expected.length * 100 : 100;
  return `
  <div class="dd-head"><div><div class="dd-date">${esc(t.replace(/-/g, '/'))}（${wdOf(t)}）</div><h2>售後服務戰情總覽</h2></div><div class="wr-hctl">${monthSelect()}<span class="dd-role">${boss ? '4 主管視角' : tierOf(me) === 3 ? '3 副管理視角' : '2 助理視角'}</span></div></div>
  ${needsReport(me) ? missStrip(me.uid, '您自己還有日報沒填') : ''}
  <div class="wr-kpis">${kpis.map(k => `<div class="wr-kpi"><span class="wr-kl">${esc(k.l)}</span><div class="wr-kv"><div>${`<span class="wr-mono wr-big" style="color:${k.c}">${k.v}</span>`}<small>${k.u}</small></div>${k.s}</div><em style="color:${k.dc}">${esc(k.d)}</em></div>`).join('')}</div>
  <div class="wr-row">
    <div class="card wr-card wr-wide"><div class="wr-ct"><h3>${+m.slice(5)} 月出勤熱力圖</h3>${heatLegend()}</div><div class="wr-scroll">${heatmap(ms, m, mem)}</div></div>
    <div class="card wr-card wr-narrow">
      <div class="wr-ct"><h3>${esc(mdw(lw))} 回報率</h3></div>
      <div class="wr-donut-wrap"><div class="wr-donut" style="background:conic-gradient(${rate0 >= 100 ? '#3FB68B' : '#E8C14A'} 0 ${rate0}%, #2A1517 ${rate0}% 100%)"><div class="wr-donut-in">${mono(`${reported.length}/${expected.length}`)}<small>人已回報</small></div></div>
        <div class="wr-donut-leg"><span class="${missing.length ? 'red' : 'green'}">${missing.length ? '未回報：' + esc(missing.join('、')) : '全員已回報'}</span><span class="dr-hint">只計需要填日報的成員</span>${unfilledAll.length ? `<span class="red">${+m.slice(5)} 月累計未填：${esc(unfilledAll.map(x => `${x[0]} ${x[1]} 天`).join('、'))}</span>` : ''}</div></div>
      <div class="wr-sep"></div>
      <div class="wr-ct"><h3>${+m.slice(5)} 月客戶人力分布</h3></div>
      ${donut(T.cust.slice(0, 7).concat(T.cust.length > 7 ? [{ name: '其他', pd: T.cust.slice(7).reduce((a, x) => a + x.pd, 0) }] : []), T.pd, '人天')}
    </div>
  </div>
  <div class="wr-row">
    <div class="card wr-card wr-wide"><div class="wr-ct"><h3>每日出勤人數</h3><div class="wr-legend"><span><i style="background:#4C8DF6"></i>外勤</span><span><i style="background:#8C7A3C"></i>內勤</span></div></div>${dailyBars(m)}</div>
    <div class="card wr-card wr-narrow"><div class="wr-ct"><h3>待追蹤天數分布</h3><button type="button" class="btn btn-ghost btn-sm" data-go="track">看全部 ${open.length} 件</button></div>${agingCard(open)}</div>
  </div>
  ${fmxCard()}
  ${boss ? loadCard(ms, m) : ''}`;
}
function loadCard(ms, m) {
  const MAX = 60, rows = reporters().map(([uid, u]) => ({ uid, u, s: ms.users[uid] })).filter(x => x.s).sort((a, b) => b.s.ot - a.s.ot);
  const col = v => v > 46 ? '#E5484D' : v > 40 ? '#E8C14A' : '#4C8DF6';
  const advRows = Object.entries(advice).filter(([uid]) => users[uid] && tierOf(users[uid]) < 4);
  return `<div class="card wr-card wr-load"><div class="wr-ct"><h3>人力負荷（${+m.slice(5)} 月，只限主管）</h3><span class="dr-hint">估算加班；紅色虛線為 46 小時上限</span></div>
    ${rows.map(({ u, s }) => `<div class="wr-lrow"><span class="wr-lname">${esc(u.name)}</span><div class="wr-ltrack"><div style="width:${Math.min(100, s.ot / MAX * 100)}%;background:${col(s.ot)}"></div><i style="left:${46 / MAX * 100}%"></i></div><span class="wr-mono wr-lv" style="color:${col(s.ot)}">${s.ot} h</span>
      <span class="wr-lnote">出勤 ${s.days} 天${s.long.length ? `・12h 以上 ${s.long.length} 天` : ''}${s.streak > 6 ? `・<b class="red">連續 ${s.streak} 天</b>` : `・最長連續 ${s.streak} 天`}${s.ovn || s.hol ? `・跨夜／假日 ${s.ovn}／${s.hol}` : ''}・客戶 ${s.cust}</span></div>`).join('')}
    <p class="dr-hint" style="margin-top:8px">依日報資料估算，正式工時以打卡之星為準。單日超過 6 小時扣 1 小時午休；工作日超過 8 小時、假日與停班日全部列為加班。</p>
    <details class="wr-adv-list"><summary>Hana 小叮嚀（已自動發佈 ${advRows.length} 位）</summary>
      ${advRows.length ? advRows.map(([uid, a]) => `<div class="wr-adv-item"><b>${esc(users[uid].name)}</b>${a.week ? `<div class="wr-adv-k">每週</div>${adviceHtml(a.week)}` : ''}${a.month ? `<div class="wr-adv-k">每月</div>${adviceHtml(a.month)}` : ''}</div>`).join('') : '<div class="dr-hint">尚未發佈</div>'}
    </details></div>`;
}
function dashEng(m) {
  const t = today(), uid = me.uid, cm = ym(today());
  const todayRs = reportsOf(uid, t), lv = leaveOf(uid, t), cl = closureFor(uid, t);
  let cta;
  if (cl && !todayRs.length) cta = `<div class="dd-cta blue"><div><b>今天公司停班（${esc(cl.name)}）</b><span>不需填寫日報；若仍有出勤，請照常填寫。</span></div><div class="dd-cta-btns"><button type="button" class="btn btn-ghost" data-start="today">仍有出勤，填寫日報</button></div></div>`;
  else if (lv) cta = `<div class="dd-cta blue"><div><b>今天休假中</b><span>${esc(mdw(lv.from))}～${esc(mdw(lv.to))}${lv.note ? '・' + esc(lv.note) : ''}，不需填寫日報。</span></div></div>`;
  else if (todayRs.length) cta = `<div class="dd-cta green"><div><b>今天已填 ${todayRs.length} 筆日報</b><span>同一天跑多個案場，每個案場各填一筆。</span></div><div class="dd-cta-btns"><button type="button" class="btn btn-ghost" data-start="today">再填一筆</button></div></div>`;
  else cta = `<div class="dd-cta"><div><b>${isWorkdayFor(uid, t) ? '今天的日報還沒填' : '今天是假日'}</b><span>${isWorkdayFor(uid, t) ? '收工後記得填寫，主管明早 08:00 會收到彙整。' : '若有加班出勤，請照常填寫日報。'}</span></div>
    <div class="dd-cta-btns"><button type="button" class="btn btn-ghost dd-gold-outline" data-start="today" data-office="1">今天是內勤</button><button type="button" class="btn btn-primary" data-start="today">開始填寫日報</button></div></div>`;
  const ms = statsOf(m), s = ms.users[uid] || { days: 0, field: 0, ot: 0, streak: 0, long: [], daily: {}, unfilled: [], workdays: 0, ovn: 0, hol: 0 };
  const mr = monthReports(m).filter(r => r.uid === uid);
  const byD = {}; mr.filter(r => r.drive && r.route).forEach(r => { (byD[r.date] = byD[r.date] || []).push(r); });
  const km = round1(Object.entries(byD).reduce((a, [d, rs]) => a + dayClaim(rs, d, mileCfg()).claim, 0));
  const expSum = mr.reduce((a, r) => a + (r.exps || []).reduce((b, x) => b + (parseFloat(x.amt) || 0), 0), 0);
  const gauges = [
    { l: '出勤', v: s.days, u: `／ ${s.workdays} 天`, w: s.workdays ? s.days / s.workdays * 100 : 0, c: '#E7EAF2', n: `外勤 ${s.field} 天${s.unfilled.length ? `・<span class="red">未填 ${s.unfilled.length} 天</span>` : ''}` },
    { l: '估算加班', v: s.ot, u: '／ 46 小時', w: s.ot / 46 * 100, c: s.ot > 46 ? '#E5484D' : s.ot > 40 ? '#E8C14A' : '#3FB68B', n: '超過 40 小時黃、46 小時紅' },
    { l: '最長連續出勤', v: s.streak, u: '／ 6 天', w: s.streak / 6 * 100, c: s.streak > 6 ? '#E5484D' : s.streak >= 5 ? '#E8C14A' : '#3FB68B', n: '超過 6 天會標紅' },
    { l: '單日超過 12 小時', v: s.long.length, u: '天', w: Math.max(2, s.long.length / 5 * 100), c: s.long.length ? '#F08A3C' : '#3FB68B', n: `跨夜 ${s.ovn} 次・假日出勤 ${s.hol} 天` },
  ];
  const mEnd = new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate(), first = (new Date(m + '-01T00:00:00').getDay() + 6) % 7;
  const cells = [];
  for (let i = 0; i < first; i++) cells.push('<div class="wr-cal-c blank"></div>');
  for (let d = 1; d <= mEnd; d++) {
    const ds = `${m}-${String(d).padStart(2, '0')}`, h = s.daily[ds.slice(8)];
    let cls = '', st = '', lab = '';
    const cv = carryOf(uid, ds), ct = cv ? `前日跨夜延續 00:00–${cv}（時數算在前一天）` : '', miss = s.unfilled.includes(ds);
    if (h !== undefined) { st = `background:${heatColor(h)};border-color:${heatColor(h)}`; lab = h + 'h'; cls = h > 10 ? 'dark' : ''; }
    else if (isWorkday(ds) && (leaveOf(uid, ds) || closureFor(uid, ds))) { st = 'background:#2B4C7E;border-color:#2B4C7E'; lab = leaveOf(uid, ds) ? '休假' : '停班'; }
    else if (cv) { cls = miss ? 'carry miss' : 'carry'; lab = miss ? '未填' : '跨夜'; }
    else if (miss) { cls = 'miss'; lab = '未填'; }
    else if (!isWorkday(ds)) cls = 'off';
    const tip = [miss ? `補填 ${mdw(ds)}` : (ct ? mdw(ds) : ''), ct].filter(Boolean).join('；');
    cells.push(`<div class="wr-cal-c ${cls}" style="${st}" ${miss ? `data-start="${ds}" role="button" tabindex="0"` : ''}${tip ? ` title="${esc(tip)}"` : ''}><span>${d}</span><b>${lab}</b></div>`);
  }
  const tr = trendSeries('h', s0 => s0.users && s0.users[uid] ? s0.users[uid] : null);
  const mxH = Math.max(1, ...tr.map(x => x.v ? x.v.hours + x.v.ot : 0));
  const myAdv = advice[uid] || {};
  const open = sortTracks(Object.entries(tracking).filter(([, x]) => x.uid === uid && !x.closedAt));
  const myFab = Object.values(fabData().items || {}).filter(x => !x.c && isMine(x, me)).sort((a, b) => (a.ball === 'gbg' ? 0 : 1) - (b.ball === 'gbg' ? 0 : 1) || overdueDays(b) - overdueDays(a));
  return `
  <div class="dd-head"><div><div class="dd-date">${esc(t.replace(/-/g, '/'))}（${wdOf(t)}）</div><h2>${esc(String(me.name || '').split(/\s+/)[0])}，你好</h2></div><div class="wr-hctl">${monthSelect()}<span class="dd-role blue">1 工程師視角</span></div></div>
  ${cta}
  ${missStrip(uid)}
  <div class="wr-kpis">${gauges.map(g => `<div class="wr-kpi"><span class="wr-kl">${esc(g.l)}（${+m.slice(5)} 月）</span><div><span class="wr-mono wr-big" style="color:${g.c}">${g.v}</span><small>${esc(g.u)}</small></div><div class="wr-gauge"><div style="width:${Math.min(100, g.w)}%;background:${g.c}"></div></div><em>${g.n}</em></div>`).join('')}</div>
  <div class="wr-row">
    <div class="card wr-card wr-half"><div class="wr-ct"><h3>我的 ${+m.slice(5)} 月出勤日曆</h3><span class="dr-hint">顏色＝當天工時；未填可點選補填</span></div>
      <div class="wr-cal">${['一', '二', '三', '四', '五', '六', '日'].map(w => `<span class="wr-cal-w">${w}</span>`).join('')}${cells.join('')}</div>
      ${heatLegend()}
      <div class="wr-cal-f"><span>估算：里程 ${km} km・油資約 ${money(km * rate())}・雜項 ${money(expSum)}</span><button type="button" class="btn btn-ghost btn-sm" data-go="fuel">匯出報表</button></div></div>
    <div class="wr-half wr-col">
      <div class="card wr-card"><div class="wr-ct"><h3>近 6 個月工時</h3><div class="wr-legend"><span><i style="background:#4C8DF6"></i>正常工時</span><span><i style="background:#E8C14A"></i>估算加班</span></div></div>
        <div class="wr-bars wr-trend">${tr.map(x => { const v = x.v; return `<div class="wr-bar">${v && v.days ? `<span class="wr-bar-n">${Math.round(v.hours)}h</span><div style="height:${v.ot / mxH * 120}px;background:#E8C14A;border-radius:3px 3px 0 0"></div><div style="height:${(v.hours - v.ot) / mxH * 120}px;background:#4C8DF6"></div>` : '<span class="wr-bar-n">—</span>'}<span class="wr-bar-d">${+x.m.slice(5)} 月</span></div>`; }).join('')}</div></div>
      <div class="card wr-card wr-adv"><div class="wr-ct"><h3>Hana 的出勤小叮嚀</h3><span class="dr-hint">只有你和主管看得到</span></div>
        ${myAdv.week ? `<div class="wr-adv-k">本週</div>${adviceHtml(myAdv.week)}` : ''}
        ${myAdv.month ? `<div class="wr-adv-k">每月</div>${adviceHtml(myAdv.month)}` : ''}
        ${!myAdv.week && !myAdv.month ? '<div class="dr-hint">每週一與每月 1 號會收到 Hana 的小叮嚀</div>' : ''}
        <div class="dr-hint">依日報資料估算，正式工時以打卡之星為準。</div></div>
    </div>
  </div>
  <div class="wr-row">
    <div class="card wr-card wr-half"><div class="wr-ct"><h3>與我相關的 FMX Issue Ticket（${myFab.length}）</h3><button type="button" class="btn btn-ghost btn-sm" data-go="tickets">全部</button></div>
      ${myFab.length ? myFab.slice(0, 8).map(x => `<a class="dd-tk" href="${linkOf(x)}" target="_blank" rel="noopener noreferrer"><div class="dd-t">${ballDot(x)} #${esc(x.id)}　${esc(String(x.s || '').trim())}</div><div class="dd-s ${x.ball === 'gbg' ? 'blue' : ''}">${esc(x.site || x.p)}・${esc(x.st)}${x.ball === 'gbg' ? '・等 GBG 回覆' : '・等原廠回覆'}${x.due ? '・到期 ' + esc(x.due.slice(5).replace('-', '/')) : ''}${overdueDays(x) ? `・<span class="fb-over">逾期 ${overdueDays(x)} 天</span>` : ''}</div></a>`).join('') : '<div class="dr-hint">沒有與你相關的 FMX Issue Ticket</div>'}</div>
    <div class="card wr-card wr-half"><div class="wr-ct"><h3>我的待追蹤（${open.length}）</h3><button type="button" class="btn btn-ghost btn-sm" data-go="track">前往待追蹤</button></div>
      ${open.length ? trackRows(open.slice(0, 5), false, true) : '<div class="dr-hint">沒有未結案的事項</div>'}</div>
  </div>`;
}

// ═════════════ Service Report（客戶要求時產出） ═════════════
const SR_TEMPLATE = 'assets/sr_template.xlsx';
let srCtx = null;
const pad2 = n => String(n).padStart(2, '0');
const srKey = s0 => s0.replace(/-/g, '');
function nextCsr(issue) {
  const pre = `CSR-${srKey(issue)}-`;
  const nums = Object.keys(srLog).filter(k => k.startsWith(pre)).map(k => +k.slice(pre.length)).filter(n => !isNaN(n));
  return pre + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(4, '0');
}
function srCandidates(r) {
  const from = addDays(r.date, -30), to = addDays(r.date, 30);
  [ym(from), ym(r.date), ym(to)].forEach(watchMonth);
  const out = [];
  Object.entries(monthData).forEach(([m, rs]) => Object.entries(rs || {}).forEach(([id, x]) => {
    if (!isOfficeR(x) && x.site === r.site && x.date >= from && x.date <= to) out.push({ key: `${m}|${id}`, r: x });
  }));
  return out.sort((a, b) => a.r.date.localeCompare(b.r.date) || (a.r.start || '').localeCompare(b.r.start || '') || userName(a.r.uid).localeCompare(userName(b.r.uid)));
}
export function openSR(m, id) {
  const r = (monthData[m] || {})[id]; if (!r) return;
  const cust = master.customers[r.cust] || {}, site = master.sites[r.site] || {};
  srCtx = { base: `${m}|${id}`, r, detailsDirty: false, csrDirty: false, itemsDirty: false };
  const t = today();
  $('srIssue').value = t; $('srCsr').value = nextCsr(t); $('srPo').value = '';
  $('srFull').value = cust.fullName || nm('customers', r.cust); $('srAddr').value = site.addr || '';
  const eqs = Object.entries(equipment).filter(([, e]) => e.site === r.site);
  $('srToolList').innerHTML = eqs.map(([, e]) => `<option value="${esc(e.tool)}">`).join('');
  ['srTool', 'srMake', 'srModel', 'srSn', 'srType'].forEach(k => { $(k).value = ''; });
  $('srWarranty').value = ''; $('srRemember').checked = true;
  if (eqs.length === 1) fillEquip(eqs[0][1]);
  renderSRList(); srRegen(true);
  $('srModal').classList.add('open');
}
function fillEquip(e) {
  $('srTool').value = e.tool || ''; $('srMake').value = e.make || ''; $('srModel').value = e.model || '';
  $('srSn').value = e.sn || ''; $('srType').value = e.type || ''; $('srWarranty').value = e.warranty || '';
}
function renderSRList() {
  const r = srCtx.r, cands = srCandidates(r);
  $('srReports').innerHTML = cands.map(c => `<label class="dr-check"><input type="checkbox" data-sr-rep="${c.key}" ${c.r.date === r.date ? 'checked' : ''}>
    ${esc(mdw(c.r.date))}　${esc(userName(c.r.uid))}　${esc(c.r.start)}~${esc(c.r.end)}${c.r.overnight ? '（隔日）' : ''}<span class="dr-hint">　${esc((c.r.items || [])[0] || '')}</span></label>`).join('') || '<div class="dr-hint">沒有可合併的日報</div>';
}
function srChosen() {
  return [...document.querySelectorAll('[data-sr-rep]:checked')].map(el => { const [m, id] = el.dataset.srRep.split('|'); return (monthData[m] || {})[id]; }).filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start || '').localeCompare(b.start || ''));
}
function srRegen(first) {
  const rs = srChosen(), dates = [...new Set(rs.map(x => x.date))];
  if (first || !srCtx.itemsDirty) $('srItems').value = (srCtx.r.items || [])[0] ? `1. ${srCtx.r.items[0]}` : '';
  if (first || !srCtx.detailsDirty) {
    const uniq = list => list.filter((x, i) => list.indexOf(x) === i);
    $('srDetails').value = dates.length <= 1
      ? uniq(rs.flatMap(x => x.items || [])).map((x, i) => `${i + 1}. ${x}`).join('\n')
      : dates.map(d => `${mdw(d)}\n` + uniq(rs.filter(x => x.date === d).flatMap(x => x.items || [])).map((x, i) => `${i + 1}. ${x}`).join('\n')).join('\n');
  }
  const cust = srCtx.r.cust;
  $('srPeople').innerHTML = rs.map((x, i) => {
    const h = hoursOf(x), rest = h > 6 ? 1 : 0, outD = x.overnight ? addDays(x.date, 1) : x.date;
    return `<tr data-sr-row="${i}"><td>${i + 1}</td><td>${esc(userName(x.uid))}<input type="hidden" data-sr-uid value="${x.uid}"></td>
      <td><input class="dr-in" data-sr-badge value="${esc(badges[`${x.uid}_${cust}`] || '')}" placeholder="卡號"></td>
      <td><input class="dr-in" type="date" data-sr-din value="${x.date}"></td><td><input class="dr-in" type="time" data-sr-tin value="${x.start}"></td>
      <td><input class="dr-in" type="date" data-sr-dout value="${outD}"></td><td><input class="dr-in" type="time" data-sr-tout value="${x.end}"></td>
      <td><input class="dr-in" type="number" step="0.5" min="0" data-sr-rest value="${rest}"></td><td><input class="dr-in" type="number" step="0.5" min="0" data-sr-trav value="${x.travel || 0}"></td></tr>`;
  }).join('') || '<tr><td colspan="9" class="dr-hint">請至少勾選一筆日報</td></tr>';
}
function bindSR() {
  $('srReports').addEventListener('change', () => srRegen(false));
  $('srItems').addEventListener('input', () => { srCtx.itemsDirty = true; });
  $('srDetails').addEventListener('input', () => { srCtx.detailsDirty = true; });
  $('srCsr').addEventListener('input', () => { srCtx.csrDirty = true; });
  $('srIssue').addEventListener('change', () => { if (!srCtx.csrDirty) $('srCsr').value = nextCsr($('srIssue').value || today()); });
  $('srTool').addEventListener('change', () => { const e = Object.values(equipment).find(x => x.site === srCtx.r.site && x.tool === $('srTool').value.trim()); if (e) fillEquip(e); });
  $('srExport').onclick = srExport;
  $('srLogList').addEventListener('click', e => { const b = e.target.closest('[data-sr-again]'); if (b) srBuild(srLog[b.dataset.srAgain], true); });
}
function srCollect() {
  const rows = [...document.querySelectorAll('[data-sr-row]')].map(tr => ({
    uid: tr.querySelector('[data-sr-uid]').value, name: userName(tr.querySelector('[data-sr-uid]').value), badge: tr.querySelector('[data-sr-badge]').value.trim(),
    din: tr.querySelector('[data-sr-din]').value, tin: tr.querySelector('[data-sr-tin]').value, dout: tr.querySelector('[data-sr-dout]').value, tout: tr.querySelector('[data-sr-tout]').value,
    rest: parseFloat(tr.querySelector('[data-sr-rest]').value) || 0, trav: parseFloat(tr.querySelector('[data-sr-trav]').value) || 0,
  }));
  return {
    csr: $('srCsr').value.trim(), po: $('srPo').value.trim(), issue: $('srIssue').value || today(),
    full: $('srFull').value.trim(), addr: $('srAddr').value.trim(), items: $('srItems').value.trim(), details: $('srDetails').value.trim(),
    eq: { tool: $('srTool').value.trim(), make: $('srMake').value.trim(), model: $('srModel').value.trim(), sn: $('srSn').value.trim(), type: $('srType').value.trim(), warranty: $('srWarranty').value },
    rows, cust: srCtx.r.cust, site: srCtx.r.site, reps: [...document.querySelectorAll('[data-sr-rep]:checked')].map(el => el.dataset.srRep),
  };
}
async function srExport() {
  const d = srCollect();
  if (!d.csr) { toast('請填 CSR No.'); return; }
  if (!d.rows.length) { toast('請至少勾選一筆日報'); return; }
  if (srLog[d.csr] && !confirm(`${d.csr} 已開立過，要覆蓋紀錄並重新匯出嗎？`)) return;
  const ok = await srBuild(d, false); if (!ok) return;
  try {
    const ups = {};
    ups[`srLog/${d.csr}`] = { ...d, by: me.uid, at: new Date().toISOString() };
    d.rows.forEach(x => { if (x.badge && x.badge !== badges[`${x.uid}_${d.cust}`]) ups[`badges/${x.uid}_${d.cust}`] = x.badge; });
    if ($('srRemember').checked && d.eq.tool) {
      const hit = Object.entries(equipment).find(([, e]) => e.site === d.site && e.tool === d.eq.tool);
      ups[`equipment/${hit ? hit[0] : push(ref(db, 'equipment')).key}`] = { site: d.site, ...d.eq };
    }
    await update(ref(db), ups);
    const c = master.customers[d.cust];
    if (c && d.full && d.full !== c.fullName) await update(ref(db, `master/customers/${d.cust}`), { fullName: d.full });
    $('srModal').classList.remove('open');
  } catch (e) { toast('紀錄儲存失敗：' + e.message); }
}
async function srBuild(d, again) {
  try { await loadExcelJS(); } catch (e) { toast(e.message); return false; }
  let buf;
  try { const res = await fetch(SR_TEMPLATE, { cache: 'no-cache' }); if (!res.ok) throw new Error('HTTP ' + res.status); buf = await res.arrayBuffer(); }
  catch (e) { toast('讀取 Service Report 範本失敗：' + e.message); return false; }
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  const runs = a => (ws.getCell(a).value && ws.getCell(a).value.richText) || [];
  const f = (a, i) => { const r0 = runs(a)[i]; return r0 && r0.font ? { ...r0.font } : undefined; };
  const black = (ft, bold) => ({ ...(ft || {}), color: { theme: 1 }, ...(bold !== undefined ? { bold } : {}) });
  const set = (a, rich) => { ws.getCell(a).value = { richText: rich.map(([text, font]) => font ? { text, font } : { text }) }; };
  const iss = d.issue;
  set('A3', [['PO No.: ', f('A3', 0)], [d.po || '', black(f('A3', 1), true)]]);
  set('D3', [['CSR No.: ', f('D3', 0)], [d.csr, black(f('D3', 1), true)]]);
  ws.getCell('G3').value = `Issue date: ${+iss.slice(0, 4)}/${+iss.slice(5, 7)}/${+iss.slice(8, 10)}`;
  set('A4', [['Customer Fab/Name', f('A4', 0)], [': ', f('A4', 1)], [d.full, f('A4', 2)]]);
  set('A5', [['Customer Address:', f('A5', 0)], [' ' + d.addr, f('A5', 2)]]);
  ws.getCell('A7').value = d.items;
  ws.getCell('A9').value = `Make: ${d.eq.make}`; ws.getCell('D9').value = `Model: ${d.eq.model}`; ws.getCell('G9').value = `Tool Name: ${d.eq.tool}`;
  set('A10', [['S/N: ', f('A10', 0)], [d.eq.sn || '', black(f('A10', 1), true)]]);
  ws.getCell('D10').value = ` Equipment type: ${d.eq.type}`;
  const w = d.eq.warranty, box = on => on ? '■' : '□', red = { argb: 'FFFF0000' };
  set('G10', [['Warranty status:    ', f('G10', 0)], [box(w === 'in'), { ...(f('G10', 1) || {}), color: w === 'in' ? red : { theme: 1 } }], [' In       ', f('G10', 2)], [box(w === 'out'), { ...(f('G10', 3) || {}), color: w === 'out' ? red : { theme: 1 } }], [' Out', f('G10', 4)]]);
  ws.getCell('A12').value = d.details;
  // 人員列：範本有 15、16 兩列，超過時插入並修正下方合併儲存格
  const n = Math.max(d.rows.length, 2), extra = n - 2;
  if (extra > 0) {
    const tail = ['A17:I17', 'A18:E18', 'F18:I18', 'A19:I19', 'A20:I20', 'A21:I21'], hs = {};
    for (let r = 17; r <= 21; r++) hs[r] = ws.getRow(r).height;
    tail.forEach(m => ws.unMergeCells(m));
    ws.duplicateRow(16, extra, true);
    tail.forEach(m => ws.mergeCells(m.replace(/(\d+)/g, x => +x + extra)));
    for (let r = 17; r <= 21; r++) ws.getRow(r + extra).height = hs[r];
  }
  const cols = 'ABCDEFGHI'.split('');
  for (let i = 0; i < n; i++) {
    const r = 15 + i;
    if (i > 0) cols.forEach(c => { ws.getCell(c + r).style = JSON.parse(JSON.stringify(ws.getCell(c + 15).style)); });
    ws.getRow(r).height = ws.getRow(15).height;
    const x = d.rows[i];
    if (!x) { cols.forEach(c => { ws.getCell(c + r).value = null; }); continue; }
    const dt = s0 => new Date(Date.UTC(+s0.slice(0, 4), +s0.slice(5, 7) - 1, +s0.slice(8, 10)));
    ws.getCell('A' + r).value = i + 1;
    ws.getCell('B' + r).value = x.badge ? `${x.name} 卡號:${x.badge}` : x.name;
    ws.getCell('C' + r).value = dt(x.din); ws.getCell('D' + r).value = x.tin;
    ws.getCell('E' + r).value = dt(x.dout); ws.getCell('F' + r).value = x.tout;
    ws.getCell('G' + r).value = String(x.rest); ws.getCell('H' + r).value = String(x.trav);
    ws.getCell('I' + r).value = { formula: `(ROUNDDOWN((F${r}+(E${r}-C${r})-D${r})*24/0.5,0)*0.5)+H${r}-G${r}` };
  }
  ws.getCell('F' + (18 + extra)).value = { formula: `SUM(I15:I${14 + n})` };
  const out = await wb.xlsx.writeBuffer();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `${d.csr}_${nm('customers', d.cust)}_${nm('sites', d.site)}.xlsx`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast(again ? '已重新匯出' : `已匯出 ${d.csr}`);
  return true;
}
function renderSRLog() {
  const box = $('srLogList'); if (!box || !me) return;
  const list = Object.entries(srLog)
    .filter(([, x]) => isMgr() || x.by === me.uid || (x.rows || []).some(r => r.uid === me.uid)).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 20);
  box.innerHTML = list.length ? list.map(([k, x]) => `<div class="dr-leave-row"><span><b>${esc(k)}</b>　${esc(nm('customers', x.cust))}／${esc(nm('sites', x.site))}<span class="dr-hint">　${esc((x.eq || {}).tool || '')}　${esc((x.rows || []).map(r => r.name).filter((v, i, a) => a.indexOf(v) === i).join('、'))}</span></span><button type="button" class="btn btn-ghost btn-sm" data-sr-again="${esc(k)}">重新匯出</button></div>`).join('') : '<div class="dr-hint">尚未開立 Service Report</div>';
}

// ═════════════ 工作週報（主管格式：週報＋行程） ═════════════
function weekStart(d0) { const g = new Date(d0 + 'T00:00:00').getDay(); return addDays(d0, g === 0 ? -6 : 1 - g); }
function showWeekRange() {
  const ws = weekStart($('drWeekDay').value || today()), we = addDays(ws, 6);
  $('drWeekRange').value = `${ws.replace(/-/g, '/')}（一）～ ${we.slice(5).replace('-', '/')}（日）`;
  [ym(ws), ym(we)].forEach(watchMonth);
}
const md = d0 => `${+d0.slice(5, 7)}/${+d0.slice(8, 10)}`;
async function exportWeekly() {
  const ws = weekStart($('drWeekDay').value || today());
  let all;
  try { all = (await get(ref(db, 'reports'))).val() || {}; } catch (e) { toast('讀取日報失敗：' + e.message); return; }
  try { await loadExcelJS(); } catch (e) { toast(e.message); return; }
  const { wb } = buildWeekly(ExcelJS, { ws, today: today(), all, tracking, master, users, leaves, closures, holidays, workdays, srLog, offices: offices(), fab: fabData() });
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `GBG_Weekly_Report_售後服務_${ws.slice(5).replace('-', '')}.xlsx`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ═════════════ 管理：主檔與成員 ═════════════
let showOff = { customers: false, sites: false, products: false };
function renderMaster() {
  if (!$('drMCust') || !isMasterMgr()) return;
  const li = (coll, id, x, extra) => `<li class="${x.active === false ? 'off' : ''}"><span>${esc(x.name)}${extra ? `<span class="dr-hint">　${esc(extra)}</span>` : ''}${x.active === false ? '　<span class="dr-tag">已停用</span>' : ''}</span>
    <span style="display:flex;gap:4px;flex-shrink:0">${coll === 'sites' ? `<button class="btn btn-sm btn-ghost" data-addr="${id}">地址</button>` : ''}<button class="btn btn-sm ${x.active === false ? 'btn-ghost' : 'btn-danger'}" data-toggle="${coll}|${id}">${x.active === false ? '啟用' : '停用'}</button>${x.active === false ? `<button class="btn btn-sm btn-danger" data-mdel="${coll}|${id}">刪除</button>` : ''}</span></li>`;
  const sortN = o => Object.entries(o).sort((a, b) => a[1].name.localeCompare(b[1].name, 'zh-Hant'));
  const list = (coll, extraFn) => {
    const all = sortN(master[coll]), off = all.filter(([, x]) => x.active === false).length;
    const shown = all.filter(([, x]) => showOff[coll] || x.active !== false);
    return (shown.map(([id, x]) => li(coll, id, x, extraFn && extraFn(x))).join('') || '<li class="dr-hint">尚無資料</li>') +
      (off ? `<li class="dr-off-toggle"><button type="button" class="btn btn-ghost btn-sm" data-showoff="${coll}">${showOff[coll] ? '隱藏已停用' : `顯示已停用（${off}）`}</button></li>` : '');
  };
  $('drMCust').innerHTML = list('customers');
  $('drMSite').innerHTML = list('sites', x => `${nm('customers', x.cust)}｜${x.addr || '未填地址'}`);
  $('drMProd').innerHTML = list('products');
  if (!renderMaster.bound) {
    renderMaster.bound = true;
    $('drAdminHost').addEventListener('click', async e => {
      const so = e.target.closest('[data-showoff]');
      if (so) { showOff[so.dataset.showoff] = !showOff[so.dataset.showoff]; renderMaster(); return; }
      const md = e.target.closest('[data-mdel]');
      if (md && isMasterMgr()) { await deleteMaster(...md.dataset.mdel.split('|')); return; }
      const ab = e.target.closest('[data-addr]');
      if (ab && isMasterMgr()) {
        const x = master.sites[ab.dataset.addr];
        const v = prompt(`「${x.name}」的地址（可填門牌地址或 Google Plus Code，例如 VPM3+V5 萬丹村 南投縣名間鄉）`, x.addr || '');
        if (v === null) return;
        try { await update(ref(db, `master/sites/${ab.dataset.addr}`), { addr: v.trim() }); toast('地址已更新'); } catch (er) { toast('更新失敗：' + er.message); }
        return;
      }
      const b = e.target.closest('[data-toggle]'); if (!b || !isMasterMgr()) return;
      const [coll, id] = b.dataset.toggle.split('|'), x = master[coll][id];
      await update(ref(db, `master/${coll}/${id}`), { active: x.active === false });
    });
  }
}
// 刪除主檔：只允許刪除沒有被任何日報、待追蹤、成員設定使用的項目
async function deleteMaster(coll, id) {
  const x = master[coll][id]; if (!x) return;
  const field = { customers: 'cust', sites: 'site', products: 'prod' }[coll];
  toast('檢查是否有資料使用中…');
  let used = 0;
  try {
    const all = (await get(ref(db, 'reports'))).val() || {};
    Object.values(all).forEach(mo => Object.values(mo || {}).forEach(r => { if (r[field] === id) used++; }));
  } catch (er) { toast('檢查失敗：' + er.message); return; }
  const blockers = [];
  if (used) blockers.push(`${used} 筆日報`);
  const tr = Object.values(tracking).filter(t => t[field] === id).length; if (tr) blockers.push(`${tr} 件待追蹤`);
  if (coll === 'customers') { const n = Object.values(master.sites).filter(s0 => s0.cust === id).length; if (n) blockers.push(`${n} 個案場（請先刪除案場）`); }
  if (coll === 'sites') { const n = Object.values(users).filter(u => u.defaultOrigin === 'site:' + id).length; if (n) blockers.push(`${n} 位成員的預設起點`); }
  if (blockers.length) { alert(`「${x.name}」仍被 ${blockers.join('、')} 使用，無法刪除。\n保持「停用」即可，停用的項目預設不會顯示在清單中。`); return; }
  if (!confirm(`確定刪除「${x.name}」？刪除後無法復原。`)) return;
  try {
    const ups = { [`${coll}/${id}`]: null };
    if (coll === 'products') Object.entries(master.sites).forEach(([sid, s0]) => { if (s0.prod === id) ups[`sites/${sid}/prod`] = null; });
    await update(ref(db, 'master'), ups);
    toast(`已刪除「${x.name}」`);
  } catch (er) { toast('刪除失敗：' + er.message); }
}
function renderMembers() {
  const tb = $('drMembers'); if (!tb || !isAdmin()) return;
  const gi = $('drGNames');
  if (gi && document.activeElement !== gi) gi.value = gformNames().join(', ');
  const rfi = $('drRemindFrom');
  if (rfi && document.activeElement !== rfi) rfi.value = settings.remindFrom || '';
  const wt = $('drWeeklyTo');
  if (wt && document.activeElement !== wt) wt.value = (settings.weeklyTo || []).join(', ');
  { const c = mileCfg(), set0 = (id, v) => { const el = $(id); if (el && document.activeElement !== el) el.value = v; };
    set0('drMileFrom', c.from); set0('drMileTh', c.th); set0('drMileS', c.s); set0('drMileL', c.l); }
  const mt = $('drMonthlyTo');
  if (mt && document.activeElement !== mt) mt.value = (settings.monthlyTo || []).join(', ');
  const dt = $('drDigestTo');
  if (dt && document.activeElement !== dt) dt.value = (settings.digestTo || []).join(', ');
  const gs = $('drGKeyState'), k = gmapsKey();
  if (gs) gs.textContent = k ? `已設定（${k.slice(0, 4)}••••••${k.slice(-4)}）` : '尚未設定';
  if (!renderMembers.gbound) {
    renderMembers.gbound = true;
    $('drRemindSave').onclick = async () => {
      const v = $('drRemindFrom').value;
      try { await set(ref(db, 'settings/remindFrom'), v || ''); toast(v ? `未填提醒自 ${v} 起算` : '已清除，改為自本月 1 號起算'); } catch (er) { toast('儲存失敗：' + er.message); }
    };
    $('drWeeklyToSave').onclick = async () => {
      const list = [...new Set($('drWeeklyTo').value.split(/[,，、;；\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean))];
      const bad = list.filter(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
      if (bad.length) { toast('Email 格式不正確：' + bad.join('、')); return; }
      try { await set(ref(db, 'settings/weeklyTo'), list); toast(list.length ? `週報收件人已儲存（${list.length} 位）` : '已清空，週報將不自動寄出'); } catch (er) { toast('儲存失敗：' + er.message); }
    };
    $('drMileSave').onclick = async () => {
      const from = $('drMileFrom').value, th = parseFloat($('drMileTh').value), sv = parseFloat($('drMileS').value), lv = parseFloat($('drMileL').value);
      if ([th, sv, lv].some(x => isNaN(x) || x < 0 || x > 50)) { toast('請填 0～50 的數字'); return; }
      if (from && !confirm(`自 ${from} 起，油資里程每段單程未滿 ${th} 公里加 ${sv} 公里、${th} 公里以上加 ${lv} 公里，每日合計後無條件進位。\n確定儲存？（生效日前的日報不受影響）`)) return;
      try { await set(ref(db, 'settings/mileBuf'), { from: from || '', th, s: sv, l: lv }); toast(from ? `里程緩衝自 ${from} 起生效` : '已停用里程緩衝'); } catch (er) { toast('儲存失敗：' + er.message); }
    };
    $('drMonthlyToSave').onclick = async () => {
      const list = [...new Set($('drMonthlyTo').value.split(/[,，、;；\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean))];
      const bad = list.filter(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
      if (bad.length) { toast('Email 格式不正確：' + bad.join('、')); return; }
      try { await set(ref(db, 'settings/monthlyTo'), list); toast(list.length ? `月報收件人已儲存（${list.length} 位）` : '已清空，月報將不自動寄出'); } catch (er) { toast('儲存失敗：' + er.message); }
    };
    $('drDigestToSave').onclick = async () => {
      const list = [...new Set($('drDigestTo').value.split(/[,，、;；\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean))];
      const bad = list.filter(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
      if (bad.length) { toast('Email 格式不正確：' + bad.join('、')); return; }
      try { await set(ref(db, 'settings/digestTo'), list); toast(list.length ? `收件人已儲存（${list.length} 位）` : '已清空，將只寄給 Jason'); } catch (er) { toast('儲存失敗：' + er.message); }
    };
    $('drGKeySave').onclick = async () => {
      const v = $('drGKey').value.trim();
      if (!v) { toast('請輸入金鑰'); return; }
      if (!/^AIza[\w-]{30,}$/.test(v)) { toast('金鑰格式不正確，應為 AIza 開頭'); return; }
      try { await set(ref(db, 'settings/gmapsKey'), v); $('drGKey').value = ''; toast('金鑰已儲存'); } catch (er) { toast('儲存失敗：' + er.message); }
    };
    $('drGKeyClear').onclick = async () => {
      if (!gmapsKey() || !confirm('確定清除 Google 金鑰？清除後自動計算公里將無法使用。')) return;
      try { await set(ref(db, 'settings/gmapsKey'), ''); toast('金鑰已清除'); } catch (er) { toast('清除失敗：' + er.message); }
    };
    $('drGNamesSave').onclick = async () => {
      const list = [...new Set($('drGNames').value.split(/[,，、\n]/).map(x => x.trim()).filter(Boolean))];
      if (!list.length) { toast('名單不能為空'); return; }
      try { await set(ref(db, 'settings/gformNames'), list); toast('名單已儲存'); } catch (er) { toast('儲存失敗：' + er.message); }
    };
  }
  const o = offices();
  tb.innerHTML = Object.entries(users).filter(([, u]) => u.role === 'admin' || u.role === 'eng').map(([uid, u]) => `<tr>
    <td>${esc(u.name)}</td>
    <td><input class="dr-in" data-cname="${uid}" value="${esc(u.cname || '')}" placeholder="${esc(u.name)}"></td>
    <td><select class="dr-in" data-office-of="${uid}">${Object.entries(o).map(([k, x]) => `<option value="${k}" ${(u.office || 'tf') === k ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></td>
    <td><select class="dr-in" data-origin-of="${uid}"><option value="">依所屬辦公室</option><option value="custom" ${u.defaultOrigin === 'custom' ? 'selected' : ''}>自訂地點（例如住家附近）</option>${Object.entries(o).map(([k, x]) => `<option value="office:${k}" ${u.defaultOrigin === 'office:' + k ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}${Object.entries(master.sites).filter(([id, x]) => x.active !== false || u.defaultOrigin === 'site:' + id).sort((a, b) => (nm('customers', a[1].cust) + a[1].name).localeCompare(nm('customers', b[1].cust) + b[1].name, 'zh-Hant')).map(([id, x]) => `<option value="site:${id}" ${u.defaultOrigin === 'site:' + id ? 'selected' : ''}>${esc(nm('customers', x.cust))}／${esc(x.name)}</option>`).join('')}</select>
      <div data-origin-custom="${uid}" ${u.defaultOrigin === 'custom' ? '' : 'hidden'} style="margin-top:6px;display:flex;flex-direction:column;gap:6px"><input class="dr-in" data-oname="${uid}" placeholder="簡稱，例如 高雄住家" value="${esc(u.originName || '')}"><input class="dr-in" data-oaddr="${uid}" placeholder="地址：建議填路口或地標" value="${esc(u.originAddr || '')}"></div></td>
    <td><select class="dr-in" data-form-of="${uid}"><option value="">（不帶入）</option>${[...new Set([...gformNames(), ...(u.formName ? [u.formName] : [])])].map(n => `<option ${u.formName === n ? 'selected' : ''}>${n}</option>`).join('')}</select></td>
    <td><button class="btn btn-primary btn-sm" data-save-member="${uid}">儲存</button></td></tr>`).join('');
  if (!renderMembers.bound) {
    renderMembers.bound = true;
    tb.addEventListener('change', e => { const s0 = e.target.closest('[data-origin-of]'); if (s0) tb.querySelector(`[data-origin-custom="${s0.dataset.originOf}"]`).hidden = s0.value !== 'custom'; });
    tb.addEventListener('click', async e => {
      const b = e.target.closest('[data-save-member]'); if (!b) return;
      const uid = b.dataset.saveMember;
      const cname = tb.querySelector(`[data-cname="${uid}"]`).value.trim(), office = tb.querySelector(`[data-office-of="${uid}"]`).value;
      const formName = tb.querySelector(`[data-form-of="${uid}"]`).value;
      const defaultOrigin = tb.querySelector(`[data-origin-of="${uid}"]`).value;
      const originName = tb.querySelector(`[data-oname="${uid}"]`).value.trim(), originAddr = tb.querySelector(`[data-oaddr="${uid}"]`).value.trim();
      if (defaultOrigin === 'custom' && !originName) { toast('自訂地點請填簡稱'); return; }
      try { await update(ref(db, `users/${uid}`), { cname, office, formName, defaultOrigin, originName, originAddr }); toast('已儲存'); } catch (er) { toast('儲存失敗：' + er.message); }
    });
  }
}

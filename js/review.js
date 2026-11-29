// J Family v2.9 — 個人績效評估（考績）
// 資料節點：review/cfg/{期別}（開放設定、分組）、review/self/{期別}/{uid}（自評）、review/boss/{期別}/{uid}（主管評，公開後本人可讀）、review/ack/{期別}/{uid}（雙方確認）
// 權限：要填日報的成員（含主管）可用；助理、外部合作夥伴看不到；主管評分在公開前只有主管看得到
import { db, today } from './config.js';
import { ref, set, update, onValue, get } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { isBoss, isPartner, needsReport, tierOf } from './perm.js';
import { renderSurveyAdmin } from './survey-admin.js';
import { SCALE, PTS, GROUPS, TEMPLATES, keyOf, score, gradeOf, periodRange, periodLabel, METRIC_LABEL, METRIC_ORDER, fmtMetric, metrics } from './review-core.js';

const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
const PERIOD_RE = /^20\d{2}(H1|H2|TEST)$/;
let me = null, users = {}, cfg = {}, period = null;
let selfAll = {}, bossAll = {}, ackAll = {};       // 主管：全員；成員：只有自己
let myBoss = null, data = null, dataFor = null, viewUid = null, draft = null, bossDraft = null;
let bossSub = 'review';   // 主管頁籤內的分頁：review 考績、survey 滿意度問卷
const unsub = [];

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const canUse = u => !!u && !isPartner(u) && needsReport(u);
const md = d => d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : '';
const daysLeft = to => to ? Math.round((new Date(to + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 86400000) : null;
const fillers = () => Object.entries(users).filter(([, u]) => canUse(u)).sort((a, b) => tierOf(b[1]) - tierOf(a[1]) || String(a[1].name).localeCompare(String(b[1].name)));
const nameOf = uid => { const u = users[uid] || {}; return `${u.name || '—'}${u.cname ? '　' + u.cname : ''}`; };
const groupOf = uid => (cfg[period] && cfg[period].groups && cfg[period].groups[uid]) || (tierOf(users[uid]) >= 4 ? 'manager' : 'senior');
// 測試期只有主管看得到；正式期別排在測試期前面
const periods = () => Object.keys(cfg).filter(p => PERIOD_RE.test(p) && (isBoss(me) || !/TEST$/.test(p))).sort((a, b) => (/TEST$/.test(a) - /TEST$/.test(b)) || b.localeCompare(a));
function toast(m) { let t = $('rvToast'); if (!t) { t = document.createElement('div'); t.id = 'rvToast'; t.className = 'dr-toast'; document.body.appendChild(t); } t.textContent = m; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2400); }

export function startReview(user) {
  me = user;
  const tab = document.querySelector('.nav-tab[data-tab="review"]');
  // v2.9.2：頁籤只給主管；工程師（含主管自己的自評）從總覽提醒進入
  if (tab) tab.style.display = isBoss(me) ? '' : 'none';
  if (!canUse(me)) return;
  onValue(ref(db, 'review/cfg'), s => { cfg = s.val() || {}; if (!period || !cfg[period]) { period = periods()[0] || null; listenPeriod(); } render(); renderBanner(); }, () => {});
  bind();
}
export function setReviewUsers(u) { users = u || {}; dataFor = null; render(); renderBanner(); }
export function setReviewUser(u) { me = u; const tab = document.querySelector('.nav-tab[data-tab="review"]'); if (tab) tab.style.display = isBoss(me) ? '' : 'none'; render(); renderBanner(); }

function listenPeriod() {
  unsub.splice(0).forEach(f => f());
  selfAll = {}; bossAll = {}; ackAll = {}; myBoss = null; draft = null; bossDraft = null; dataFor = null;
  if (!period) return;
  if (isBoss(me)) {
    unsub.push(onValue(ref(db, `review/self/${period}`), s => { selfAll = s.val() || {}; render(); renderBanner(); }, () => {}));
    unsub.push(onValue(ref(db, `review/boss/${period}`), s => { bossAll = s.val() || {}; render(); }, () => {}));
    unsub.push(onValue(ref(db, `review/ack/${period}`), s => { ackAll = s.val() || {}; render(); }, () => {}));
  } else {
    unsub.push(onValue(ref(db, `review/self/${period}/${me.uid}`), s => { selfAll = { [me.uid]: s.val() }; render(); renderBanner(); }, () => {}));
    unsub.push(onValue(ref(db, `review/ack/${period}/${me.uid}`), s => { ackAll = { [me.uid]: s.val() }; render(); }, () => {}));
    // 主管評分公開前，規則不允許讀取：讀不到就當作尚未公開
    const p0 = period;
    const watchBoss = () => unsub.push(onValue(ref(db, `review/boss/${p0}/${me.uid}`), s => { myBoss = s.val(); render(); renderBanner(); }, () => {
      myBoss = null; render(); renderBanner();
      // 尚未公開時讀取會被拒絕、監聽會中止：每分鐘重試一次，公開後自動出現
      const h = setTimeout(() => { if (period === p0) watchBoss(); }, 60000); unsub.push(() => clearTimeout(h));
    }));
    watchBoss();
  }
}

// ── 系統參考數據（瀏覽器即時計算，算法與 2026 年終考績表相同）──
async function loadData() {
  if (dataFor === period) return;
  const key = period; dataFor = period; data = null;
  const { from, to } = periodRange(period);
  const months = []; for (let d = new Date(from.slice(0, 7) + '-01T00:00:00'); ; d.setMonth(d.getMonth() + 1)) { const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; if (m > to.slice(0, 7)) break; months.push(m); }
  const g = async p => { try { return (await get(ref(db, p))).val() || {}; } catch { return {}; } };
  const [reps, holidays, workdays, closures, leaves, tracking, master, settings] = await Promise.all([
    Promise.all(months.map(m => g('reports/' + m))), g('holidays'), g('workdays'), g('closures'), g('leave'), g('tracking'), g('master'), g('settings')]);
  if (key !== period) return;
  const reports = {}; reps.forEach(m => Object.assign(reports, m));
  const yd = (() => { const d = new Date(today() + 'T00:00:00'); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const end = to < today() ? to : yd;   // 期間未結束時算到昨天
  const newUids = new Set(Object.keys(users).filter(uid => (cfg[period].groups || {})[uid] === 'junior'));
  data = { from, to: end, users, reports, holidays, workdays, closures, leaves, tracking, master, remindFrom: settings.remindFrom, newUids, cache: {} };
  render();
}
function metricsOf(uid) {
  if (!data) return null;
  if (!data.cache[uid]) data.cache[uid] = metrics({ ...data, uid });
  return data.cache[uid];
}

// ── 總覽提醒：用文字連結；自評送出後只留一行小字可回頭查看；結果公開後提醒確認 ──
function renderBanner() {
  const box = $('rvDash'); if (!box || !me || !canUse(me)) { if (box) box.innerHTML = ''; return; }
  const out = [];
  const p = period, c = p && cfg[p];
  if (c && !/TEST$/.test(p)) {
    const mine = selfAll[me.uid] || {}, ack = ackAll[me.uid] || {};
    const dl = daysLeft(c.to), left = dl === null ? '' : dl > 0 ? `，還有 ${dl} 天` : dl === 0 ? '，今天截止' : '';
    if (!isBoss(me) && myBoss && myBoss.published && !ack.self) {
      out.push(`<div class="sv-banner rv-banner"><div><b>📋 ${esc(periodLabel(p))}個人績效評估結果已公開</b>
        <div class="dr-hint">請 <a href="#" class="rv-link" data-rv-go="me">查看評估結果並按確認</a>。—— Hana</div></div></div>`);
    } else if (c.open === true && !mine.submitted) {
      out.push(`<div class="sv-banner rv-banner"><div><b>📋 ${esc(periodLabel(p))}個人績效自評開放中${c.to ? `（至 ${md(c.to)}${left}）` : ''}</b>
        <div class="dr-hint"><a href="#" class="rv-link" data-rv-go="me">點這裡填寫自評</a>，約 15 分鐘${mine.items ? '（已有暫存）' : ''}。自評記名、送出後由主管評核，和匿名的滿意度問卷完全分開。—— Hana</div></div></div>`);
    } else if (mine.submitted && !(myBoss && myBoss.published && ack.self)) {
      out.push(`<div class="dr-hint rv-mini">📋 ${esc(periodLabel(p))}自評已送出（<a href="#" class="rv-link" data-rv-go="me">查看</a>）</div>`);
    }
  }
  if (isBoss(me) && c && c.open === true) {
    const all = fillers(), n = all.filter(([uid]) => selfAll[uid] && selfAll[uid].submitted).length;
    out.push(`<div class="sv-banner rv-banner"><div><b>📋 ${esc(periodLabel(p))}自評進度：已送出 ${n}／${all.length} 人</b>
      <div class="dr-hint">到 <a href="#" class="rv-link" data-rv-go="boss">📋 考績及問卷</a> 查看並評分。—— Hana</div></div></div>`);
  }
  box.innerHTML = out.join('');
}

// ── 畫面 ──
function render() {
  const host = $('panel-review'); if (!host || !me || !canUse(me)) return;
  const subs = isBoss(me) ? `<div class="rv-subs" role="tablist"><button type="button" class="rv-sub${bossSub === 'review' ? ' on' : ''}" data-rv-sub="review" role="tab" aria-selected="${bossSub === 'review'}">考績</button><button type="button" class="rv-sub${bossSub === 'survey' ? ' on' : ''}" data-rv-sub="survey" role="tab" aria-selected="${bossSub === 'survey'}">滿意度問卷</button></div>` : `<div class="rv-back"><a href="#" class="rv-link" data-rv-back="1">← 回總覽</a></div>`;
  if (isBoss(me) && bossSub === 'survey') { host.innerHTML = subs + '<div id="svAdminHost"></div>'; renderSurveyAdmin(); return; }
  if (!period) { host.innerHTML = subs + `<div class="card"><div class="empty-state"><div class="icon">📋</div>目前沒有考績期別。每年 6/1、12/1 會由 24 小時 PC 自動開放。</div>${isBoss(me) ? createForm() : ''}</div>`; return; }
  if (dataFor !== period) loadData();
  const c = cfg[period];
  const st = c.open === true ? `<span class="sv-tag sv-tag-open">自評開放中</span>　至 ${md(c.to)}` : '<span class="sv-tag">自評已截止</span>';
  const r = periodRange(period);
  const head = `<div class="card rv-head"><div><h2>📋 ${esc(periodLabel(period))}個人績效評估</h2>
    <div class="dr-hint">評估期間 ${r.from.replace(/-/g, '/')}～${r.to.replace(/-/g, '/')}（系統數據從 J Family 啟用日起算）　${st}</div></div>
    ${periods().length > 1 ? `<select class="dr-in rv-sel" id="rvPeriod" aria-label="期別">${periods().map(p => `<option value="${p}" ${p === period ? 'selected' : ''}>${esc(periodLabel(p))}</option>`).join('')}</select>` : ''}</div>`;
  if (isBoss(me)) {
    if (!viewUid || !users[viewUid]) viewUid = null;
    const ctl = `<div class="card rv-ctl"><span class="dr-hint">期別管理（只限主管）：</span>
      ${c.open === true ? `<button type="button" class="btn btn-ghost btn-sm" data-rv="closeP">截止自評</button>` : `<button type="button" class="btn btn-ghost btn-sm" data-rv="openP">開放自評</button>`}
      <label class="dr-hint">期限 <input type="date" class="dr-in rv-date" id="rvTo" value="${esc(c.to || '')}"></label><button type="button" class="btn btn-ghost btn-sm" data-rv="setTo">更新期限</button>
      ${/TEST$/.test(period) ? `<button type="button" class="btn btn-ghost btn-sm" data-rv="wipeP">刪除此測試期</button>` : ''}
      <details class="rv-new"><summary class="dr-hint">建立其他期別</summary>${createForm()}</details></div>`;
    host.innerHTML = subs + head + ctl + bossSummary() + (viewUid ? personCard(viewUid, true) : '');
  } else {
    host.innerHTML = subs + head + personCard(me.uid, false);
  }
}

function createForm() {
  const t = today(), np = t.slice(0, 4) + (+t.slice(5, 7) <= 6 ? 'H1' : 'H2');
  return `<div class="dr-grid" style="margin-top:12px"><div class="form-group"><label>期別（測試用 2026TEST）</label><input class="dr-in" id="rvNewP" value="${np}"></div>
    <div class="form-group"><label>自評期限</label><input type="date" class="dr-in" id="rvNewTo"></div></div>
    <button type="button" class="btn btn-primary btn-sm" data-rv="createP">建立並開放</button>`;
}
function scaleLegend() {
  return `<details class="rv-legend"><summary>分數說明</summary><table class="data-table"><tbody>${SCALE.map(s => `<tr><td>${s.label}</td><td>${s.pts} 點</td><td>${s.desc}</td></tr>`).join('')}
    <tr><td colspan="3" class="dr-hint">構面取平均後依權重加總；A ≥ 90／B 75～89／C 60～74／D &lt; 60。全部「3 達標」＝80 分（B），要有「5 卓越」才可能到 A。</td></tr></tbody></table></details>`;
}

function chips(name, val, disabled) {
  return `<div class="rv-chips" role="radiogroup">${[5, 4, 3, 2, 1].map(v => `<button type="button" class="rv-chip${val === v ? ' on' : ''}" data-rv-chip="${name}" data-v="${v}" ${disabled ? 'disabled' : ''} aria-pressed="${val === v}" title="${esc(SCALE.find(s => s.v === v).label)}">${v}</button>`).join('')}</div>`;
}

function metricsBlock(uid, group) {
  const m = metricsOf(uid);
  if (!m) return `<div class="card"><div class="empty-state">計算系統數據中...</div></div>`;
  const keys = METRIC_ORDER.filter(k => !(k === 'coNew' && group === 'junior'));
  return `<div class="card"><div class="card-title"><span>一、系統參考數據（${m.from.replace(/-/g, '/')}～${m.to.replace(/-/g, '/')}）</span></div>
    <p class="dr-hint" style="margin-bottom:10px">僅供參考，不直接換算分數。工時與案件數受案場分配影響；依法請假不作為扣分依據。</p>
    <div class="rv-metrics">${keys.map(k => `<div><span>${esc(METRIC_LABEL[k])}</span><b>${fmtMetric(k, m[k])}</b></div>`).join('')}</div>
    ${m.unf.length ? `<div class="dr-hint" style="margin-top:8px">未填日期：${m.unf.map(md).join('、')}</div>` : ''}
    <div class="dr-hint" style="margin-top:6px">主要案場：${esc(m.top || '—')}</div></div>`;
}

function personCard(uid, asBoss) {
  const group = groupOf(uid), T = TEMPLATES[group];
  const self = selfAll[uid] || {}, isMine = uid === me.uid;
  const useDraft = isMine && draft && !self.submitted;   // 已送出就以資料庫為準
  const sItems = useDraft ? draft.items : (self.items || {});
  const boss = asBoss ? (bossDraft && bossDraft.uid === uid ? bossDraft : { ...(bossAll[uid] || {}), uid }) : (myBoss || null);
  const bItems = (boss && boss.items) || {}, bEx = (boss && boss.ex) || {};
  const open = cfg[period].open === true, locked = !!self.submitted || !open;
  const selfEditable = isMine && !locked;
  const showBoss = asBoss ? !isMine : !!(myBoss && myBoss.published);   // 主管本人的主管評由總經理評（匯出 Excel）
  const bossEditable = asBoss && !isMine;
  const sS = score(group, sItems), bS = score(group, bItems);
  const rows = T.map((d, di) => `<tr class="rv-dim"><td>${d.code}.</td><td>${esc(d.name)}</td><td>${Math.round(d.w * 100)}%</td>
      <td class="rv-num">${sS.dims[di].avg === null ? '—' : sS.dims[di].avg.toFixed(1)}</td>${showBoss ? `<td class="rv-num">${bS.dims[di].avg === null ? '—' : bS.dims[di].avg.toFixed(1)}</td><td></td>` : ''}</tr>` +
    d.items.map(it => { const k = keyOf(it.id); return `<tr><td>${it.id}</td><td>${esc(it.name)}${it.ref.length ? `<div class="dr-hint">參考：${it.ref.map(x => esc(METRIC_LABEL[x].trim())).join('、')}</div>` : '<div class="dr-hint">依具體事例評分</div>'}</td><td></td>
      <td>${chips('s:' + k, sItems[k], !selfEditable)}</td>
      ${showBoss ? `<td>${chips('b:' + k, bItems[k], !bossEditable)}</td><td>${bossEditable ? `<textarea class="dr-in rv-ex" data-rv-ex="${k}" rows="2" placeholder="具體事例（必填）">${esc(bEx[k] || '')}</textarea>` : `<div class="rv-ex-ro">${esc(bEx[k] || '')}</div>`}</td>` : ''}</tr>`; }).join('')).join('');
  const tot = `<tr class="rv-tot"><td colspan="3">總分／等第</td><td class="rv-num">${sS.total ?? '—'}<div class="dr-hint">${sS.grade || '自評未完成'}</div></td>${showBoss ? `<td class="rv-num">${bS.total ?? '—'}<div class="dr-hint">${bS.grade || '主管評未完成'}</div></td><td>${sS.total !== null && bS.total !== null ? `自評−主管評：${(Math.round((sS.total - bS.total) * 10) / 10).toFixed(1)}` : ''}</td>` : ''}</tr>`;
  const goals = useDraft ? draft.goals : (self.goals || '');
  const selfBlock = `<div class="rv-field"><label>2027 年個人目標（3 項以內）${isMine ? '' : '（本人填寫）'}</label>${selfEditable ? `<textarea class="dr-in" id="rvGoals" rows="3" maxlength="2000">${esc(goals)}</textarea>` : `<div class="rv-ro">${esc(goals) || '—'}</div>`}</div>`;
  const bf = (k, label) => `<div class="rv-field"><label>${label}</label>${bossEditable ? `<textarea class="dr-in" data-rv-bf="${k}" rows="3">${esc((boss && boss[k]) || '')}</textarea>` : `<div class="rv-ro">${esc((boss && boss[k]) || '') || '—'}</div>`}</div>`;
  const bossFields = showBoss ? (group === 'senior' ? bf('early', '2026/1～9 月重大事例') : '') + bf('pros', '主要優點') + bf('cons', '待改善事項') : '';
  const ack = ackAll[uid] || {};
  let actions = '';
  if (selfEditable) actions = `<div class="rv-acts"><button type="button" class="btn btn-ghost" data-rv="saveSelf">暫存</button><button type="button" class="btn btn-primary" data-rv="submitSelf">送出自評</button><span class="dr-hint">送出後不能修改；截止前未送出的暫存也會保留給主管參考</span></div>`;
  else if (isMine && self.submitted) actions = `<div class="dr-hint rv-acts">自評已於 ${esc(self.submittedAt || '')} 送出。</div>`;
  if (!asBoss && myBoss && myBoss.published) actions += ack.self ? `<div class="dr-hint rv-acts">你已於 ${esc(ack.self)} 確認評估結果。</div>` : `<div class="rv-acts"><button type="button" class="btn btn-primary" data-rv="ackSelf">我已了解並確認評估結果</button><span class="dr-hint">面談後按下，取代簽名</span></div>`;
  if (bossEditable) actions += `<div class="rv-acts"><button type="button" class="btn btn-primary" data-rv="saveBoss">儲存主管評</button>
      ${boss && boss.published ? `<button type="button" class="btn btn-ghost" data-rv="unpub">取消公開</button>` : `<button type="button" class="btn btn-ghost" data-rv="pub">公開給本人（面談時）</button>`}
      ${self.submitted ? `<button type="button" class="btn btn-ghost" data-rv="reopen">退回自評修改</button>` : ''}
      <span class="dr-hint">${boss && boss.published ? '已公開，本人看得到主管評。' : '尚未公開，本人看不到主管評。'}${ack.self ? `　本人已於 ${esc(ack.self)} 確認。` : ''}${ack.boss ? `　主管已於 ${esc(ack.boss)} 確認。` : ''}</span>
      ${boss && boss.published && !ack.boss ? `<button type="button" class="btn btn-ghost" data-rv="ackBoss">主管確認</button>` : ''}</div>`;
  if (asBoss && isMine) actions += `<div class="dr-hint rv-acts">主管本人的評核由總經理進行：請按上方「匯出 Excel」，把你的分頁交給總經理評分。</div>`;
  const groupSel = asBoss ? `<select class="dr-in rv-gsel" data-rv-group="${uid}" aria-label="組別">${Object.entries(GROUPS).map(([k, v]) => `<option value="${k}" ${k === group ? 'selected' : ''}>${v}</option>`).join('')}</select>` : `<span class="sv-tag">${GROUPS[group]}</span>`;
  return `<div class="rv-person">
    <div class="card rv-who"><b>${esc(nameOf(uid))}</b>${groupSel}${asBoss ? `<span class="dr-hint">自評：${self.submitted ? '已送出' : self.items ? '暫存中' : '未填'}</span>` : ''}</div>
    ${metricsBlock(uid, group)}
    <div class="card"><div class="card-title"><span>二、評分</span></div>${scaleLegend()}
      <div style="overflow-x:auto"><table class="data-table rv-table"><thead><tr><th></th><th>評核項目</th><th>權重</th><th>自評</th>${showBoss ? `<th>主管評</th><th>具體事例</th>` : ''}</tr></thead><tbody>${rows}${tot}</tbody></table></div>
      ${selfBlock}${bossFields}${actions}</div></div>`;
}

function bossSummary() {
  const list = fillers();
  const rows = list.map(([uid]) => {
    const g = groupOf(uid), s = selfAll[uid] || {}, b = bossAll[uid] || {}, a = ackAll[uid] || {};
    const sS = score(g, s.items), bS = score(g, b.items), isMe = uid === me.uid;
    const diff = sS.total !== null && bS.total !== null ? Math.round((sS.total - bS.total) * 10) / 10 : null;
    return `<tr class="${uid === viewUid ? 'rv-cur' : ''}"><td><a href="#" data-rv-view="${uid}">${esc(nameOf(uid))}</a></td><td>${GROUPS[g]}</td>
      <td>${s.submitted ? '<span class="sv-tag sv-tag-open">已送出</span>' : s.items ? '<span class="sv-tag sv-tag-new">暫存</span>' : '<span class="sv-tag">未填</span>'}</td>
      <td class="rv-num">${sS.total ?? '—'}</td><td class="rv-num">${isMe ? '總經理評' : bS.total ?? '—'}</td><td>${isMe ? '' : esc(bS.grade || '')}</td>
      <td class="rv-num${diff !== null && Math.abs(diff) >= 10 ? ' rv-warn' : ''}">${diff === null ? '' : (diff > 0 ? '+' : '') + diff.toFixed(1)}</td>
      <td>${isMe ? '' : b.published ? '已公開' : '—'}</td><td>${a.self ? '本人✔' : ''}${a.boss ? ' 主管✔' : ''}</td></tr>`;
  }).join('');
  return `<div class="card"><div class="card-title"><span>全員總表（只限主管）</span><button type="button" class="btn btn-ghost btn-sm" data-rv="export">匯出 Excel</button></div>
    <p class="dr-hint" style="margin-bottom:10px">點姓名開啟評估表。組別預設為資深組，新進同仁請在評估表上方改為「新進組」。自評與主管評相差 10 分以上標黃，建議面談時優先討論。助理不列入。</p>
    <div style="overflow-x:auto"><table class="data-table"><thead><tr><th>姓名</th><th>組別</th><th>自評</th><th>自評總分</th><th>主管評總分</th><th>等第</th><th>差距</th><th>公開</th><th>確認</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

// ── 互動 ──
function bind() {
  if (bind.done) return; bind.done = true;
  window.addEventListener('jf-survey-admin', () => { if (!isBoss(me)) return; bossSub = 'survey'; window.switchTab('review', document.querySelector('.nav-tab[data-tab="review"]')); render(); });
  document.addEventListener('click', async e => {
    const go = e.target.closest('[data-rv-go]');
    if (go) {
      e.preventDefault();
      if (go.dataset.rvGo === 'me') { viewUid = isBoss(me) ? me.uid : null; bossSub = 'review'; }
      window.switchTab('review', document.querySelector('.nav-tab[data-tab="review"]'));
      render(); window.scrollTo?.(0, 0); return;
    }
    const sub = e.target.closest('[data-rv-sub]');
    if (sub) { bossSub = sub.dataset.rvSub; render(); return; }
    if (e.target.closest('[data-rv-back]')) { e.preventDefault(); window.switchTab('dashboard', document.querySelector('.nav-tab[data-tab="dashboard"]')); return; }
    const host = $('panel-review'); if (!host || !host.contains(e.target)) return;
    const v = e.target.closest('[data-rv-view]');
    if (v) { e.preventDefault(); viewUid = viewUid === v.dataset.rvView ? null : v.dataset.rvView; bossDraft = null; render(); $('panel-review').querySelector('.rv-person')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    const ch = e.target.closest('[data-rv-chip]');
    if (ch && !ch.disabled) {
      const [who, k] = ch.dataset.rvChip.split(':'), val = +ch.dataset.v;
      if (who === 's') { draft = draft || { items: { ...((selfAll[me.uid] || {}).items || {}) }, goals: ($('rvGoals') || {}).value ?? (selfAll[me.uid] || {}).goals ?? '' }; draft.goals = $('rvGoals') ? $('rvGoals').value : draft.goals; draft.items[k] = val; }
      else { ensureBossDraft(); captureBoss(); bossDraft.items[k] = val; }
      render(); return;
    }
    const b = e.target.closest('[data-rv]'); if (!b) return;
    try { await action(b.dataset.rv); } catch (ex) { toast('操作失敗：' + (ex && ex.message ? ex.message : ex)); }
  });
  document.addEventListener('input', e => {
    if (e.target.id === 'rvGoals') { draft = draft || { items: { ...((selfAll[me.uid] || {}).items || {}) }, goals: '' }; draft.goals = e.target.value; }
    else if (e.target.closest('[data-rv-ex],[data-rv-bf]')) { ensureBossDraft(); captureBoss(); }
  });
  document.addEventListener('change', async e => {
    if (e.target.id === 'rvPeriod') { period = e.target.value; viewUid = null; listenPeriod(); render(); renderBanner(); return; }
    const g = e.target.closest('[data-rv-group]');
    if (g && isBoss(me)) { try { await set(ref(db, `review/cfg/${period}/groups/${g.dataset.rvGroup}`), g.value); dataFor = null; toast('已更新組別'); } catch (ex) { toast('更新失敗：' + ex.message); } }
  });
}
function ensureBossDraft() { if (!bossDraft || bossDraft.uid !== viewUid) { const cur = bossAll[viewUid] || {}; bossDraft = { ...cur, uid: viewUid, items: { ...(cur.items || {}) }, ex: { ...(cur.ex || {}) } }; } }
function captureBoss() {
  if (!bossDraft) return;
  document.querySelectorAll('[data-rv-ex]').forEach(t => { bossDraft.ex[t.dataset.rvEx] = t.value; });
  document.querySelectorAll('[data-rv-bf]').forEach(t => { bossDraft[t.dataset.rvBf] = t.value; });
}
async function action(a) {
  const now = new Date().toLocaleString('zh-TW', { hour12: false });
  if (a === 'saveSelf' || a === 'submitSelf') {
    const cur = selfAll[me.uid] || {}, items = draft ? draft.items : (cur.items || {});
    const goals = ($('rvGoals') ? $('rvGoals').value : (draft ? draft.goals : cur.goals || '')).slice(0, 2000);
    if (a === 'submitSelf') {
      const miss = TEMPLATES[groupOf(me.uid)].flatMap(d => d.items).filter(i => !items[keyOf(i.id)]);
      if (miss.length) { toast(`還有 ${miss.length} 項沒有評分（${miss.map(i => i.id).join('、')}）`); return; }
      if (!goals.trim()) { toast('請填寫 2027 年個人目標'); $('rvGoals')?.focus(); return; }
      if (!confirm('送出後不能修改，確定送出自評？')) return;
    }
    await set(ref(db, `review/self/${period}/${me.uid}`), { items, goals, submitted: a === 'submitSelf', updatedAt: now, ...(a === 'submitSelf' ? { submittedAt: now } : {}) });
    draft = null; toast(a === 'submitSelf' ? '自評已送出，謝謝！' : '已暫存');
  } else if (a === 'saveBoss' || a === 'pub' || a === 'unpub') {
    ensureBossDraft(); captureBoss();
    const g = groupOf(viewUid), its = TEMPLATES[g].flatMap(d => d.items);
    if (a === 'pub') {
      const miss = its.filter(i => !bossDraft.items[keyOf(i.id)]), noEx = its.filter(i => !String(bossDraft.ex[keyOf(i.id)] || '').trim());
      if (miss.length) { toast(`還有 ${miss.length} 項主管評沒有評分`); return; }
      if (noEx.length) { toast(`還有 ${noEx.length} 項沒有寫具體事例（${noEx.map(i => i.id).join('、')}）`); return; }
      if (!confirm('公開後本人就看得到主管評分與評語。確定在面談時公開？')) return;
    }
    const { uid, ...rest } = bossDraft;
    const out = { ...rest, updatedAt: now };
    if (a === 'pub') { out.published = true; out.publishedAt = now; }
    if (a === 'unpub') out.published = false;
    await set(ref(db, `review/boss/${period}/${viewUid}`), out);
    bossDraft = null; toast(a === 'pub' ? '已公開給本人' : a === 'unpub' ? '已取消公開' : '已儲存');
  } else if (a === 'reopen') {
    if (!confirm('退回後本人可以修改自評並重新送出。確定退回？')) return;
    await update(ref(db, `review/self/${period}/${viewUid}`), { submitted: false });
    toast('已退回');
  } else if (a === 'ackSelf') {
    await set(ref(db, `review/ack/${period}/${me.uid}/self`), today()); toast('已確認');
  } else if (a === 'ackBoss') {
    await set(ref(db, `review/ack/${period}/${viewUid}/boss`), today()); toast('已確認');
  } else if (a === 'export') { await exportXlsx(); return; }
  else if (a === 'createP') {
    const np = String($('rvNewP').value || '').trim().toUpperCase();
    if (!PERIOD_RE.test(np)) { toast('期別格式：2026H1、2026H2，測試用 2026TEST'); return; }
    if (cfg[np]) { toast('這個期別已經存在'); return; }
    // 分組沿用上一期
    const prev = periods()[0], groups = prev && cfg[prev].groups ? { ...cfg[prev].groups } : {};
    await set(ref(db, `review/cfg/${np}`), { open: true, to: $('rvNewTo').value || '', groups, ver: 1 });
    period = np; viewUid = null; listenPeriod(); toast('已建立並開放');
  } else if (a === 'openP') { await update(ref(db, `review/cfg/${period}`), { open: true }); toast('已開放自評'); }
  else if (a === 'closeP') { if (!confirm('截止後工程師不能再修改自評（主管仍可評分）。確定截止？')) return; await update(ref(db, `review/cfg/${period}`), { open: false, closedAt: today() }); toast('已截止'); }
  else if (a === 'setTo') { await update(ref(db, `review/cfg/${period}`), { to: $('rvTo').value || '' }); toast('已更新期限'); }
  else if (a === 'wipeP') {
    if (!/TEST$/.test(period) || !confirm(`確定刪除 ${period} 的所有考績測試資料？`)) return;
    const p = period;
    await Promise.all(['self', 'boss', 'ack', 'cfg'].map(k => set(ref(db, `review/${k}/${p}`), null)));
    period = null; viewUid = null; toast('已刪除');
  }
  render(); renderBanner();
}

// ── 匯出 Excel（總表＋每人一頁）──
function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = EXCELJS_URL; s.onload = res; s.onerror = () => rej(new Error('Excel 元件載入失敗')); document.head.appendChild(s); });
}
async function exportXlsx() {
  if (!isBoss(me)) return;
  await loadExcelJS();
  if (!data) { toast('系統數據計算中，請稍候再匯出'); return; }
  const wb = new ExcelJS.Workbook(), F = { name: 'Microsoft YaHei Light', size: 11 };
  const NAVY = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } }, YEL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
  const thin = { style: 'thin', color: { argb: 'FFA6A6A6' } }, box = { top: thin, left: thin, bottom: thin, right: thin };
  const sum = wb.addWorksheet('總表');
  sum.addRow([`${periodLabel(period)}個人績效評估　總表`]).font = { ...F, size: 14, bold: true };
  const hd = sum.addRow(['姓名', '組別', '自評', '自評總分', '主管評總分', '等第', '差距']);
  hd.eachCell(c => { c.fill = NAVY; c.font = { ...F, bold: true, color: { argb: 'FFFFFFFF' } }; c.border = box; });
  const used = new Set(['總表']);
  for (const [uid] of fillers()) {
    const g = groupOf(uid), s = selfAll[uid] || {}, b = uid === me.uid ? {} : (bossAll[uid] || {}), sS = score(g, s.items), bS = score(g, b.items);
    const r = sum.addRow([nameOf(uid), GROUPS[g], s.submitted ? '已送出' : s.items ? '暫存' : '未填', sS.total, uid === me.uid ? '（總經理評）' : bS.total, uid === me.uid ? '' : bS.grade, sS.total !== null && bS.total !== null ? Math.round((sS.total - bS.total) * 10) / 10 : null]);
    r.eachCell({ includeEmpty: true }, c => { c.font = F; c.border = box; });
    let nm = (users[uid].name || uid).replace(/[\\/?*[\]:]/g, '').slice(0, 28); while (used.has(nm)) nm += '_'; used.add(nm);
    const ws = wb.addWorksheet(nm);
    ws.addRow([`${periodLabel(period)}個人績效評估表　${nameOf(uid)}（${GROUPS[g]}）`]).font = { ...F, size: 14, bold: true };
    const m = metricsOf(uid);
    ws.addRow([`系統參考數據　${m.from}～${m.to}（僅供參考，不直接換算分數）`]).font = { ...F, bold: true };
    METRIC_ORDER.filter(k => !(k === 'coNew' && g === 'junior')).forEach(k => { const rr = ws.addRow([METRIC_LABEL[k], fmtMetric(k, m[k])]); rr.eachCell(c => { c.font = F; c.border = box; }); });
    ws.addRow([]);
    const evalBy = uid === me.uid ? '總經理評' : '主管評';
    const h2 = ws.addRow(['項目', '評核內容', '權重', '自評', evalBy, '具體事例']);
    h2.eachCell(c => { c.fill = NAVY; c.font = { ...F, bold: true, color: { argb: 'FFFFFFFF' } }; c.border = box; });
    TEMPLATES[g].forEach(d => {
      const dr = ws.addRow([d.code + '.', d.name, d.w]); dr.getCell(3).numFmt = '0%'; dr.eachCell({ includeEmpty: true }, c => { c.font = { ...F, bold: true }; c.border = box; });
      d.items.forEach(it => { const k = keyOf(it.id), bv = b.items && b.items[k];
        const rr = ws.addRow([it.id, it.name, '', s.items && s.items[k] ? SCALE.find(x => x.v === s.items[k]).label : '', bv ? SCALE.find(x => x.v === bv).label : '', (b.ex && b.ex[k]) || '']);
        rr.eachCell({ includeEmpty: true }, c => { c.font = F; c.border = box; c.alignment = { wrapText: true, vertical: 'middle' }; });
        if (uid === me.uid) { rr.getCell(5).fill = YEL; rr.getCell(6).fill = YEL; } });
    });
    const tr = ws.addRow(['', '總分／等第', '', sS.total !== null ? `${sS.total}（${sS.grade}）` : '', uid === me.uid ? '' : bS.total !== null ? `${bS.total}（${bS.grade}）` : '', '']);
    tr.eachCell({ includeEmpty: true }, c => { c.font = { ...F, bold: true }; c.border = box; });
    ws.addRow([]);
    [['2027 年個人目標', s.goals], ...(g === 'senior' && uid !== me.uid ? [['2026/1～9 月重大事例', b.early]] : []), ['主要優點', b.pros], ['待改善事項', b.cons]].forEach(([l, v]) => {
      const rr = ws.addRow([l, v || '']); rr.getCell(1).font = { ...F, bold: true }; rr.getCell(2).font = F; rr.getCell(2).alignment = { wrapText: true, vertical: 'top' }; ws.mergeCells(rr.number, 2, rr.number, 6); rr.height = 48;
      if (uid === me.uid && l !== '2027 年個人目標') rr.getCell(2).fill = YEL;
    });
    if (uid === me.uid) ws.addRow(['黃底欄位請總經理填寫。分數：5 卓越／4 優良／3 達標／2 待改善／1 未達標']).font = { ...F, size: 9, color: { argb: 'FF404040' } };
    [7, 44, 8, 12, 12, 46].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  }
  [20, 10, 10, 10, 12, 12, 10].forEach((w, i) => { sum.getColumn(i + 1).width = w; });
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `${period}_個人績效評估.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('已匯出');
}

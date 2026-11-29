// J Family v2.8 — 員工滿意度問卷：總覽提醒、主管管理與結果
// 資料節點：survey/cfg/{期別}、survey/keys/{期別}（通關碼，只限主管）、survey/count/{期別}、survey/resp/{期別}/{通關碼}/{隨機編號}
import { db, today } from './config.js';
import { ref, set, update, remove, onValue, get } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { isBoss, isPartner, needsReport, tierOf } from './perm.js';
import { QUESTIONS, INDICATORS, MIN_SHOW, FAV_ALERT, PERIOD_RE, periodLabel, isTestPeriod, randomPass, summarize } from './survey-core.js';

let me = null, users = {}, cfg = {}, count = {}, keys = {};
let selected = null, resultCache = {};

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = v => v === null || v === undefined ? '—' : Math.round(v * 100) + '%';
const num1 = v => v === null || v === undefined ? '—' : v.toFixed(1);
const md = d => d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : '';
const surveyUrl = p => new URL('survey.html' + (p && isTestPeriod(p) ? '?p=' + p : ''), location.href).href;
const isDone = p => { try { return localStorage.getItem('jfSurveyDone:' + p) === '1'; } catch { return false; } };
// 應填人數預設：要填日報的成員（含主管；助理等不填日報者不列入）
const defaultExpect = () => Object.values(users).filter(u => needsReport(u)).length || 8;
// v2.8.2：可以看到通關碼與提醒的人＝要填日報的成員（與資料庫規則一致）
const canFill = u => !!u && !isPartner(u) && needsReport(u);
const daysLeft = to => { if (!to) return null; const a = new Date(today() + 'T00:00:00'), b = new Date(to + 'T00:00:00'); return Math.round((b - a) / 86400000); };
const nextPeriod = () => { const t = today(); return t.slice(0, 4) + (+t.slice(5, 7) <= 6 ? 'H1' : 'H2'); };
const periods = () => Object.keys(cfg).filter(p => PERIOD_RE.test(p)).sort().reverse();

export function startSurvey(user) {
  me = user;
  if (!me || isPartner(me)) return;
  onValue(ref(db, 'survey/cfg'), s => { cfg = s.val() || {}; watchKeys(); renderBanner(); renderAdmin(); });
  onValue(ref(db, 'survey/count'), s => { count = s.val() || {}; renderBanner(); renderAdmin(); });
  bindAdmin();
}
// v2.8.1：通關碼的讀取權限設在各期別（survey/keys/{期別}），不能整包讀取，所以逐期監聽
const keyWatch = {};
function watchKeys() {
  // 主管：全部期別；要填日報的成員：只有開放中的正式期別（規則也只允許這樣讀）
  const want = p => PERIOD_RE.test(p) && (isBoss(me) || (canFill(me) && cfg[p].open === true && !isTestPeriod(p)));
  Object.keys(keyWatch).filter(p => !cfg[p] || !want(p)).forEach(p => { keyWatch[p](); delete keyWatch[p]; delete keys[p]; });
  Object.keys(cfg).filter(p => want(p) && !keyWatch[p]).forEach(p => {
    keyWatch[p] = onValue(ref(db, `survey/keys/${p}`), s => { if (s.exists()) keys[p] = s.val(); else delete keys[p]; renderBanner(); renderAdmin(); }, () => { delete keyWatch[p]; });
  });
}
export function setSurveyUsers(u) { users = u || {}; renderAdmin(); }
export function setSurveyUser(u) { me = u; watchKeys(); renderBanner(); renderAdmin(); }

// ── 總覽提醒（Hana）：系統不知道誰填了，只顯示總份數；「已填」只記在本機瀏覽器 ──
// v2.8.2：通關碼直接顯示在提醒上，「前往填寫」自動帶入（放在網址 # 後面，不會傳到伺服器）；助理不顯示
function renderBanner() {
  const box = $('svDash'); if (!box || !me) return;
  const out = [];
  // v2.9.3：比照考績——未填顯示連結；這台裝置填過後留一行小字；主管另有份數進度
  if (canFill(me) || isBoss(me)) periods().filter(p => cfg[p].open === true && (!isTestPeriod(p) || isBoss(me))).forEach(p => {
    const c = cfg[p], n = count[p] || 0, exp = c.expect || defaultExpect(), k = keys[p], dl = daysLeft(c.to);
    const left = dl === null ? '' : dl > 0 ? `，還有 ${dl} 天` : dl === 0 ? '，今天截止' : '';
    const href = surveyUrl(p) + (k ? '#k=' + encodeURIComponent(k) : '');
    const test = isTestPeriod(p) ? ' sv-banner-test' : '';
    if (isDone(p)) out.push(`<div class="dr-hint rv-mini">📝 ${esc(periodLabel(p))}滿意度問卷：這台裝置已填寫，謝謝！</div>`);
    else if (canFill(me) || isTestPeriod(p)) out.push(`<div class="sv-banner${test}">
      <div><b>📝 ${esc(periodLabel(p))}員工滿意度問卷開放中${c.to ? `（至 ${md(c.to)}${left}）` : ''}</b>
      <div class="dr-hint"><a class="rv-link" href="${esc(href)}" target="_blank" rel="noopener">點這裡填寫問卷</a>（已自動帶入通關碼 <span class="sv-mono sv-key">${esc(k || '讀取中')}</span>），完全匿名、約 7 分鐘，和記名的考績自評完全分開。目前已收到 ${n}／${exp} 份。—— Hana</div></div>
    </div>`);
    if (isBoss(me)) out.push(`<div class="sv-banner${test}"><div><b>📝 ${esc(periodLabel(p))}問卷進度：已收到 ${n}／${exp} 份</b>
      <div class="dr-hint">到 <a href="#" class="rv-link" data-go-admin="1">📋 考績及問卷「滿意度問卷」</a> 管理。開放期間看不到結果，截止後才會顯示。—— Hana</div></div></div>`);
  });
  // 主管：截止後 14 天內提醒看結果
  if (isBoss(me)) periods().filter(p => !isTestPeriod(p) && cfg[p].open !== true && cfg[p].closedAt && daysLeft(cfg[p].closedAt) >= -14).forEach(p => {
    out.push(`<div class="sv-banner"><div><b>📊 ${esc(periodLabel(p))}員工滿意度問卷已截止（${md(cfg[p].closedAt)}）</b>
      <div class="dr-hint">共收到 ${count[p] || 0} 份，請到 <a href="#" class="rv-link" data-go-admin="1">📋 考績及問卷「滿意度問卷」看結果</a>。—— Hana</div></div></div>`);
  });
  box.innerHTML = out.join('');
  if (!renderBanner.bound) {
    renderBanner.bound = true;
    box.addEventListener('click', e => { if (e.target.closest('[data-go-admin]')) { e.preventDefault(); window.dispatchEvent(new CustomEvent('jf-survey-admin')); } });
  }
}

// ── 主管管理卡片 ──
export function renderSurveyAdmin() { renderAdmin(); }
function renderAdmin() {
  const host = $('svAdminHost'); if (!host) return;
  if (!me || !isBoss(me)) { host.innerHTML = ''; return; }
  const ps = periods();
  if (selected && !cfg[selected]) selected = null;
  const rows = ps.map(p => {
    const c = cfg[p], n = count[p] || 0, exp = c.expect || defaultExpect();
    const st = c.open === true ? '<span class="sv-tag sv-tag-open">開放中</span>' : c.closedAt ? '<span class="sv-tag">已截止</span>' : '<span class="sv-tag sv-tag-new">未開放</span>';
    return `<tr>
      <td>${esc(periodLabel(p))}<div class="dr-hint">${esc(p)}${c.auto ? '・自動排程' : ''}</div></td>
      <td>${st}</td>
      <td>${n}／${exp}</td>
      <td class="sv-mono">${esc(keys[p] || '—')}</td>
      <td>${c.to ? md(c.to) : '—'}</td>
      <td><div class="sv-acts">
        ${c.open === true
          ? `<button type="button" class="btn btn-ghost btn-sm" data-sv="close" data-p="${p}">截止</button><button type="button" class="btn btn-ghost btn-sm" data-sv="notice" data-p="${p}">複製公告</button>`
          : `<button type="button" class="btn btn-primary btn-sm" data-sv="open" data-p="${p}">${c.closedAt ? '重新開放' : '開放'}</button>${c.closedAt ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-sv="repass" data-p="${p}">換通關碼</button>`}`}
        ${c.open !== true && c.closedAt ? `<button type="button" class="btn btn-ghost btn-sm" data-sv="result" data-p="${p}">看結果</button>` : ''}
        ${isTestPeriod(p) && c.open !== true ? `<button type="button" class="btn btn-ghost btn-sm" data-sv="wipe" data-p="${p}">刪除測試資料</button>` : ''}
      </div></td></tr>`;
  }).join('');
  host.innerHTML = `
  <div class="card" id="svCard">
    <div class="card-title"><span>📝 員工滿意度問卷（只限主管）</span></div>
    <p class="dr-hint" style="margin-bottom:12px">問卷頁不需登入、完全匿名：答案不存姓名、帳號與時間。開放期間看不到結果，截止後回覆達 ${MIN_SHOW} 份才顯示。每年 6/1、12/1 由 24 小時 PC 自動開放 15 天，期限過後自動截止；通關碼直接顯示在要填日報同仁的總覽提醒上（助理不顯示）。也可以手動建立期別。測試請用「年份＋TEST」期別，測完可刪除。</p>
    <div class="dr-grid sv-new">
      <div class="form-group"><label>期別</label><input class="dr-in" id="svNewP" value="${nextPeriod()}" placeholder="2026H2"></div>
      <div class="form-group"><label>應填人數</label><input class="dr-in" id="svNewExp" type="number" min="1" max="99" value="${defaultExpect()}"></div>
      <div class="form-group"><label>填寫期限</label><input class="dr-in" id="svNewTo" type="date"></div>
    </div>
    <button type="button" class="btn btn-primary btn-sm" data-sv="create">建立期別</button>
    <div id="svMsg" class="dr-hint" style="margin-top:8px"></div>
    ${ps.length ? `<div style="overflow-x:auto;margin-top:14px"><table class="data-table"><thead><tr><th>期別</th><th>狀態</th><th>已收／應填</th><th>通關碼</th><th>期限</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
    <div id="svResult">${selected ? resultHtml(selected) : ''}</div>
  </div>`;
}

function msg(t) { const m = $('svMsg'); if (m) m.textContent = t; }

function bindAdmin() {
  if (bindAdmin.done) return; bindAdmin.done = true;
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-sv]'); if (!b || !isBoss(me)) return;
    const p = b.dataset.p, act = b.dataset.sv;
    try {
      if (act === 'create') {
        const np = $('svNewP').value.trim().toUpperCase().replace(/^(\d{4})(H[12]|TEST)$/i, (m, y, t) => y + t.toUpperCase());
        if (!PERIOD_RE.test(np)) { msg('期別格式：2026H1、2026H2，測試用 2026TEST。'); return; }
        if (cfg[np]) { msg('這個期別已經存在。'); return; }
        const exp = Math.max(1, Math.min(99, parseInt($('svNewExp').value, 10) || defaultExpect()));
        const to = $('svNewTo').value || '';
        await set(ref(db, `survey/keys/${np}`), randomPass());
        await set(ref(db, `survey/cfg/${np}`), { open: false, expect: exp, to, ver: 1 });
        msg(`已建立 ${periodLabel(np)}，確認後按「開放」。`);
      } else if (act === 'open') {
        const k = (await get(ref(db, `survey/keys/${p}`))).val();
        if (!k) await set(ref(db, `survey/keys/${p}`), randomPass());
        await update(ref(db, `survey/cfg/${p}`), { open: true, closedAt: null });
        msg(`${periodLabel(p)} 已開放。請按「複製公告」貼到 LINE 群組。`);
      } else if (act === 'close') {
        if (!confirm(`確定要截止 ${periodLabel(p)} 的問卷？截止後才能看結果。`)) return;
        await update(ref(db, `survey/cfg/${p}`), { open: false, closedAt: today() });
        delete resultCache[p];
        msg(`${periodLabel(p)} 已截止。`);
      } else if (act === 'repass') {
        await set(ref(db, `survey/keys/${p}`), randomPass());
        msg('已更換通關碼。');
      } else if (act === 'notice') {
        const c = cfg[p];
        if (!keys[p]) keys[p] = (await get(ref(db, `survey/keys/${p}`))).val();
        if (!keys[p]) { msg('讀不到通關碼，請按「截止」後再按「換通關碼」。'); return; }
        const text = `【${periodLabel(p)}員工滿意度問卷】\n問卷網址：${surveyUrl(p)}\n通關碼：${keys[p]}\n${c.to ? `填寫期限：${c.to.replace(/-/g, '/')}\n` : ''}問卷完全匿名，不需登入，約 7 分鐘。我只會看截止後的整體結果，不會追查是誰寫的。結果會在團隊會議分享，並說明根據大家的意見改了什麼。`;
        try { await navigator.clipboard.writeText(text); msg('公告已複製，可以貼到 LINE 群組。'); }
        catch { prompt('請複製以下公告：', text); }
      } else if (act === 'result') {
        selected = selected === p ? null : p;
        if (selected) await loadResult(p);
        renderAdmin();
        $('svResult')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (act === 'wipe') {
        if (!isTestPeriod(p) || !confirm(`確定刪除 ${p} 的所有測試資料？`)) return;
        await remove(ref(db, `survey/resp/${p}`));
        await remove(ref(db, `survey/count/${p}`));
        await remove(ref(db, `survey/keys/${p}`));
        await remove(ref(db, `survey/cfg/${p}`));
        delete resultCache[p];
        msg(`已刪除 ${p}。`);
      }
    } catch (ex) {
      msg('操作失敗：' + (ex && ex.message ? ex.message : ex) + '（請確認資料庫規則已發布 v2.8 版）');
    }
  });
}

// 讀取結果：resp/{期別}/{通關碼}/{編號}；開放期間規則不允許讀取
async function loadResult(p) {
  const raw = (await get(ref(db, `survey/resp/${p}`))).val() || {};
  const flat = {};
  Object.values(raw).forEach(byPass => Object.entries(byPass || {}).forEach(([k, v]) => { flat[k] = v; }));
  resultCache[p] = summarize(flat);
  // 趨勢：其他已截止的正式期別
  for (const q of periods().filter(x => !isTestPeriod(x) && x !== p && cfg[x].open !== true && cfg[x].closedAt && !resultCache[x])) {
    try {
      const r = (await get(ref(db, `survey/resp/${q}`))).val() || {}, f = {};
      Object.values(r).forEach(bp => Object.entries(bp || {}).forEach(([k, v]) => { f[k] = v; }));
      resultCache[q] = summarize(f);
    } catch { /* 略過 */ }
  }
}

function resultHtml(p) {
  const R = resultCache[p];
  if (!R) return '<div class="empty-state">載入中...</div>';
  const exp = cfg[p].expect || defaultExpect();
  const head = `<h3 class="sv-rh">${esc(periodLabel(p))}結果　回覆 ${R.n}／${exp} 份${R.n > exp ? '<span class="sv-warn">　回覆數超過應填人數，可能有重複填寫</span>' : ''}</h3>`;
  if (R.n < MIN_SHOW) return head + `<p class="dr-hint">回覆少於 ${MIN_SHOW} 份，為避免被推敲出填寫人，不顯示結果。</p>`;
  const ind = `<table class="data-table sv-ind"><thead><tr><th>指標</th><th>題號</th><th>好評率</th><th>平均</th></tr></thead><tbody>${R.ind.map(it =>
    `<tr${it.fav !== null && it.fav < FAV_ALERT ? ' class="sv-alert"' : ''}><td>${esc(it.name)}</td><td>${it.qs.join('、')}</td><td><div class="sv-bar"><i style="width:${Math.round((it.fav || 0) * 100)}%"></i></div>${pct(it.fav)}</td><td>${num1(it.avg)}</td></tr>`).join('')}
    <tr><td>留任指標</td><td>19</td><td colspan="2">推薦淨值 <b>${R.enps === null ? '—' : (R.enps > 0 ? '+' : '') + R.enps}</b>　<span class="dr-hint">推薦 ${R.pro} 人、中立 ${R.npsN - R.pro - R.det} 人、不推薦 ${R.det} 人</span></td></tr></tbody></table>
    <p class="dr-hint">好評率＝答 4～5 分的比例；低於 ${Math.round(FAV_ALERT * 100)}% 標紅，列為下期改善項目。推薦淨值＝答 9～10 分比例減去 0～6 分比例，人數少時波動大，請看趨勢。</p>`;
  const qs = `<details class="sv-det"><summary>各題分布</summary><table class="data-table"><thead><tr><th>題目</th><th>平均</th><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead><tbody>${
    Array.from({ length: 18 }, (_, k) => k + 1).map(i => { const x = R.q[i]; return `<tr${x.fav !== null && x.fav < FAV_ALERT ? ' class="sv-alert"' : ''}><td>${i}. ${esc(QUESTIONS[i])}</td><td>${num1(x.avg)}</td>${x.dist.map(d => `<td>${d}</td>`).join('')}</tr>`; }).join('')}</tbody></table></details>`;
  const cm = `<h4 class="sv-rh2">開放意見（${R.comments.length} 則，順序已打亂）</h4>${R.comments.length ? `<ul class="sv-cm">${R.comments.map(c => `<li>${esc(c).replace(/\n/g, '<br>')}</li>`).join('')}</ul>` : '<p class="dr-hint">沒有開放意見。</p>'}`;
  const hist = periods().filter(x => !isTestPeriod(x) && resultCache[x] && resultCache[x].n >= MIN_SHOW).sort();
  const trend = hist.length >= 2 ? `<h4 class="sv-rh2">各期趨勢（好評率）</h4><div style="overflow-x:auto"><table class="data-table"><thead><tr><th>指標</th>${hist.map(x => `<th>${esc(periodLabel(x))}</th>`).join('')}</tr></thead><tbody>${
    INDICATORS.map((it, k) => `<tr><td>${esc(it.name)}</td>${hist.map(x => { const v = resultCache[x].ind[k].fav; return `<td${v !== null && v < FAV_ALERT ? ' class="sv-alert"' : ''}>${pct(v)}</td>`; }).join('')}</tr>`).join('')}
    <tr><td>推薦淨值</td>${hist.map(x => `<td>${resultCache[x].enps ?? '—'}</td>`).join('')}</tr></tbody></table></div>` : '';
  return `<div class="sv-result">${head}${ind}${qs}${cm}${trend}</div>`;
}

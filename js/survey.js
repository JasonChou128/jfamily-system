// J Family v2.8 — 員工滿意度問卷（免登入、匿名）
// 匿名設計：
// 1. 使用獨立的 Firebase 連線（不載入登入模組），送出時不帶任何登入身分
// 2. 答案只存題目分數與開放意見，不存姓名、帳號、時間；編號為隨機字串（不用含時間的自動 key）
// 3. 通關碼放在路徑中驗證，錯誤或期別未開放時資料庫規則直接拒絕
// 4. 「已填寫」只記在這台裝置的瀏覽器，不寫入資料庫
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, get, update, increment } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { QUESTIONS, INDICATORS, COMMENT_MAX, PERIOD_RE, periodLabel, isTestPeriod, randomId } from './survey-core.js';

// 與 js/config.js 相同的專案設定；刻意不共用 config.js，避免帶入登入狀態
const app = initializeApp({
  apiKey: "AIzaSyCpl7kS9SJ3T14YtFReL0woTnie2Bsc_uc",
  databaseURL: "https://jfamily-system-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "jfamily-system",
  appId: "1:740658940101:web:f42d6915a88c29ad6848ac",
}, 'jf-survey');
const db = getDatabase(app);

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const doneKey = p => 'jfSurveyDone:' + p;
const isDone = p => { try { return localStorage.getItem(doneKey(p)) === '1'; } catch { return false; } };
const markDone = p => { try { localStorage.setItem(doneKey(p), '1'); } catch { /* 無痕模式等情況略過 */ } };

let period = null, cfg = null;
// v2.8.2：從 J Family 總覽的「前往填寫」進來時，通關碼放在網址 # 後面（不會傳到伺服器），讀取後立即從網址移除
const hashKey = (() => {
  const m = location.hash.match(/k=([A-Za-z0-9]+)/);
  if (m) try { history.replaceState(null, '', location.pathname + location.search); } catch { /* 略過 */ }
  return m ? m[1].toUpperCase() : '';
})();

function pickPeriod(all) {
  const want = new URLSearchParams(location.search).get('p');
  const open = Object.entries(all || {}).filter(([p, c]) => PERIOD_RE.test(p) && c && c.open === true);
  if (want) { const f = open.find(([p]) => p === want); return f || null; }
  return open.find(([p]) => !isTestPeriod(p)) || open[0] || null;
}

function likertRow(i) {
  return `<fieldset class="sv-q" data-q="${i}">
    <legend><span class="sv-no">${i}</span>${esc(QUESTIONS[i])}</legend>
    <div class="sv-scale">${[1, 2, 3, 4, 5].map(v => `<label class="sv-opt"><input type="radio" name="q${i}" value="${v}"><span>${v}</span></label>`).join('')}</div>
    <div class="sv-ends"><span>非常不同意</span><span>非常同意</span></div>
  </fieldset>`;
}
function npsRow() {
  return `<fieldset class="sv-q" data-q="19">
    <legend><span class="sv-no">19</span>${esc(QUESTIONS[19])}</legend>
    <div class="sv-scale sv-nps">${Array.from({ length: 11 }, (_, v) => `<label class="sv-opt"><input type="radio" name="q19" value="${v}"><span>${v}</span></label>`).join('')}</div>
    <div class="sv-ends"><span>完全不可能</span><span>非常可能</span></div>
  </fieldset>`;
}

function renderForm() {
  const sections = INDICATORS.map(it => `<section class="sv-sec"><h2>${esc(it.name)}</h2>${it.qs.map(likertRow).join('')}</section>`).join('');
  $('svBody').innerHTML = `
  <div class="sv-note">
    <b>這份問卷是匿名的。</b>不需要登入，系統不記錄姓名、帳號與填寫時間，主管只看得到截止後的整體結果。
    開放意見會以原文呈現，請不要寫出可以辨識自己的細節。${cfg.to ? `<br>填寫期限：${esc(cfg.to.replace(/-/g, '/'))}` : ''}
  </div>
  ${isTestPeriod(period) ? '<div class="sv-test">這是測試期問卷，資料測試完會刪除。</div>' : ''}
  <form id="svForm" novalidate>
    <section class="sv-sec">
      <label class="sv-pass"><span>通關碼（顯示在 J Family 總覽的提醒上）</span>
        <input id="svPass" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="例如 K7QM2X" required></label>
    </section>
    ${sections}
    <section class="sv-sec"><h2>留任指標</h2>${npsRow()}</section>
    <section class="sv-sec"><h2>開放意見（選填）</h2>
      <fieldset class="sv-q"><legend><span class="sv-no">20</span>${esc(QUESTIONS[20])}</legend>
        <textarea id="svQ20" maxlength="${COMMENT_MAX}" rows="5" placeholder="選填，最多 ${COMMENT_MAX} 字"></textarea>
      </fieldset>
    </section>
    <div id="svErr" class="sv-err" role="alert"></div>
    <button type="submit" class="btn btn-primary sv-submit" id="svSubmit">送出問卷</button>
  </form>`;
  if (hashKey) $('svPass').value = hashKey;
  $('svForm').addEventListener('submit', onSubmit);
  $('svForm').addEventListener('change', e => { const f = e.target.closest('.sv-q'); if (f) f.classList.remove('sv-miss'); });
}

async function onSubmit(e) {
  e.preventDefault();
  const err = $('svErr'); err.textContent = '';
  const pass = $('svPass').value.trim().toUpperCase();
  const ans = {}, miss = [];
  for (let i = 1; i <= 19; i++) {
    const c = document.querySelector(`input[name="q${i}"]:checked`);
    if (c) ans['q' + i] = Number(c.value); else miss.push(i);
  }
  document.querySelectorAll('.sv-q').forEach(f => f.classList.toggle('sv-miss', miss.includes(Number(f.dataset.q))));
  if (!/^[A-Z0-9]{4,12}$/.test(pass)) { err.textContent = '請輸入通關碼。'; $('svPass').focus(); return; }
  if (miss.length) { err.textContent = `還有 ${miss.length} 題沒有作答（第 ${miss.join('、')} 題）。`; document.querySelector('.sv-miss')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  const q20 = $('svQ20').value.trim().slice(0, COMMENT_MAX);
  if (q20) ans.q20 = q20;
  const btn = $('svSubmit'); btn.disabled = true; btn.textContent = '送出中...';
  try {
    // 答案與份數一次寫入：任何一項被拒絕，兩項都不會寫入
    await update(ref(db), {
      [`survey/resp/${period}/${pass}/${randomId()}`]: ans,
      [`survey/count/${period}`]: increment(1),
    });
    markDone(period);
    renderThanks();
  } catch (ex) {
    btn.disabled = false; btn.textContent = '送出問卷';
    err.textContent = /permission/i.test(String(ex && (ex.code || ex.message))) ? '通關碼不正確，或問卷已經截止。' : '送出失敗，請確認網路後再試一次。';
  }
}

function renderThanks() {
  $('svBody').innerHTML = `<div class="card sv-done"><div class="icon">🙏</div><h2>謝謝你的回饋！</h2>
    <p>問卷已匿名送出。結果會在截止後的團隊會議分享，並說明根據大家的意見改了什麼。</p>
    <p class="sv-sign">—— Hana</p></div>`;
}

function renderClosed(msg) {
  $('svBody').innerHTML = `<div class="card sv-done"><div class="icon">📭</div><p>${esc(msg)}</p></div>`;
}

(async () => {
  try {
    const all = (await get(ref(db, 'survey/cfg'))).val() || {};
    const hit = pickPeriod(all);
    if (!hit) { renderClosed('目前沒有開放中的問卷。'); return; }
    [period, cfg] = hit;
    $('svTitle').textContent = `${periodLabel(period)} 員工滿意度問卷`;
    document.title = `${periodLabel(period)} 員工滿意度問卷｜售後服務部`;
    if (isDone(period)) {
      $('svBody').innerHTML = `<div class="card sv-done"><div class="icon">✅</div><p>這台裝置已經填寫過本期問卷，謝謝你！</p>
        <button type="button" class="btn btn-ghost" id="svAgain">不是我填的（共用裝置），我要填寫</button></div>`;
      $('svAgain').onclick = renderForm;
      return;
    }
    renderForm();
  } catch {
    renderClosed('無法連線，請稍後再試。');
  }
})();

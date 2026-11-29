// J Family v2.8 — 員工滿意度問卷：題目、指標與統計（問卷頁與管理頁共用）
// 第 1～18 題 1～5 分；第 19 題推薦淨值 0～10 分；第 20 題開放意見（選填）
export const SURVEY_VER = 1;

export const INDICATORS = [
  { key: 'load',  name: '工作負荷', qs: [1, 2] },
  { key: 'staff', name: '人力分配', qs: [3, 4, 5, 6] },
  { key: 'boss',  name: '主管支援', qs: [7, 8] },
  { key: 'res',   name: '資源工具', qs: [9, 10, 11] },
  { key: 'team',  name: '團隊協作', qs: [12, 13] },
  { key: 'grow',  name: '成長發展', qs: [14, 15] },
  { key: 'pay',   name: '薪資福利', qs: [16, 17, 18] },
];

export const QUESTIONS = {
  1: '過去半年，我的每週工時在可負荷範圍內。',
  2: '過去半年，出差與外宿頻率在可接受範圍內。',
  3: '我負責的案場數量與人力配置是合理的。',
  4: '案件分派時，會考量我的專長與經驗。',
  5: '我想請特休時，有人可以代理我的案場。',
  6: '臨時調派到其他案場時，會提前告知並說明原因。',
  7: '現場遇到無法處理的問題時，當天能得到支援。',
  8: '主管會給我具體的工作表現回饋。',
  9: '需要的備品，在需要時拿得到。',
  10: '我找得到處理問題所需的技術文件。',
  11: 'J Family 讓我的回報工作更省時。',
  12: '跨案場支援時，交接資訊足夠讓我直接開工。',
  13: '遇到問題時，同事願意互相幫忙。',
  14: '過去半年，我學到可以獨立處理的新技能。',
  15: '我清楚自己未來一年的成長方向。',
  16: '我的薪資與我的工作內容和責任相稱。',
  17: '我了解調薪與年終獎金依據哪些標準決定。',
  18: '出差相關補貼與報銷（油資、住宿、雜支）是合理的。',
  19: '你有多大可能推薦朋友來這個部門工作？',
  20: '其他想說的話：最想改的一件事、最想感謝的同事都可以寫。',
};
export const MIN_SHOW = 4;          // 回覆少於 4 份不顯示結果
export const FAV_ALERT = 0.6;       // 好評率低於 60% 標紅
export const COMMENT_MAX = 1000;

// 期別：2026H1、2026H2；測試用 2026TEST
export const PERIOD_RE = /^20\d{2}(H1|H2|TEST)$/;
export const periodLabel = p => {
  if (!p) return '';
  const y = p.slice(0, 4), t = p.slice(4);
  return t === 'H1' ? `${y} 上半年` : t === 'H2' ? `${y} 下半年` : `${y} 測試期`;
};
export const isTestPeriod = p => /TEST$/.test(p || '');

// 隨機編號：不使用 Firebase 自動 key（自動 key 含有毫秒時間）
export function randomId(n = 20) {
  const cs = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const a = new Uint32Array(n); crypto.getRandomValues(a);
  return Array.from(a, x => cs[x % cs.length]).join('');
}
// 通關碼：6 碼，不含易混淆字元
export function randomPass() {
  const cs = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const a = new Uint32Array(6); crypto.getRandomValues(a);
  return Array.from(a, x => cs[x % cs.length]).join('');
}

// 統計：resp = { 隨機編號: { q1..q19, q20? } }
export function summarize(resp) {
  const list = Object.values(resp || {}).filter(r => r && typeof r === 'object');
  const n = list.length;
  const q = {};
  for (let i = 1; i <= 18; i++) {
    const vals = list.map(r => r['q' + i]).filter(v => typeof v === 'number');
    const dist = [0, 0, 0, 0, 0];
    vals.forEach(v => { if (v >= 1 && v <= 5) dist[v - 1]++; });
    q[i] = { n: vals.length, avg: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null, fav: vals.length ? (dist[3] + dist[4]) / vals.length : null, dist };
  }
  const ind = INDICATORS.map(it => {
    let fav = 0, tot = 0, sum = 0;
    it.qs.forEach(i => { tot += q[i].n; fav += q[i].dist[3] + q[i].dist[4]; sum += (q[i].avg || 0) * q[i].n; });
    return { ...it, fav: tot ? fav / tot : null, avg: tot ? sum / tot : null };
  });
  const nps = list.map(r => r.q19).filter(v => typeof v === 'number');
  const pro = nps.filter(v => v >= 9).length, det = nps.filter(v => v <= 6).length;
  const enps = nps.length ? Math.round((pro - det) / nps.length * 100) : null;
  // 開放意見：打亂順序後呈現，不依填寫先後
  const comments = list.map(r => String(r.q20 || '').trim()).filter(Boolean);
  for (let i = comments.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [comments[i], comments[j]] = [comments[j], comments[i]]; }
  return { n, q, ind, enps, npsN: nps.length, pro, det, comments };
}

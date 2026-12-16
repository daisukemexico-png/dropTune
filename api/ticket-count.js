// api/ticket-count.js
// LP（/lp/）が読む「現在のチケット販売枚数」を返す
// Vercel の環境変数 TICKETS_SOLD / TICKETS_GOAL を更新 → Redeploy で反映
// （チケットサイトのAPIやスプレッドシートと連携する場合はここを書き換える）

export default function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=300");

  const sold = Math.max(0, parseInt(process.env.TICKETS_SOLD || "0", 10) || 0);
  const goal = Math.max(1, parseInt(process.env.TICKETS_GOAL || "500", 10) || 500);

  return res.status(200).json({ sold, goal });
}

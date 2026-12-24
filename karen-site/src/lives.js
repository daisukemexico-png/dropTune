// ライブの管理と、会場のタグで押すスタンプ
import { json, fail, randomToken, readBody, csvResponse } from "./util.js";

// 日本時間の "YYYY-MM-DDTHH:MM" と ミリ秒の変換
const fromJst = (s) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? Date.parse(s + ":00+09:00") : NaN);
const toJst = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 16);

function liveForm(body) {
  const text = (key) => String(body[key] ?? "").trim();
  const [tour, title, venue, date] = ["tour", "title", "venue", "date"].map(text);
  for (const [label, v] of [["ツアー名", tour], ["公演名", title], ["会場", venue]])
    if (!v || v.length > 40) return { error: `${label}は1〜40文字で入力してください` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return { error: "日付を入力してください" };
  const opens = fromJst(text("opens")), closes = fromJst(text("closes"));
  if (Number.isNaN(opens) || Number.isNaN(closes)) return { error: "受付の開始と終了を入力してください" };
  if (closes <= opens) return { error: "受付の終了は、開始より後にしてください" };
  return { values: [tour, title, date, venue, opens, closes] };
}

// 管理者の試し押しは数えない
async function visitors(env, liveId) {
  const { results } = await env.DB.prepare(
    "SELECT m.member_no AS no, m.name, m.x_id AS x, s.at FROM stamps s JOIN members m ON m.id = s.member_id WHERE s.live_id = ? AND m.is_admin = 0 ORDER BY s.at"
  ).bind(liveId).all();
  return results.map((r) => ({ ...r, at: toJst(r.at).replace("T", " ") }));
}

// /api/admin/lives...（呼び出し側で管理者と確認済み）
export async function adminLives(req, env, path) {
  const method = req.method;
  if (path === "/api/admin/lives" && method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT l.id, l.tour, l.title, l.date, l.venue, l.opens_at, l.closes_at, l.code, COUNT(m.id) AS visitors FROM lives l " +
      "LEFT JOIN stamps s ON s.live_id = l.id LEFT JOIN members m ON m.id = s.member_id AND m.is_admin = 0 " +
      "GROUP BY l.id ORDER BY l.date DESC, l.id DESC"
    ).all();
    return json({ lives: results.map(({ opens_at, closes_at, ...l }) => ({ ...l, opens: toJst(opens_at), closes: toJst(closes_at) })) });
  }
  if (path === "/api/admin/lives" && method === "POST") {
    const f = liveForm(await readBody(req));
    if (f.error) return fail(f.error);
    await env.DB.prepare("INSERT INTO lives (tour, title, date, venue, opens_at, closes_at, code) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(...f.values, randomToken(16)).run();
    return json({ ok: true });
  }

  const route = path.match(/^\/api\/admin\/lives\/(\d+)(\/delete|\/code|\/visitors|\/visitors\.csv)?$/);
  if (!route) return fail("not found", 404);
  const id = Number(route[1]), action = route[2];
  const live = await env.DB.prepare("SELECT id, date FROM lives WHERE id = ?").bind(id).first();
  if (!live) return fail("そのライブはありません", 404);

  if (method === "GET" && action === "/visitors") return json({ visitors: await visitors(env, id) });
  if (method === "GET" && action === "/visitors.csv") {
    const rows = (await visitors(env, id)).map((v) => [String(v.no).padStart(4, "0"), v.name, v.x, v.at]);
    return csvResponse("団員番号,名前,XのID,受付日時", rows, `karen-live-${live.date}.csv`);
  }
  if (method !== "POST") return fail("not found", 404);
  if (action === "/delete") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM stamps WHERE live_id = ?").bind(id),
      env.DB.prepare("DELETE FROM lives WHERE id = ?").bind(id),
    ]);
    return json({ ok: true });
  }
  if (action === "/code") {
    await env.DB.prepare("UPDATE lives SET code = ? WHERE id = ?").bind(randomToken(16), id).run();
    return json({ ok: true });
  }
  if (action) return fail("not found", 404);
  const f = liveForm(await readBody(req));
  if (f.error) return fail(f.error);
  await env.DB.prepare("UPDATE lives SET tour = ?, title = ?, date = ?, venue = ?, opens_at = ?, closes_at = ? WHERE id = ?")
    .bind(...f.values, id).run();
  return json({ ok: true });
}

const byCode = (env, code) =>
  env.DB.prepare("SELECT id, tour, title, date, venue, opens_at, closes_at FROM lives WHERE code = ?").bind(String(code ?? "")).first();
const stateOf = (live) => (Date.now() < live.opens_at ? "before" : Date.now() > live.closes_at ? "after" : "open");
const publicLive = (l) => ({ tour: l.tour, title: l.title, date: l.date, venue: l.venue, opens: toJst(l.opens_at), closes: toJst(l.closes_at) });
const badCode = () => fail("このタグは使えません。会場のスタッフにお知らせください", 404);

// GET /api/checkin?c= （未ログインでも公演名は見られる）
export async function checkinInfo(req, env, member) {
  const live = await byCode(env, new URL(req.url).searchParams.get("c"));
  if (!live) return badCode();
  const row = member && (await env.DB.prepare("SELECT 1 AS ok FROM stamps WHERE member_id = ? AND live_id = ?").bind(member.id, live.id).first());
  return json({ live: publicLive(live), state: stateOf(live), member: member ? { name: member.name } : null, stamped: !!row });
}

// POST /api/checkin {c}
export async function checkin(req, env, member) {
  const live = await byCode(env, (await readBody(req)).c);
  if (!live) return badCode();
  if (stateOf(live) !== "open") return fail("受付時間外です");
  const r = await env.DB.prepare("INSERT OR IGNORE INTO stamps (member_id, live_id, at) VALUES (?, ?, ?)").bind(member.id, live.id, Date.now()).run();
  return json({ ok: true, already: !r.meta.changes });
}

// GET /api/stamps ツアーごとのスタンプ帳
export async function stampBook(env, member) {
  const { results } = await env.DB.prepare(
    "SELECT l.tour, l.title, l.date, l.venue, s.at FROM lives l LEFT JOIN stamps s ON s.live_id = l.id AND s.member_id = ? ORDER BY l.date, l.id"
  ).bind(member.id).all();
  const tours = new Map();
  for (const { tour, at, ...l } of results) {
    if (!tours.has(tour)) tours.set(tour, []);
    tours.get(tour).push({ ...l, stamped: at != null });
  }
  return json({ tours: [...tours].map(([tour, lives]) => ({ tour, lives })) });
}

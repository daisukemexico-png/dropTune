// どろちゅんチケットカウンター API（Cloudflare Workers + D1）
// ツアーサイトのマイページ・入場記録とは、Worker もデータベースも別にしてある。
// ページは https://suisei-droptune.vercel.app/counter/ 。合言葉を知っている人だけが見る・更新できる。
const ALLOWED_ORIGINS = ["https://suisei-droptune.vercel.app"];
const KINDS = ["vip", "front", "gen", "hand"];
const TOKEN_DAYS = 60;
const PBKDF2_ITER = 100000;
const MAX_FAILS = 20; // 同じ接続元で15分に間違えられる回数

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const random = (n) => b64(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
async function hashPass(pass, saltB64) {
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
  return b64(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt, iterations: PBKDF2_ITER }, key, 512));
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
class Fail extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

let ready = null;
const prepare = (db) => (ready ||= db.batch([
  "CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS counts (id TEXT PRIMARY KEY, v INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS days (d TEXT PRIMARY KEY, t INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS tokens (h TEXT PRIMARY KEY, exp INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS fails (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at INTEGER NOT NULL)",
].map((s) => db.prepare(s))).catch((e) => { ready = null; throw e; }));

const jst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
const passOf = (p) => {
  const s = typeof p === "string" ? p.normalize("NFKC").trim() : "";
  if ([...s].length < 8 || s.length > 100) throw new Fail("合言葉は8文字以上にしてください");
  return s;
};
const setting = async (db, k) => (await db.prepare("SELECT v FROM settings WHERE k = ?").bind(k).first())?.v ?? null;

async function newToken(db) {
  const t = random(32);
  await db.batch([
    db.prepare("DELETE FROM tokens WHERE exp < ?").bind(Date.now()),
    db.prepare("INSERT INTO tokens (h, exp) VALUES (?, ?)").bind(await sha(t), Date.now() + TOKEN_DAYS * 864e5),
  ]);
  return t;
}
async function checkPass(db, ip, input) {
  const now = Date.now();
  // 先に1回分を数えてから照合する（同時に送って制限をすり抜けるのを防ぐ）
  const row = await db.prepare(
    `INSERT INTO fails (ip, n, reset_at) VALUES (?1, 1, ?2)
     ON CONFLICT(ip) DO UPDATE SET n = CASE WHEN reset_at < ?3 THEN 1 ELSE n + 1 END,
       reset_at = CASE WHEN reset_at < ?3 THEN ?2 ELSE reset_at END RETURNING n`
  ).bind(ip, now + 15 * 60e3, now).first();
  if (row.n > MAX_FAILS) throw new Fail("間違いが続いたため、15分ほど待ってからもう一度お試しください", 429);
  const saved = await setting(db, "pass");
  if (!saved) throw new Fail("合言葉がまだ決まっていません", 409);
  const [salt, hash] = saved.split(".");
  const s = typeof input === "string" ? input.normalize("NFKC").trim().slice(0, 100) : "";
  if (!same(await hashPass(s, salt), hash)) throw new Fail("合言葉が違います", 401);
  await db.prepare("UPDATE fails SET n = MAX(n - 1, 0) WHERE ip = ?").bind(ip).run();
}
async function state(db) {
  const [c, s, d] = await db.batch([
    db.prepare("SELECT id, v FROM counts"),
    db.prepare("SELECT k, v FROM settings WHERE k IN ('goal', 'event', 'at')"),
    db.prepare("SELECT d, t FROM days ORDER BY d DESC LIMIT 60"),
  ]);
  const counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (const r of c.results) if (r.id in counts) counts[r.id] = r.v;
  const o = Object.fromEntries(s.results.map((r) => [r.k, r.v]));
  return { counts, goal: +o.goal || 300, event: o.event || "2026-12-31", at: o.at || null, days: d.results.reverse() };
}
async function save(db, b) {
  const q = [], at = jst(), n = (v, max) => {
    if (!Number.isInteger(v) || v < 0 || v > max) throw new Fail("枚数を確認してください");
    return v;
  };
  const put = (k, v) => q.push(db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)").bind(k, String(v)));
  for (const [id, v] of Object.entries(b.counts || {})) {
    if (!KINDS.includes(id)) throw new Fail("券種を確認してください");
    q.push(db.prepare("INSERT OR REPLACE INTO counts (id, v) VALUES (?, ?)").bind(id, n(v, 99999)));
  }
  if (b.goal !== undefined) { if (!n(b.goal, 99999)) throw new Fail("目標枚数を確認してください"); put("goal", b.goal); }
  if (b.event !== undefined) { if (!/^\d{4}-\d\d-\d\d$/.test(b.event)) throw new Fail("公演日を確認してください"); put("event", b.event); }
  put("at", at);
  q.push(db.prepare("INSERT OR REPLACE INTO days (d, t) SELECT ?, COALESCE(SUM(v), 0) FROM counts").bind(at.slice(0, 10)));
  await db.batch(q); // まとめて1回で確定。触っていない券種は変えない
}

async function handle(req, db) {
  const path = new URL(req.url).pathname, post = req.method === "POST";
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  await prepare(db);
  let b = {};
  if (post) {
    const text = await req.text();
    if (text.length > 5000) throw new Fail("送信内容が大きすぎます", 413);
    try { b = JSON.parse(text) || {}; } catch { throw new Fail("送信内容を読み取れません"); }
  }
  if (path === "/status" && !post) return { ready: !!(await setting(db, "pass")) };
  if (path === "/setup" && post) {
    const salt = random(16), v = salt + "." + (await hashPass(passOf(b.pass), salt));
    const r = await db.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('pass', ?)").bind(v).run();
    if (!r.meta.changes) throw new Fail("合言葉はもう決まっています", 409);
    return { token: await newToken(db) };
  }
  if (path === "/login" && post) { await checkPass(db, ip, b.pass); return { token: await newToken(db) }; }

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer /, "");
  const ok = token && (await db.prepare("SELECT 1 AS x FROM tokens WHERE h = ? AND exp > ?").bind(await sha(token), Date.now()).first());
  if (!ok) throw new Fail("もう一度、合言葉を入れてください", 401);
  if (path === "/state" && !post) return state(db);
  if (path === "/save" && post) { await save(db, b); return state(db); }
  if (path === "/pass" && post) {
    const next = passOf(b.next);
    await checkPass(db, ip, b.pass);
    const salt = random(16);
    await db.batch([
      db.prepare("UPDATE settings SET v = ? WHERE k = 'pass'").bind(salt + "." + (await hashPass(next, salt))),
      db.prepare("DELETE FROM tokens"), // 前の合言葉で入っていた人は全員入り直し
    ]);
    return { token: await newToken(db) };
  }
  throw new Fail("not found", 404);
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin");
    const allowed = ALLOWED_ORIGINS.includes(origin) || (env.DEV_ORIGIN && origin === env.DEV_ORIGIN);
    const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Vary: "Origin" };
    if (allowed) Object.assign(h, { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Max-Age": "86400" });
    if (req.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: h });
    if (!allowed) return new Response('{"error":"forbidden"}', { status: 403, headers: h });
    try { return new Response(JSON.stringify(await handle(req, env.DB)), { headers: h }); }
    catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      return new Response(JSON.stringify({ error: e instanceof Fail ? e.message : "サーバーでエラーが起きました" }), { status: e.status || 500, headers: h });
    }
  },
};

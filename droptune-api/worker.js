// 彗星♩dropTune° マイページ／入場記録 API（Cloudflare Workers + D1）
// フロントは suisei-droptune.vercel.app。Vercel の rewrite で /api/* をこの Worker に転送するので、
// ブラウザから見ると同じサイトの API になり、ログイン用 Cookie もそのサイトのものとして保存される。

const SESSION_DAYS = 90;
const PBKDF2_ITER = 100000;
const ALLOWED_ORIGINS = ["https://suisei-droptune.vercel.app"];

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
const fail = (msg, status = 400) => json({ error: msg }, status);

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const randomToken = (bytes = 32) => {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return b64(a).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function hashPassword(password, saltB64) {
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt, iterations: PBKDF2_ITER }, key, 512);
  return b64(bits);
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const cookieOf = (req, name) => {
  const m = (req.headers.get("Cookie") || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  return m ? m[1] : null;
};
const sessionCookie = (token, maxAge) =>
  `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// 失敗回数の制限（15分で max 回まで）
async function limited(env, key, max) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT count, reset_at FROM attempts WHERE key = ?").bind(key).first();
  if (!row || row.reset_at < now) {
    await env.DB.prepare("INSERT OR REPLACE INTO attempts (key, count, reset_at) VALUES (?, 1, ?)").bind(key, now + 15 * 60e3).run();
    return false;
  }
  if (row.count >= max) return true;
  await env.DB.prepare("UPDATE attempts SET count = count + 1 WHERE key = ?").bind(key).run();
  return false;
}

async function currentUser(req, env) {
  const token = cookieOf(req, "sid");
  if (!token) return null;
  return env.DB.prepare(
    "SELECT u.id, u.email, u.name, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?"
  ).bind(token, Date.now()).first();
}

async function startSession(env, userId) {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(token, userId, Date.now() + SESSION_DAYS * 864e5).run();
  return sessionCookie(token, SESSION_DAYS * 86400);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function readBody(req) {
  try { return await req.json(); } catch { return {}; }
}

async function showsWithVisits(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.label, s.city, s.venue, s.date, v.at AS visited_at,
            CASE WHEN v.at IS NULL THEN NULL
                 ELSE (SELECT COUNT(*) FROM visits v2 WHERE v2.show_id = s.id AND v2.at <= v.at) END AS entry_no
       FROM shows s LEFT JOIN visits v ON v.show_id = s.id AND v.user_id = ?
      ORDER BY s.sort`
  ).bind(userId).all();
  return results;
}

async function handle(req, env) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method;
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";

  // 書き込み系は JSON のみ受け付け、別サイトからの送信は拒否する
  if (method !== "GET") {
    const origin = req.headers.get("Origin");
    if (origin && !ALLOWED_ORIGINS.includes(origin) && !(env.DEV_ORIGIN && origin === env.DEV_ORIGIN)) return fail("forbidden", 403);
    if (!(req.headers.get("Content-Type") || "").includes("application/json")) return fail("bad request", 400);
  }

  if (path === "/api/signup" && method === "POST") {
    const { email = "", name = "", password = "" } = await readBody(req);
    const e = String(email).trim().toLowerCase(), n = String(name).trim(), p = String(password);
    if (await limited(env, "signup:" + ip, 10)) return fail("しばらく時間をおいてからお試しください", 429);
    if (!EMAIL_RE.test(e) || e.length > 200) return fail("メールアドレスを正しく入力してください");
    if (n.length < 1 || n.length > 20) return fail("ニックネームは1〜20文字で入力してください");
    if (p.length < 8 || p.length > 100) return fail("パスワードは8文字以上で入力してください");
    const exists = await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(e).first();
    if (exists) return fail("このメールアドレスはすでに登録されています。ログインしてください");
    const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await hashPassword(p, salt);
    const r = await env.DB.prepare("INSERT INTO users (email, name, pw_hash, pw_salt) VALUES (?, ?, ?, ?)").bind(e, n, hash, salt).run();
    const cookie = await startSession(env, r.meta.last_row_id);
    return json({ ok: true }, 200, { "Set-Cookie": cookie });
  }

  if (path === "/api/login" && method === "POST") {
    const { email = "", password = "" } = await readBody(req);
    const e = String(email).trim().toLowerCase();
    if (await limited(env, "login:" + e, 10) || await limited(env, "loginip:" + ip, 30))
      return fail("ログインの試行回数が多すぎます。15分ほどおいてからお試しください", 429);
    const u = await env.DB.prepare("SELECT id, pw_hash, pw_salt FROM users WHERE email = ?").bind(e).first();
    if (!u || !safeEqual(await hashPassword(String(password), u.pw_salt), u.pw_hash))
      return fail("メールアドレスかパスワードが違います", 401);
    const cookie = await startSession(env, u.id);
    return json({ ok: true }, 200, { "Set-Cookie": cookie });
  }

  if (path === "/api/logout" && method === "POST") {
    const token = cookieOf(req, "sid");
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
  }

  // ここから先はログインが必要
  const user = await currentUser(req, env);

  if (path === "/api/me" && method === "GET") {
    if (!user) return json({ user: null });
    return json({
      user: { name: user.name, email: user.email, admin: !!user.is_admin },
      shows: await showsWithVisits(env, user.id),
    });
  }

  if (path === "/api/checkin" && method === "POST") {
    if (!user) return fail("ログインしてください", 401);
    const { code = "" } = await readBody(req);
    if (await limited(env, "checkin:" + user.id, 20)) return fail("しばらく時間をおいてからお試しください", 429);
    const show = await env.DB.prepare("SELECT id, label, city, venue, date, opens_at, closes_at FROM shows WHERE code = ?")
      .bind(String(code)).first();
    if (!show) return fail("この入場コードは使えません。会場のスタッフにお声がけください", 404);
    const now = Date.now();
    if (now < show.opens_at || now > show.closes_at)
      return fail(`${show.label}の入場記録は、公演当日の受付時間内だけ付けられます`, 403);
    const r = await env.DB.prepare("INSERT OR IGNORE INTO visits (user_id, show_id, at) VALUES (?, ?, ?)").bind(user.id, show.id, now).run();
    return json({
      ok: true,
      already: r.meta.changes === 0,
      name: user.name,
      show: { id: show.id, label: show.label, city: show.city, venue: show.venue, date: show.date },
      shows: await showsWithVisits(env, user.id),
    });
  }

  // ---- 管理（運営スタッフ用） ----
  if (path.startsWith("/api/admin/")) {
    if (!user) return fail("ログインしてください", 401);
    if (!user.is_admin) return fail("管理者のみ使えます", 403);

    if (path === "/api/admin/shows" && method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT s.id, s.label, s.city, s.venue, s.date, s.code, s.opens_at, s.closes_at,
                (SELECT COUNT(*) FROM visits v WHERE v.show_id = s.id) AS visits
           FROM shows s ORDER BY s.sort`
      ).all();
      const users = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
      return json({ shows: results, users: users.n });
    }

    let m;
    if ((m = path.match(/^\/api\/admin\/shows\/([\w-]+)\/rotate$/)) && method === "POST") {
      const code = randomToken(9);
      await env.DB.prepare("UPDATE shows SET code = ? WHERE id = ?").bind(code, m[1]).run();
      return json({ ok: true, code });
    }
    if ((m = path.match(/^\/api\/admin\/shows\/([\w-]+)\/window$/)) && method === "POST") {
      const { opens_at, closes_at } = await readBody(req);
      if (!Number.isFinite(opens_at) || !Number.isFinite(closes_at) || opens_at >= closes_at) return fail("受付時間が正しくありません");
      await env.DB.prepare("UPDATE shows SET opens_at = ?, closes_at = ? WHERE id = ?").bind(opens_at, closes_at, m[1]).run();
      return json({ ok: true });
    }
    if ((m = path.match(/^\/api\/admin\/shows\/([\w-]+)\/visits$/)) && method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT u.name, v.at FROM visits v JOIN users u ON u.id = v.user_id WHERE v.show_id = ? ORDER BY v.at"
      ).bind(m[1]).all();
      return json({ visits: results });
    }
    if (path === "/api/admin/reset-password" && method === "POST") {
      const { email = "" } = await readBody(req);
      const u = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(String(email).trim().toLowerCase()).first();
      if (!u) return fail("そのメールアドレスの登録はありません", 404);
      const temp = randomToken(6);
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?").bind(await hashPassword(temp, salt), salt, u.id),
        env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
      ]);
      return json({ ok: true, temp_password: temp });
    }
  }

  return fail("not found", 404);
}

export default {
  async fetch(req, env) {
    try {
      return await handle(req, env);
    } catch (e) {
      console.error(e);
      return fail("サーバーでエラーが起きました。時間をおいてお試しください", 500);
    }
  },
};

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
    "SELECT u.id, u.email, u.name, u.is_admin, u.oshi FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?"
  ).bind(token, Date.now()).first();
}

async function startSession(env, userId) {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(token, userId, Date.now() + SESSION_DAYS * 864e5).run();
  return sessionCookie(token, SESSION_DAYS * 86400);
}

async function oshiPerkSettings(env) {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('oshi_perk_title', 'oshi_perk_show')").all();
  const kv = Object.fromEntries(results.map((r) => [r.key, r.value]));
  const show = kv.oshi_perk_show || "";
  const row = show ? await env.DB.prepare("SELECT label, date FROM shows WHERE id = ?").bind(show).first() : null;
  return { title: kv.oshi_perk_title || "推しメン限定特典", show: row ? show : "", showLabel: row ? row.label : "" };
}

// 電子引換券：推しメン（箱推しは除く）とチケット枚数から、達成した段階の引換券を付ける。
// 枚数が減った・推しメンが変わったときは、まだ使っていない引換券だけ外す。userId=0 で全員分。
const TICKETS_SQL = "(SELECT COALESCE(SUM(t.count), 0) FROM tickets t WHERE t.user_id = u.id AND (?3 = '' OR t.show_id = ?3))";
async function syncVouchers(env, userId = 0) {
  const st = await oshiPerkSettings(env);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO vouchers (user_id, oshi, tier, text, kind, expires_at, granted_at)
       SELECT u.id, p.oshi, p.tier, p.text, p.kind, p.expires_at, ?1 FROM users u JOIN oshi_perks p ON p.oshi = u.oshi
        WHERE (?2 = 0 OR u.id = ?2) AND p.tier <= ${TICKETS_SQL}`
    ).bind(Date.now(), userId, st.show),
    env.DB.prepare(
      `DELETE FROM vouchers WHERE used_at IS NULL AND shipped_at IS NULL AND (?2 = 0 OR user_id = ?2) AND ?1 = ?1
         AND NOT EXISTS (SELECT 1 FROM users u JOIN oshi_perks p ON p.oshi = u.oshi
                          WHERE u.id = vouchers.user_id AND p.oshi = vouchers.oshi AND p.tier = vouchers.tier AND p.tier <= ${TICKETS_SQL})`
    ).bind(0, userId, st.show),
  ]);
}
// 日付（YYYY-MM-DD）→ その日の 23:59:59（日本時間）のミリ秒
const endOfDayJst = (d) => Date.parse(`${d}T23:59:59+09:00`);

// 購入番号：全角半角・大文字小文字・空白・ハイフンの違いを無視してそろえる
const orderKey = (n) => String(n ?? "").normalize("NFKC").toUpperCase().replace(/[\s\-‐－ー−_#＃]/g, "");
// 購入番号が登録されている人の、その公演のチケット枚数を「一致した購入番号の枚数の合計」にする
async function applyOrders(env, showId, userIds = null) {
  const where = userIds ? `AND c.user_id IN (${userIds.map(() => "?").join(",")})` : "";
  const { results } = await env.DB.prepare(
    `SELECT c.user_id, COALESCE(SUM(o.qty), 0) AS n FROM order_claims c
       LEFT JOIN ticket_orders o ON o.show_id = c.show_id AND o.order_no = c.order_no
      WHERE c.show_id = ? ${where} GROUP BY c.user_id`
  ).bind(showId, ...(userIds || [])).all();
  const stmts = results.map((r) => env.DB.prepare(
    "INSERT INTO tickets (user_id, show_id, count) VALUES (?, ?, ?) ON CONFLICT(user_id, show_id) DO UPDATE SET count = excluded.count"
  ).bind(r.user_id, showId, r.n));
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  for (const r of results) await syncVouchers(env, r.user_id);
  return results.length;
}

// ログイン名：ニックネームを全角半角・大文字小文字・空白の違いを無視した形にそろえる
const loginKey = (n) => String(n).normalize("NFKC").toLowerCase().replace(/\s+/g, "");
const realEmail = (e) => (String(e || "").includes("@") ? e : "");

// 推しメンとして選べる値（サイトの member.js の OSHI と合わせる）。all は箱推し
const OSHI_IDS = ["karen", "ao", "sena", "ruu", "kurumi", "all"];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTACT_CATEGORIES = ["公演・チケットについて", "グッズについて", "取材・お仕事のご依頼", "その他"];

async function readBody(req) {
  try { return await req.json(); } catch { return {}; }
}

// 入場番号はファン（管理者以外）の入場だけで数える。管理者の入場はデモ扱いで番号を付けない
async function showsWithVisits(env, userId) {
  const u = await env.DB.prepare("SELECT is_admin FROM users WHERE id = ?").bind(userId).first();
  const demo = u && u.is_admin ? 1 : 0;
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.label, s.city, s.venue, s.date, v.at AS visited_at, (s.opens_at <= ?3 AND ?3 <= s.closes_at) AS is_open,
            CASE WHEN v.at IS NULL OR ?2 = 1 THEN NULL
                 ELSE (SELECT COUNT(*) FROM visits v2 JOIN users u2 ON u2.id = v2.user_id
                        WHERE v2.show_id = s.id AND v2.at <= v.at AND u2.is_admin = 0) END AS entry_no
       FROM shows s LEFT JOIN visits v ON v.show_id = s.id AND v.user_id = ?1
      ORDER BY s.sort`
  ).bind(userId, demo, Date.now()).all();
  return results.map((r) => ({ ...r, is_open: !!r.is_open, demo: !!(demo && r.visited_at) }));
}

async function ticketTotal(env, userId) {
  const r = await env.DB.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM tickets WHERE user_id = ?").bind(userId).first();
  return r.n;
}
const HTTPS_RE = /^https:\/\/[^\s"'<>]+$/;

async function handle(req, env) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method;
  // サイト（Vercel）経由の通信では CF-Connecting-IP や x-real-ip が Vercel のサーバーになるため、
  // Vercel が付ける本来の接続元（x-vercel-forwarded-for / x-forwarded-for の先頭）を優先する
  const ip = (req.headers.get("x-vercel-forwarded-for") || req.headers.get("x-forwarded-for") || "").split(",")[0].trim()
    || req.headers.get("CF-Connecting-IP") || "unknown";

  // 書き込み系は JSON のみ受け付け、別サイトからの送信は拒否する
  if (method !== "GET") {
    const origin = req.headers.get("Origin");
    if (origin && !ALLOWED_ORIGINS.includes(origin) && !(env.DEV_ORIGIN && origin === env.DEV_ORIGIN)) return fail("forbidden", 403);
    if (!(req.headers.get("Content-Type") || "").includes("application/json")) return fail("bad request", 400);
  }

  // 新規登録はニックネーム＋パスワード（メールアドレスは聞かない）。ニックネームがログイン名になる
  if (path === "/api/signup" && method === "POST") {
    const { name = "", password = "" } = await readBody(req);
    const n = String(name).trim(), p = String(password), key = loginKey(n);
    if (await limited(env, "signup:" + ip, 10)) return fail("しばらく時間をおいてからお試しください", 429);
    if (n.length < 1 || n.length > 20 || !key) return fail("ニックネームは1〜20文字で入力してください");
    if (n.includes("@")) return fail("ニックネームに「@」は使えません");
    if (p.length < 8 || p.length > 100) return fail("パスワードは8文字以上で入力してください");
    if (await env.DB.prepare("SELECT 1 FROM users WHERE login = ?").bind(key).first())
      return fail("このニックネームはすでに使われています。別のニックネームにしてください");
    const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await hashPassword(p, salt);
    // email 列は必須のため、メールなしの人には「@」を含まない仮の値を入れる（表示や照合には使わない）
    const r = await env.DB.prepare("INSERT INTO users (email, login, name, pw_hash, pw_salt) VALUES (?, ?, ?, ?, ?)")
      .bind("nomail:" + randomToken(12), key, n, hash, salt).run();
    const cookie = await startSession(env, r.meta.last_row_id);
    return json({ ok: true }, 200, { "Set-Cookie": cookie });
  }

  if (path === "/api/login" && method === "POST") {
    // ニックネームでログイン。前からの登録者はメールアドレスでもログインできる
    const { id = "", email = "", password = "" } = await readBody(req);
    const raw = String(id || email).trim();
    const byMail = raw.includes("@"), key = byMail ? raw.toLowerCase() : loginKey(raw);
    if (!key) return fail("ニックネームを入力してください");
    if (await limited(env, "login:" + key, 10) || await limited(env, "loginip:" + ip, 30))
      return fail("ログインの試行回数が多すぎます。15分ほどおいてからお試しください", 429);
    const u = await env.DB.prepare(`SELECT id, pw_hash, pw_salt FROM users WHERE ${byMail ? "email" : "login"} = ?`).bind(key).first();
    if (!u || !safeEqual(await hashPassword(String(password), u.pw_salt), u.pw_hash))
      return fail("ニックネームかパスワードが違います", 401);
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
      user: { name: user.name, email: realEmail(user.email), admin: !!user.is_admin, oshi: user.oshi || null },
      shows: await showsWithVisits(env, user.id),
      tickets: await ticketTotal(env, user.id),
    });
  }

  if (path === "/api/oshi" && method === "POST") {
    if (!user) return fail("ログインしてください", 401);
    const { oshi = null } = await readBody(req);
    if (oshi !== null && !OSHI_IDS.includes(oshi)) return fail("推しメンを選び直してください");
    if (oshi !== (user.oshi || null) && await env.DB.prepare("SELECT 1 FROM vouchers WHERE user_id = ?").bind(user.id).first())
      return fail("特典の引換券が出ているため、推しメンは変更できません。変更したいときはお問い合わせからご連絡ください", 409);
    await env.DB.prepare("UPDATE users SET oshi = ? WHERE id = ?").bind(oshi, user.id).run();
    return json({ ok: true, oshi });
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
      oshi: user.oshi || null,
      show: { id: show.id, label: show.label, city: show.city, venue: show.venue, date: show.date },
      shows: await showsWithVisits(env, user.id),
    });
  }

  // 限定特典：購入枚数に達した段階だけ中身を返す（未達の段階は枚数とタイトルのみ）
  if (path === "/api/perks" && method === "GET") {
    if (!user) return fail("ログインしてください", 401);
    const total = await ticketTotal(env, user.id);
    const { results } = await env.DB.prepare("SELECT tier, title, body, link FROM perks ORDER BY tier").all();
    return json({
      name: user.name,
      tickets: total,
      perks: results.map((p) => total >= p.tier
        ? { tier: p.tier, unlocked: true, title: p.title, body: p.body, link: p.link }
        : { tier: p.tier, unlocked: false, title: p.title }),
    });
  }

  // ---- 推しメン限定特典（推しメンを設定した人なら誰でも見られる。箱推しは全員分） ----
  if (path === "/api/oshi-perks" && method === "GET") {
    if (!user) return fail("ログインしてください", 401);
    const st = await oshiPerkSettings(env);
    if (!user.oshi) return json({ oshi: null, title: st.title });
    const ids = user.oshi === "all" ? OSHI_IDS.filter((x) => x !== "all") : [user.oshi];
    const { results } = await env.DB.prepare(
      `SELECT oshi, tier, text, kind, expires_at FROM oshi_perks WHERE oshi IN (${ids.map(() => "?").join(",")}) ORDER BY tier, sort`
    ).bind(...ids).all();
    const t = st.show
      ? await env.DB.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM tickets WHERE user_id = ? AND show_id = ?").bind(user.id, st.show).first()
      : { n: await ticketTotal(env, user.id) };
    return json({
      oshi: user.oshi, title: st.title, show: st.show, showLabel: st.showLabel, tickets: t.n,
      groups: ids.map((id) => ({ oshi: id, perks: results.filter((p) => p.oshi === id).map(({ tier, text, kind, expires_at }) => ({ tier, text, kind, expires_at })) })),
    });
  }

  // ---- チケット購入番号（ファンが登録 → 運営が取り込んだ CSV と一致したら枚数に反映） ----
  if (path === "/api/orders" && method === "GET") {
    if (!user) return fail("ログインしてください", 401);
    const { results } = await env.DB.prepare(
      `SELECT c.id, c.show_id, c.order_no, c.created_at, o.qty, s.label, s.date
         FROM order_claims c JOIN shows s ON s.id = c.show_id
         LEFT JOIN ticket_orders o ON o.show_id = c.show_id AND o.order_no = c.order_no
        WHERE c.user_id = ? ORDER BY s.sort, c.id`
    ).bind(user.id).all();
    const imported = await env.DB.prepare("SELECT show_id, MAX(imported_at) AS at FROM ticket_orders GROUP BY show_id").all();
    return json({ orders: results, imported: Object.fromEntries(imported.results.map((r) => [r.show_id, r.at])) });
  }
  if (path === "/api/orders" && method === "POST") {
    if (!user) return fail("ログインしてください", 401);
    if (await limited(env, "order:" + user.id, 20)) return fail("登録が続いています。しばらく時間をおいてからお試しください", 429);
    const { show = "", order_no = "" } = await readBody(req);
    const no = orderKey(order_no);
    if (!/^[0-9A-Z]{4,40}$/.test(no)) return fail("購入番号を正しく入力してください（英数字）");
    if (!(await env.DB.prepare("SELECT 1 FROM shows WHERE id = ?").bind(String(show)).first())) return fail("公演を選んでください");
    const mine = await env.DB.prepare("SELECT COUNT(*) AS n FROM order_claims WHERE user_id = ? AND show_id = ?").bind(user.id, show).first();
    if (mine.n >= 10) return fail("1つの公演に登録できる購入番号は10件までです");
    const taken = await env.DB.prepare("SELECT user_id FROM order_claims WHERE show_id = ? AND order_no = ?").bind(show, no).first();
    if (taken) return fail(taken.user_id === user.id ? "この購入番号はすでに登録済みです" : "この購入番号はほかのアカウントで登録されています。心当たりがない場合はお問い合わせください", 409);
    await env.DB.prepare("INSERT INTO order_claims (user_id, show_id, order_no, created_at) VALUES (?, ?, ?, ?)").bind(user.id, show, no, Date.now()).run();
    await applyOrders(env, show, [user.id]);
    return json({ ok: true });
  }
  const om = path.match(/^\/api\/orders\/(\d+)$/);
  if (om && method === "DELETE") {
    if (!user) return fail("ログインしてください", 401);
    const c = await env.DB.prepare("SELECT c.show_id, o.qty FROM order_claims c LEFT JOIN ticket_orders o ON o.show_id = c.show_id AND o.order_no = c.order_no WHERE c.id = ? AND c.user_id = ?").bind(Number(om[1]), user.id).first();
    if (!c) return fail("見つかりません", 404);
    if (c.qty) return fail("枚数に反映済みの購入番号は削除できません。お問い合わせください");
    await env.DB.prepare("DELETE FROM order_claims WHERE id = ?").bind(Number(om[1])).run();
    await applyOrders(env, c.show_id, [user.id]);
    return json({ ok: true });
  }

  // ---- 電子引換券とお届け先 ----
  if (path === "/api/vouchers" && method === "GET") {
    if (!user) return fail("ログインしてください", 401);
    await syncVouchers(env, user.id);
    const { results } = await env.DB.prepare(
      "SELECT id, oshi, tier, text, kind, expires_at, granted_at, used_at, shipped_at FROM vouchers WHERE user_id = ? ORDER BY oshi, tier"
    ).bind(user.id).all();
    const address = await env.DB.prepare("SELECT name, zip, address FROM addresses WHERE user_id = ?").bind(user.id).first();
    return json({ vouchers: results, address: address || null, locked: results.length > 0 });
  }
  const vm = path.match(/^\/api\/vouchers\/(\d+)\/use$/);
  if (vm && method === "POST") {
    if (!user) return fail("ログインしてください", 401);
    if (await limited(env, "pin:" + user.id, 10)) return fail("暗証番号の入力が続いています。しばらく時間をおいてからお試しください", 429);
    const { pin = "" } = await readBody(req);
    const v = await env.DB.prepare("SELECT id, kind, expires_at, used_at FROM vouchers WHERE id = ? AND user_id = ?").bind(Number(vm[1]), user.id).first();
    if (!v) return fail("引換券が見つかりません", 404);
    if (v.kind !== "venue") return fail("この特典は後日郵送でお届けします");
    if (v.used_at) return fail("この引換券は使用済みです");
    if (v.expires_at && Date.now() > v.expires_at) return fail("この引換券は有効期限が切れています");
    const st = await env.DB.prepare("SELECT value FROM settings WHERE key = 'staff_pin'").first();
    if (!st || !st.value) return fail("スタッフ用の暗証番号がまだ設定されていません");
    if (String(pin).trim() !== st.value) return fail("暗証番号が違います");
    const now = Date.now();
    await env.DB.prepare("UPDATE vouchers SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(now, v.id).run();
    return json({ ok: true, used_at: now });
  }
  if (path === "/api/address" && method === "POST") {
    if (!user) return fail("ログインしてください", 401);
    const { name = "", zip = "", address = "" } = await readBody(req);
    const n = String(name).trim(), z = String(zip).trim().replace(/[－ー−]/g, "-"), a = String(address).trim();
    if (!n || n.length > 40) return fail("お名前は1〜40文字で入れてください");
    if (!/^\d{3}-?\d{4}$/.test(z)) return fail("郵便番号は7桁の数字で入れてください（例：123-4567）");
    if (!a || a.length > 200) return fail("住所は1〜200文字で入れてください");
    const zz = z.replace("-", "").replace(/^(\d{3})(\d{4})$/, "$1-$2");
    await env.DB.prepare("INSERT OR REPLACE INTO addresses (user_id, name, zip, address, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(user.id, n, zz, a, Date.now()).run();
    return json({ ok: true, address: { name: n, zip: zz, address: a } });
  }

  // ---- お問い合わせ（ログイン不要。内容は管理画面で確認する） ----
  if (path === "/api/contact" && method === "POST") {
    const { name = "", email = "", category = "", message = "", website = "" } = await readBody(req);
    if (String(website)) return json({ ok: true }); // 人には見えない欄。埋まっていたら機械の送信とみなして黙って捨てる
    if (await limited(env, "contact:" + ip, 5)) return fail("送信が続いています。しばらく時間をおいてからお試しください", 429);
    const n = String(name).trim(), e = String(email).trim(), c = String(category).trim(), msg = String(message).trim();
    if (n.length < 1 || n.length > 50) return fail("お名前は50文字以内で入力してください");
    if (!EMAIL_RE.test(e) || e.length > 200) return fail("メールアドレスを正しく入力してください");
    if (!CONTACT_CATEGORIES.includes(c)) return fail("お問い合わせの種類を選んでください");
    if (msg.length < 1 || msg.length > 2000) return fail("お問い合わせ内容は2000文字以内で入力してください");
    await env.DB.prepare("INSERT INTO contacts (name, email, category, message, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(n, e, c, msg, Date.now()).run();
    return json({ ok: true });
  }

  // ---- 管理（運営スタッフ用） ----
  if (path.startsWith("/api/admin/")) {
    if (!user) return fail("ログインしてください", 401);
    if (!user.is_admin) return fail("管理者のみ使えます", 403);
    let m;

    if (path === "/api/admin/shows" && method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT s.id, s.label, s.city, s.venue, s.date, s.code, s.opens_at, s.closes_at,
                (SELECT COUNT(*) FROM visits v JOIN users u ON u.id = v.user_id WHERE v.show_id = s.id AND u.is_admin = 0) AS visits,
                (SELECT COUNT(*) FROM visits v JOIN users u ON u.id = v.user_id WHERE v.show_id = s.id AND u.is_admin = 1) AS demo_visits
           FROM shows s ORDER BY s.sort`
      ).all();
      const users = await env.DB.prepare("SELECT SUM(is_admin = 0) AS fans, SUM(is_admin = 1) AS admins FROM users").first();
      return json({ shows: results, users: users.fans || 0, admins: users.admins || 0 });
    }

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
        "SELECT u.name, u.oshi, v.at, u.is_admin AS demo FROM visits v JOIN users u ON u.id = v.user_id WHERE v.show_id = ? ORDER BY u.is_admin, v.at"
      ).bind(m[1]).all();
      return json({ visits: results });
    }
    // 入場記録の書き出し（管理画面で CSV にしてダウンロードする）
    if (path === "/api/admin/visits-export" && method === "GET") {
      const show = url.searchParams.get("show") || "";
      const { results } = await env.DB.prepare(
        `SELECT s.id AS show_id, s.label, s.date, s.venue, v.at, u.name, CASE WHEN u.email LIKE '%@%' THEN u.email ELSE '' END AS email, u.is_admin, u.oshi,
                CASE WHEN u.is_admin = 1 THEN NULL
                     ELSE ROW_NUMBER() OVER (PARTITION BY v.show_id, u.is_admin ORDER BY v.at) END AS entry_no,
                (SELECT COALESCE(SUM(t.count), 0) FROM tickets t WHERE t.user_id = u.id) AS tickets
           FROM visits v JOIN users u ON u.id = v.user_id JOIN shows s ON s.id = v.show_id
          WHERE ?1 = '' OR v.show_id = ?1
          ORDER BY s.sort, u.is_admin, v.at`
      ).bind(show).all();
      return json({ visits: results });
    }
    // 登録者の一覧（ニックネーム・メールアドレス・登録日・入場数・チケット枚数）
    if (path === "/api/admin/members" && method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT u.id, u.name, CASE WHEN u.email LIKE '%@%' THEN u.email ELSE '' END AS email, u.is_admin, u.created_at, u.oshi,
                (SELECT COUNT(*) FROM visits v WHERE v.user_id = u.id) AS visits,
                (SELECT group_concat(s.city, '・') FROM visits v JOIN shows s ON s.id = v.show_id WHERE v.user_id = u.id) AS visited,
                (SELECT COALESCE(SUM(t.count), 0) FROM tickets t WHERE t.user_id = u.id) AS tickets
           FROM users u ORDER BY u.id DESC LIMIT 5000`
      ).all();
      return json({ members: results });
    }
    // ファンの検索（ニックネームかメールアドレスの一部）と、公演ごとのチケット枚数
    if (path === "/api/admin/users" && method === "GET") {
      const q = (url.searchParams.get("q") || "").trim().toLowerCase();
      if (!q) return json({ users: [] });
      const like = "%" + q.replace(/[%_\\]/g, "\\$&") + "%";
      const { results: users } = await env.DB.prepare(
        "SELECT id, name, CASE WHEN email LIKE '%@%' THEN email ELSE '' END AS email, is_admin FROM users WHERE lower(name) LIKE ?1 ESCAPE '\\' OR email LIKE ?1 ESCAPE '\\' ORDER BY id LIMIT 30"
      ).bind(like).all();
      if (!users.length) return json({ users: [] });
      const ids = users.map((u) => u.id);
      const { results: rows } = await env.DB.prepare(
        `SELECT user_id, show_id, count FROM tickets WHERE user_id IN (${ids.map(() => "?").join(",")})`
      ).bind(...ids).all();
      for (const u of users) {
        u.tickets = Object.fromEntries(rows.filter((r) => r.user_id === u.id).map((r) => [r.show_id, r.count]));
      }
      return json({ users });
    }
    if ((m = path.match(/^\/api\/admin\/users\/(\d+)\/tickets$/)) && method === "POST") {
      const { counts = {} } = await readBody(req);
      const { results: shows } = await env.DB.prepare("SELECT id FROM shows").all();
      const stmts = [];
      for (const { id } of shows) {
        if (!(id in counts)) continue;
        const n = Number(counts[id]);
        if (!Number.isInteger(n) || n < 0 || n > 999) return fail("枚数は0〜999の整数で入力してください");
        stmts.push(env.DB.prepare(
          "INSERT INTO tickets (user_id, show_id, count) VALUES (?, ?, ?) ON CONFLICT(user_id, show_id) DO UPDATE SET count = excluded.count"
        ).bind(Number(m[1]), id, n));
      }
      if (stmts.length) await env.DB.batch(stmts);
      await syncVouchers(env, Number(m[1]));
      return json({ ok: true, total: await ticketTotal(env, Number(m[1])) });
    }
    // 限定特典の中身の編集
    if (path === "/api/admin/perks" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT tier, title, body, link FROM perks ORDER BY tier").all();
      const counts = {};
      for (const p of results) {
        const r = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM (SELECT t.user_id FROM tickets t JOIN users u ON u.id = t.user_id WHERE u.is_admin = 0 GROUP BY t.user_id HAVING SUM(t.count) >= ?)"
        ).bind(p.tier).first();
        counts[p.tier] = r.n;
      }
      return json({ perks: results.map((p) => ({ ...p, reached: counts[p.tier] })) });
    }
    if (path === "/api/admin/perks" && method === "POST") {
      const { tier, title = "", body = "", link = "" } = await readBody(req);
      const t = String(title).trim(), b = String(body), l = String(link).trim();
      if (t.length > 60 || b.length > 2000) return fail("タイトルは60文字、本文は2000文字までです");
      if (l && !HTTPS_RE.test(l)) return fail("リンクは https:// で始まるURLを入れてください");
      const r = await env.DB.prepare("UPDATE perks SET title = ?, body = ?, link = ?, updated_at = ? WHERE tier = ?")
        .bind(t, b, l, Date.now(), Number(tier)).run();
      if (!r.meta.changes) return fail("その段階はありません", 404);
      return json({ ok: true });
    }
    // 推しメン限定特典の内容（メンバーごとの段階と内容、タイトル、枚数を数える公演）
    if (path === "/api/admin/oshi-perks" && method === "GET") {
      const st = await oshiPerkSettings(env);
      const { results } = await env.DB.prepare("SELECT oshi, tier, text, kind, expires_at FROM oshi_perks ORDER BY oshi, tier, sort").all();
      const pin = await env.DB.prepare("SELECT value FROM settings WHERE key = 'staff_pin'").first();
      return json({ title: st.title, show: st.show, pin: pin ? pin.value : "", perks: results });
    }
    if (path === "/api/admin/oshi-perks/settings" && method === "POST") {
      const { title = "", show = "", pin = "" } = await readBody(req);
      const t = String(title).trim(), sh = String(show), pn = String(pin).trim();
      if (t.length > 60) return fail("タイトルは60文字までです");
      if (pn && !/^\d{4,8}$/.test(pn)) return fail("暗証番号は4〜8桁の数字にしてください");
      if (sh && !(await env.DB.prepare("SELECT 1 FROM shows WHERE id = ?").bind(sh).first())) return fail("その公演はありません");
      await env.DB.batch([
        env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('oshi_perk_title', ?)").bind(t),
        env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('oshi_perk_show', ?)").bind(sh),
        env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('staff_pin', ?)").bind(pn),
      ]);
      await syncVouchers(env);
      return json({ ok: true });
    }
    if (path === "/api/admin/oshi-perks" && method === "POST") {
      const { oshi = "", perks = [] } = await readBody(req);
      if (!OSHI_IDS.includes(oshi) || oshi === "all") return fail("メンバーを選び直してください");
      if (!Array.isArray(perks) || perks.length > 20) return fail("特典は20段階までです");
      const rows = [];
      for (const p of perks) {
        const tier = Number(p?.tier), text = String(p?.text ?? "").trim(), kind = p?.kind === "mail" ? "mail" : "venue";
        const exp = String(p?.expires ?? "").trim();
        if (!Number.isInteger(tier) || tier < 1 || tier > 999) return fail("枚数は1〜999の数字で入れてください");
        if (!text || text.length > 200) return fail("各段階の内容は1〜200文字で入れてください");
        if (exp && !/^\d{4}-\d{2}-\d{2}$/.test(exp)) return fail("利用期限は日付で入れてください");
        if (rows.some((r) => r[0] === tier)) return fail(`${tier}枚の段階が2つあります。1つにまとめてください`);
        rows.push([tier, text, kind, exp ? endOfDayJst(exp) : null]);
      }
      await env.DB.batch([
        env.DB.prepare("DELETE FROM oshi_perks WHERE oshi = ?").bind(oshi),
        ...rows.map(([tier, text, kind, exp], i) => env.DB.prepare("INSERT INTO oshi_perks (oshi, sort, tier, text, kind, expires_at) VALUES (?, ?, ?, ?, ?, ?)").bind(oshi, i + 1, tier, text, kind, exp)),
        // まだ使っていない引換券にも、新しい内容・受け取り方・期限を反映する
        env.DB.prepare(`UPDATE vouchers SET text = p.text, kind = p.kind, expires_at = p.expires_at
                          FROM oshi_perks p WHERE p.oshi = vouchers.oshi AND p.tier = vouchers.tier
                           AND vouchers.oshi = ? AND vouchers.used_at IS NULL AND vouchers.shipped_at IS NULL`).bind(oshi),
      ]);
      await syncVouchers(env);
      return json({ ok: true });
    }
    // TicketDive の CSV から取り込んだ購入番号と枚数（ブラウザで購入番号と枚数だけ取り出して送る）
    if (path === "/api/admin/orders/import" && method === "POST") {
      const { show = "", orders = [], replace = true } = await readBody(req);
      if (!(await env.DB.prepare("SELECT 1 FROM shows WHERE id = ?").bind(String(show)).first())) return fail("公演を選んでください");
      if (!Array.isArray(orders) || !orders.length || orders.length > 5000) return fail("取り込む購入番号がありません（5000件まで）");
      const map = new Map();
      for (const o of orders) {
        const no = orderKey(o?.no), q = Number(o?.qty);
        if (!/^[0-9A-Z]{1,40}$/.test(no) || !Number.isInteger(q) || q < 0 || q > 999) continue;
        map.set(no, (map.get(no) || 0) + q);
      }
      if (!map.size) return fail("購入番号と枚数を読み取れませんでした。列の選び方を確かめてください");
      const now = Date.now();
      const stmts = [...map].map(([no, q]) => env.DB.prepare(
        "INSERT INTO ticket_orders (show_id, order_no, qty, imported_at) VALUES (?, ?, ?, ?) ON CONFLICT(show_id, order_no) DO UPDATE SET qty = excluded.qty, imported_at = excluded.imported_at"
      ).bind(show, no, q, now));
      if (replace) await env.DB.prepare("DELETE FROM ticket_orders WHERE show_id = ?").bind(show).run();
      for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
      const users = await applyOrders(env, show);
      const m2 = await env.DB.prepare(
        "SELECT COUNT(*) AS claims, SUM(CASE WHEN o.order_no IS NOT NULL THEN 1 ELSE 0 END) AS matched FROM order_claims c LEFT JOIN ticket_orders o ON o.show_id = c.show_id AND o.order_no = c.order_no WHERE c.show_id = ?"
      ).bind(show).first();
      return json({ ok: true, orders: map.size, tickets: [...map.values()].reduce((a, b) => a + b, 0), users, claims: m2.claims, matched: m2.matched || 0 });
    }
    if (path === "/api/admin/orders" && method === "GET") {
      const show = url.searchParams.get("show") || "";
      const { results } = await env.DB.prepare(
        `SELECT c.id, c.order_no, c.created_at, o.qty, u.id AS user_id, u.name, u.is_admin
           FROM order_claims c JOIN users u ON u.id = c.user_id
           LEFT JOIN ticket_orders o ON o.show_id = c.show_id AND o.order_no = c.order_no
          WHERE c.show_id = ? ORDER BY c.created_at DESC LIMIT 5000`
      ).bind(show).all();
      const t = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(qty), 0) AS q, MAX(imported_at) AS at FROM ticket_orders WHERE show_id = ?").bind(show).first();
      return json({ claims: results, imported: { orders: t.n, tickets: t.q, at: t.at } });
    }
    if ((m = path.match(/^\/api\/admin\/orders\/(\d+)$/)) && method === "DELETE") {
      const c = await env.DB.prepare("SELECT show_id, user_id FROM order_claims WHERE id = ?").bind(Number(m[1])).first();
      if (!c) return fail("見つかりません", 404);
      await env.DB.prepare("DELETE FROM order_claims WHERE id = ?").bind(Number(m[1])).run();
      const left = await env.DB.prepare("SELECT 1 FROM order_claims WHERE user_id = ? AND show_id = ?").bind(c.user_id, c.show_id).first();
      if (left) await applyOrders(env, c.show_id, [c.user_id]);
      else { await env.DB.prepare("UPDATE tickets SET count = 0 WHERE user_id = ? AND show_id = ?").bind(c.user_id, c.show_id).run(); await syncVouchers(env, c.user_id); }
      return json({ ok: true });
    }
    // 電子引換券の一覧（誰がどの特典を使ったか／郵送の送り先）
    if (path === "/api/admin/vouchers" && method === "GET") {
      await syncVouchers(env);
      const { results } = await env.DB.prepare(
        `SELECT v.id, v.oshi, v.tier, v.text, v.kind, v.expires_at, v.granted_at, v.used_at, v.shipped_at,
                u.id AS user_id, u.name AS nickname, CASE WHEN u.email LIKE '%@%' THEN u.email ELSE '' END AS email, a.name AS ship_name, a.zip, a.address
           FROM vouchers v JOIN users u ON u.id = v.user_id LEFT JOIN addresses a ON a.user_id = v.user_id
          WHERE u.is_admin = 0 OR ?1 = 1
          ORDER BY v.granted_at DESC, v.oshi, v.tier LIMIT 5000`
      ).bind(url.searchParams.get("demo") === "1" ? 1 : 0).all();
      return json({ vouchers: results });
    }
    if ((m = path.match(/^\/api\/admin\/vouchers\/(\d+)$/)) && method === "POST") {
      const { action = "" } = await readBody(req);
      const id = Number(m[1]), now = Date.now();
      const sql = {
        ship: "UPDATE vouchers SET shipped_at = ? WHERE id = ? AND kind = 'mail'",
        unship: "UPDATE vouchers SET shipped_at = NULL WHERE id = ?",
        use: "UPDATE vouchers SET used_at = ? WHERE id = ? AND used_at IS NULL",
        unuse: "UPDATE vouchers SET used_at = NULL WHERE id = ?",
      }[action];
      if (!sql) return fail("操作を選び直してください");
      const stmt = env.DB.prepare(sql);
      const r = await (action.startsWith("un") ? stmt.bind(id) : stmt.bind(now, id)).run();
      if (!r.meta.changes) return fail("引換券が見つからないか、すでにその状態です", 404);
      return json({ ok: true });
    }
    // 管理者の一覧と、管理者にする／外す
    if (path === "/api/admin/admins" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT id, name, CASE WHEN email LIKE '%@%' THEN email ELSE '' END AS email FROM users WHERE is_admin = 1 ORDER BY id").all();
      return json({ admins: results, me: user.id });
    }
    if ((m = path.match(/^\/api\/admin\/users\/(\d+)\/admin$/)) && method === "POST") {
      const id = Number(m[1]), { admin } = await readBody(req);
      if (!admin && id === user.id) return fail("自分自身を管理者から外すことはできません。ほかの管理者に頼んでください");
      const r = await env.DB.prepare("UPDATE users SET is_admin = ? WHERE id = ?").bind(admin ? 1 : 0, id).run();
      if (!r.meta.changes) return fail("その登録者はいません", 404);
      return json({ ok: true });
    }
    // お問い合わせの一覧と対応済みの切り替え
    if (path === "/api/admin/contacts" && method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, name, email, category, message, done, created_at FROM contacts ORDER BY created_at DESC LIMIT 200"
      ).all();
      return json({ contacts: results });
    }
    if ((m = path.match(/^\/api\/admin\/contacts\/(\d+)$/)) && method === "POST") {
      const { done } = await readBody(req);
      const r = await env.DB.prepare("UPDATE contacts SET done = ? WHERE id = ?").bind(done ? 1 : 0, Number(m[1])).run();
      if (!r.meta.changes) return fail("そのお問い合わせはありません", 404);
      return json({ ok: true });
    }
    if ((m = path.match(/^\/api\/admin\/contacts\/(\d+)\/delete$/)) && method === "POST") {
      await env.DB.prepare("DELETE FROM contacts WHERE id = ?").bind(Number(m[1])).run();
      return json({ ok: true });
    }
    if (path === "/api/admin/reset-password" && method === "POST") {
      const { id = "", email = "" } = await readBody(req);
      const raw = String(id || email).trim(), byMail = raw.includes("@");
      const u = raw && await env.DB.prepare(`SELECT id FROM users WHERE ${byMail ? "email" : "login"} = ?`).bind(byMail ? raw.toLowerCase() : loginKey(raw)).first();
      if (!u) return fail("そのニックネーム（メールアドレス）の登録はありません", 404);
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

// 藤咲かれん個人サイトの API と管理画面（Cloudflare Workers + D1）。静的ページ（public/）は Worker に同梱して配る。
import { ADMIN_HTML } from "./admin-page.js";
import { serveStatic } from "./static.js";

const SESSION_DAYS = 90;
const PBKDF2_ITER = 100000;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
const fail = (msg, status = 400) => json({ error: msg }, status);

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const randomToken = (bytes = 32) =>
  b64(crypto.getRandomValues(new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const newSalt = () => b64(crypto.getRandomValues(new Uint8Array(16)));

async function hashPassword(password, saltB64) {
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return b64(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt, iterations: PBKDF2_ITER }, key, 512));
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const sessionToken = (req) => (req.headers.get("Cookie") || "").match(/(?:^|;\s*)sid=([^;]+)/)?.[1];
const sessionCookie = (token, maxAge) => `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// 回数の制限（15分で max 回まで）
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

async function startSession(env, memberId) {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (token, member_id, expires_at) VALUES (?, ?, ?)")
    .bind(token, memberId, Date.now() + SESSION_DAYS * 864e5).run();
  return sessionCookie(token, SESSION_DAYS * 86400);
}

const COLS = "m.id, m.member_no, m.x_id, m.name, m.vip, m.front, m.general, m.is_admin, m.joined_at";

async function currentMember(req, env) {
  const token = sessionToken(req);
  if (!token) return null;
  return env.DB.prepare(`SELECT ${COLS} FROM sessions s JOIN members m ON m.id = s.member_id WHERE s.token = ? AND s.expires_at > ?`)
    .bind(token, Date.now()).first();
}

// 日本時間の YYYY.MM.DD
const jstDate = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10).replaceAll("-", ".");

const view = (r) => ({
  no: r.member_no, name: r.name, x: r.x_id, vip: r.vip, front: r.front, general: r.general,
  total: r.vip + r.front + r.general, joined: jstDate(r.joined_at), admin: !!r.is_admin,
});

// @ や プロフィールURL を除いて小文字にそろえる。使えない形なら null
function normalizeX(value) {
  const id = String(value ?? "").normalize("NFKC").trim()
    .replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, "").replace(/[/?#].*$/, "")
    .replace(/^@/, "").toLowerCase();
  return /^[a-z0-9_]{1,15}$/.test(id) ? id : null;
}

// 名前と枚数の確認。問題があれば error を返す
function profile(body) {
  const name = String(body.name ?? "").trim();
  if (name.length < 1 || name.length > 20) return { error: "名前は1〜20文字で入力してください" };
  const counts = [];
  for (const key of ["vip", "front", "general"]) {
    const v = body[key];
    const n = typeof v === "number" ? v : /^\d{1,2}$/.test(v) ? Number(v) : NaN;
    if (!Number.isInteger(n) || n < 0 || n > 99) return { error: "チケットの枚数は0〜99の数字で入力してください" };
    counts.push(n);
  }
  return { name, counts };
}

async function readBody(req) {
  try { return (await req.json()) || {}; } catch { return {}; }
}

async function listMembers(env) {
  const { results } = await env.DB.prepare(`SELECT ${COLS} FROM members m ORDER BY m.is_admin, m.member_no`).all();
  return results.map((r) => ({ id: r.id, ...view(r) }));
}

function membersCsv(members) {
  // =,+,-,@ などで始まる値は表計算ソフトで数式にならないようにする
  const cell = (v) => {
    const s = String(v);
    return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`;
  };
  const rows = members.filter((m) => !m.admin).map((m) => [
    cell(String(m.no).padStart(4, "0")), cell(m.name),
    cell(m.x), // @ は付けない（表計算ソフトが数式と解釈することがあるため）
    cell(m.vip), cell(m.front), cell(m.general), cell(m.total), cell(m.joined),
  ].join(","));
  return "﻿" + ["団員番号,名前,XのID,VIP,前方,一般,合計,入団日", ...rows].join("\r\n") + "\r\n";
}

async function api(req, env, path) {
  const method = req.method;
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";

  // 書き込みは、このサイトからの JSON だけ受け付ける
  if (method !== "GET") {
    const origin = req.headers.get("Origin");
    if (origin && origin !== new URL(req.url).origin) return fail("forbidden", 403);
    if (!(req.headers.get("Content-Type") || "").includes("application/json")) return fail("bad request", 400);
  }

  if (path === "/api/join" && method === "POST") {
    const body = await readBody(req);
    if (await limited(env, "join:" + ip, 30)) return fail("しばらく時間をおいてからお試しください", 429);
    const x = normalizeX(body.x);
    if (!x) return fail("XのアカウントIDを正しく入力してください（半角英数字と _ で15文字まで）");
    const p = profile(body);
    if (p.error) return fail(p.error);
    const password = String(body.password ?? "");
    if (password.length < 8 || password.length > 100) return fail("パスワードは8文字以上で入力してください");
    const taken = "このXのIDはすでに入団しています。ログインしてください";
    if (await env.DB.prepare("SELECT 1 FROM members WHERE x_id = ?").bind(x).first()) return fail(taken);
    const salt = newSalt();
    const hash = await hashPassword(password, salt);
    let id;
    try {
      // 番号の発行と登録をまとめて行う（失敗したら番号も戻る）
      const [, inserted] = await env.DB.batch([
        env.DB.prepare("UPDATE counter SET n = n + 1 WHERE id = 1"),
        env.DB.prepare(
          "INSERT INTO members (member_no, x_id, name, vip, front, general, pw_hash, pw_salt, joined_at) VALUES ((SELECT n FROM counter WHERE id = 1), ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(x, p.name, ...p.counts, hash, salt, Date.now()),
      ]);
      id = inserted.meta.last_row_id;
    } catch (e) {
      if (String(e).includes("UNIQUE")) return fail(taken);
      throw e;
    }
    return json({ ok: true }, 200, { "Set-Cookie": await startSession(env, id) });
  }

  if (path === "/api/login" && method === "POST") {
    const body = await readBody(req);
    const x = normalizeX(body.x);
    if ((await limited(env, "login:" + x, 10)) || (await limited(env, "loginip:" + ip, 30)))
      return fail("ログインの試行回数が多すぎます。15分ほどおいてからお試しください", 429);
    const m = x && (await env.DB.prepare("SELECT id, pw_hash, pw_salt FROM members WHERE x_id = ?").bind(x).first());
    if (!m || !safeEqual(await hashPassword(String(body.password ?? ""), m.pw_salt), m.pw_hash))
      return fail("XのIDかパスワードが違います", 401);
    return json({ ok: true }, 200, { "Set-Cookie": await startSession(env, m.id) });
  }

  if (path === "/api/logout" && method === "POST") {
    const token = sessionToken(req);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
  }

  const me = await currentMember(req, env);

  if (path === "/api/me" && method === "GET") return json({ member: me ? view(me) : null });

  if (!me) return fail("ログインしてください", 401);

  if (path === "/api/me" && method === "POST") {
    const p = profile(await readBody(req));
    if (p.error) return fail(p.error);
    await env.DB.prepare("UPDATE members SET name = ?, vip = ?, front = ?, general = ? WHERE id = ?")
      .bind(p.name, ...p.counts, me.id).run();
    return json({ ok: true });
  }

  // ---- ここから管理者だけ ----
  if (!path.startsWith("/api/admin/")) return fail("not found", 404);
  if (!me.is_admin) return fail("管理者のみ使えます", 403);

  if (path === "/api/admin/members" && method === "GET")
    return json({ members: (await listMembers(env)).map((m) => ({ ...m, self: m.id === me.id })) });

  if (path === "/api/admin/members.csv" && method === "GET") {
    return new Response(membersCsv(await listMembers(env)), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="karen-gundan.csv"',
        "Cache-Control": "no-store",
      },
    });
  }

  const route = path.match(/^\/api\/admin\/members\/(\d+)(\/reset|\/delete|\/promote|\/demote)?$/);
  if (route && method === "POST") {
    const [, id, action] = route;
    const target = await env.DB.prepare("SELECT id, name, is_admin FROM members WHERE id = ?").bind(Number(id)).first();
    if (!target) return fail("その団員はいません", 404);
    if (action === "/delete") {
      if (target.is_admin) return fail("管理者はここから削除できません");
      await env.DB.batch([
        env.DB.prepare("DELETE FROM sessions WHERE member_id = ?").bind(target.id),
        env.DB.prepare("DELETE FROM members WHERE id = ?").bind(target.id),
      ]);
      return json({ ok: true });
    }
    if (action === "/promote") {
      if (target.is_admin) return fail("すでに管理者です");
      // 管理者は番号なし。元の番号は欠番になる
      await env.DB.prepare("UPDATE members SET is_admin = 1, member_no = NULL WHERE id = ?").bind(target.id).run();
      return json({ ok: true });
    }
    if (action === "/demote") {
      if (!target.is_admin) return fail("管理者ではありません");
      if (target.id === me.id) return fail("自分は管理者から外せません");
      // ファンに戻すときは新しい団員番号を発行する
      await env.DB.batch([
        env.DB.prepare("UPDATE counter SET n = n + 1 WHERE id = 1"),
        env.DB.prepare("UPDATE members SET is_admin = 0, member_no = (SELECT n FROM counter WHERE id = 1) WHERE id = ? AND is_admin = 1").bind(target.id),
      ]);
      return json({ ok: true });
    }
    if (action === "/reset") {
      const temp = randomToken(9);
      const salt = newSalt();
      await env.DB.batch([
        env.DB.prepare("UPDATE members SET pw_hash = ?, pw_salt = ? WHERE id = ?").bind(await hashPassword(temp, salt), salt, target.id),
        env.DB.prepare("DELETE FROM sessions WHERE member_id = ?").bind(target.id),
      ]);
      return json({ ok: true, temp_password: temp });
    }
    const p = profile({ ...(await readBody(req)), name: target.name });
    if (p.error) return fail(p.error);
    await env.DB.prepare("UPDATE members SET vip = ?, front = ?, general = ? WHERE id = ?").bind(...p.counts, target.id).run();
    return json({ ok: true });
  }

  return fail("not found", 404);
}

async function adminPage(req, env) {
  const me = await currentMember(req, env);
  // 管理者でなければ、中身を返さずマイページへ
  if (!me?.is_admin) return new Response(null, { status: 302, headers: { Location: "/mypage/", "Cache-Control": "no-store" } });
  return new Response(ADMIN_HTML, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY" },
  });
}

export default {
  async fetch(req, env) {
    try {
      let path = new URL(req.url).pathname;
      try { path = decodeURIComponent(path); } catch { /* 壊れた表記はそのまま扱う */ }
      if (/^\/+admin(\/|$)/i.test(path)) return await adminPage(req, env);
      if (path.startsWith("/api/")) return await api(req, env, path.replace(/\/+$/, ""));
      return serveStatic(req, path);
    } catch (e) {
      console.error(e);
      return fail("サーバーでエラーが起きました。時間をおいてお試しください", 500);
    }
  },
};

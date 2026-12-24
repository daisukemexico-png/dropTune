import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { makeDB } from "./d1.mjs";

const O = "https://gundan.example";
const setup = () => ({ DB: makeDB() });

async function call(env, path, { body, cookie, method, headers = {}, ip = "1.1.1.1" } = {}) {
  method ||= body ? "POST" : "GET";
  const h = { "CF-Connecting-IP": ip, ...(cookie ? { Cookie: cookie } : {}), ...(method === "GET" ? {} : { Origin: O, "Content-Type": "application/json" }), ...headers };
  const res = await worker.fetch(new Request(O + path, { method, headers: h, body: body && JSON.stringify(body) }), env);
  const bytes = Buffer.from(await res.arrayBuffer());
  const text = bytes.toString("utf8");
  let data = null; try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, bytes, headers: res.headers, cookie: (res.headers.get("Set-Cookie") || "").split(";")[0] };
}
const fan = (x, over = {}) => ({ name: "ファン", x, vip: 0, front: 0, general: 0, password: "password123", ...over });
const join = (env, x, over) => call(env, "/api/join", { body: fan(x, over) });
const me = async (env, cookie) => (await call(env, "/api/me", { cookie })).data.member;
async function makeAdmin(env, x = "staff") {
  const r = await join(env, x);
  env.DB.raw.exec(`UPDATE members SET is_admin = 1, member_no = NULL WHERE x_id = '${x}'; UPDATE counter SET n = (SELECT COALESCE(MAX(member_no), 0) FROM members);`);
  return r.cookie;
}

test("join issues sequential numbers and normalizes X ID", async () => {
  const env = setup();
  const a = await join(env, "@Karen_X");
  const b = await join(env, "other");
  assert.equal(a.status, 200);
  assert.equal((await me(env, a.cookie)).no, 1);
  assert.equal((await me(env, a.cookie)).x, "karen_x");
  assert.equal((await me(env, b.cookie)).no, 2);
  for (const dup of ["＠karen_x", "https://x.com/karen_x", "KAREN_X"]) assert.equal((await join(env, dup)).status, 400, dup);
  for (const bad of ["", "a b", "x".repeat(16), "かれん"]) assert.equal((await join(env, bad)).status, 400, bad);
  assert.match((await me(env, a.cookie)).joined, /^\d{4}\.\d{2}\.\d{2}$/);
});

test("login works with any spelling of the X ID", async () => {
  const env = setup();
  await join(env, "karen_x");
  const ok = await call(env, "/api/login", { body: { x: "@KAREN_X", password: "password123" } });
  assert.equal((await me(env, ok.cookie)).x, "karen_x");
  assert.equal((await call(env, "/api/login", { body: { x: "karen_x", password: "wrongpass" } })).status, 401);
});

test("rejects bad counts, names and passwords", async () => {
  const env = setup();
  for (const v of [-1, 1.5, "", "2a", 100, null]) assert.equal((await join(env, "u1", { vip: v })).status, 400, String(v));
  assert.equal((await join(env, "u1", { name: " " })).status, 400);
  assert.equal((await join(env, "u1", { name: "あ".repeat(21) })).status, 400);
  assert.equal((await join(env, "u1", { password: "short" })).status, 400);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM members").get().n, 0);
});

test("member can edit name and counts, not the X ID", async () => {
  const env = setup();
  const a = await join(env, "karen_x");
  await call(env, "/api/me", { cookie: a.cookie, body: { name: "新しい名前", vip: 1, front: "2", general: 3, x: "hijack" } });
  const m = await me(env, a.cookie);
  assert.deepEqual([m.name, m.x, m.vip, m.front, m.general, m.total], ["新しい名前", "karen_x", 1, 2, 3, 6]);
});

test("deleted numbers are not reused", async () => {
  const env = setup();
  const admin = await makeAdmin(env);
  await join(env, "a");
  const id = (await call(env, "/api/admin/members", { cookie: admin })).data.members.find((m) => m.x === "a").id;
  await call(env, `/api/admin/members/${id}/delete`, { cookie: admin, body: {} });
  assert.equal((await me(env, (await join(env, "b")).cookie)).no, 2);
});

test("admin page is only served to admins", async () => {
  const env = setup();
  const user = (await join(env, "fan")).cookie;
  const admin = await makeAdmin(env);
  for (const path of ["/admin", "/admin/", "/ADMIN/", "/admin/index.html", "/%61dmin/"]) {
    for (const cookie of [undefined, user]) {
      const r = await call(env, path, { cookie });
      assert.equal(r.status, 302, path);
      assert.equal(r.headers.get("Location"), "/mypage/");
      assert.ok(!r.text.includes("<"), path);
    }
    const r = await call(env, path, { cookie: admin });
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get("Content-Type"), /text\/html/);
    assert.equal(r.headers.get("Cache-Control"), "no-store");
  }
});

test("admin API is forbidden to fans", async () => {
  const env = setup();
  const user = (await join(env, "fan")).cookie;
  for (const [path, body] of [["/api/admin/members"], ["/api/admin/members.csv"], ["/api/admin/members/1/reset", {}], ["/api/admin/members/1/delete", {}], ["/api/admin/members/1/promote", {}], ["/api/admin/members/1/demote", {}], ["/api/admin/members/1", { vip: 1, front: 0, general: 0 }]]) {
    assert.equal((await call(env, path, { body })).status, 401, path);
    assert.equal((await call(env, path, { body, cookie: user })).status, 403, path);
  }
});

test("admin list and CSV", async () => {
  const env = setup();
  const admin = await makeAdmin(env);
  await join(env, "a", { name: "=1+1", vip: 2, front: 1 });
  await join(env, "b", { name: 'あ,"い"', general: 4 });
  const list = (await call(env, "/api/admin/members", { cookie: admin })).data.members;
  const a = list.find((m) => m.x === "a");
  assert.deepEqual([a.no, a.vip, a.front, a.general, a.total], [1, 2, 1, 0, 3]);
  assert.equal(list.find((m) => m.x === "staff").admin, true);
  await call(env, `/api/admin/members/${a.id}`, { cookie: admin, body: { vip: 5, front: 0, general: 0 } });
  const csv = await call(env, "/api/admin/members.csv", { cookie: admin });
  assert.match(csv.headers.get("Content-Disposition"), /filename="karen-gundan\.csv"/);
  assert.deepEqual([...csv.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const lines = csv.text.replace(/^﻿/, "").trim().split("\r\n");
  assert.equal(lines.length, 3); // 見出し + ファン2人（管理者は入れない）
  assert.match(lines[0], /団員番号,名前,XのID,VIP,前方,一般,合計,入団日/);
  assert.match(lines[1], /^"0001","'=1\+1","a","5","0","0","5",/);
  assert.match(lines[2], /"あ,""い"""/);
});

test("password reset replaces password and ends sessions", async () => {
  const env = setup();
  const admin = await makeAdmin(env);
  const a = await join(env, "a");
  const id = (await call(env, "/api/admin/members", { cookie: admin })).data.members.find((m) => m.x === "a").id;
  const temp = (await call(env, `/api/admin/members/${id}/reset`, { cookie: admin, body: {} })).data.temp_password;
  assert.ok(temp.length >= 8);
  assert.equal(await me(env, a.cookie), null);
  assert.equal((await call(env, "/api/login", { body: { x: "a", password: temp } })).status, 200);
});

test("logout ends the session", async () => {
  const env = setup();
  const a = await join(env, "a");
  await call(env, "/api/logout", { cookie: a.cookie, body: {} });
  assert.equal(await me(env, a.cookie), null);
});

test("writes need same-origin JSON", async () => {
  const env = setup();
  assert.equal((await call(env, "/api/join", { body: fan("a"), headers: { Origin: "https://evil.example" } })).status, 403);
  assert.equal((await call(env, "/api/join", { body: fan("a"), headers: { "Content-Type": "text/plain" } })).status, 400);
});

test("login and join are rate limited", async () => {
  const env = setup();
  await join(env, "a");
  let last;
  for (let i = 0; i < 11; i++) last = await call(env, "/api/login", { body: { x: "a", password: "wrongpass" } });
  assert.equal(last.status, 429);
  for (let i = 0; i < 31; i++) last = await join(env, "n" + i);
  assert.equal(last.status, 429);
});

const members = async (env, cookie) => (await call(env, "/api/admin/members", { cookie })).data.members;
const act = (env, cookie, id, action) => call(env, `/api/admin/members/${id}/${action}`, { cookie, body: {} });

test("an admin can promote a member, who loses the number and can manage", async () => {
  const env = setup();
  const admin = await makeAdmin(env);
  const fanCookie = (await join(env, "a")).cookie;
  const id = (await members(env, admin)).find((m) => m.x === "a").id;
  assert.equal((await act(env, admin, id, "promote")).status, 200);
  assert.equal((await me(env, fanCookie)).admin, true);
  assert.equal((await me(env, fanCookie)).no, null);
  assert.equal((await call(env, "/api/admin/members", { cookie: fanCookie })).status, 200);
  assert.equal((await act(env, admin, id, "promote")).status, 400);
  assert.equal((await me(env, (await join(env, "b")).cookie)).no, 2, "the old number stays vacant");
});

test("removing an admin makes a member with a new number", async () => {
  const env = setup();
  const admin = await makeAdmin(env);
  const other = (await join(env, "a")).cookie;
  await join(env, "b");
  const id = (await members(env, admin)).find((m) => m.x === "a").id;
  await act(env, admin, id, "promote");
  assert.equal((await act(env, admin, id, "demote")).status, 200);
  assert.equal((await me(env, other)).admin, false);
  assert.equal((await me(env, other)).no, 3);
  assert.equal((await call(env, "/api/admin/members", { cookie: other })).status, 403);
  assert.equal((await act(env, admin, id, "demote")).status, 400, "not an admin");
  assert.equal((await me(env, (await join(env, "c")).cookie)).no, 4);
});

test("admins cannot remove themselves", async () => {
  const env = setup();
  const admin = await makeAdmin(env);
  const list = await members(env, admin);
  assert.equal(list[0].self, true);
  assert.equal((await act(env, admin, list[0].id, "demote")).status, 400);
  assert.equal((await me(env, admin)).admin, true);
});

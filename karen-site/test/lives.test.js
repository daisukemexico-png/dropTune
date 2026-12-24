import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { makeDB } from "./d1.mjs";

const O = "https://gundan.example";
async function call(env, path, { body, cookie } = {}) {
  const headers = { "CF-Connecting-IP": "1.1.1.1", ...(cookie ? { Cookie: cookie } : {}), ...(body ? { Origin: O, "Content-Type": "application/json" } : {}) };
  const res = await worker.fetch(new Request(O + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) }), env);
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, cookie: (res.headers.get("Set-Cookie") || "").split(";")[0] };
}
const join = async (env, x) => (await call(env, "/api/join", { body: { name: x, x, vip: 0, front: 0, general: 0, password: "password123" } })).cookie;
async function setup() {
  const env = { DB: makeDB() };
  const admin = await join(env, "staff");
  env.DB.raw.exec("UPDATE members SET is_admin = 1, member_no = NULL; UPDATE counter SET n = 0");
  return { env, admin, fan: await join(env, "fan") };
}
// 日本時間の "YYYY-MM-DDTHH:MM"
const jst = (offsetHours) => new Date(Date.now() + (9 + offsetHours) * 3600e3).toISOString().slice(0, 16);
const form = (over = {}) => ({ tour: "春ツアー", title: "東京公演", date: jst(0).slice(0, 10), venue: "渋谷", opens: jst(-1), closes: jst(1), ...over });
async function addLive(env, admin, over) {
  assert.equal((await call(env, "/api/admin/lives", { cookie: admin, body: form(over) })).status, 200);
  const { lives } = (await call(env, "/api/admin/lives", { cookie: admin })).data;
  return lives.find((l) => l.title === (over?.title ?? "東京公演"));
}
const stamp = (env, cookie, c) => call(env, "/api/checkin", { cookie, body: { c } });

test("admin registers and edits a live in JST", async () => {
  const { env, admin } = await setup();
  const live = await addLive(env, admin, { opens: "2027-03-01T17:00", closes: "2027-03-01T23:00" });
  assert.equal(live.opens, "2027-03-01T17:00");
  assert.equal(env.DB.raw.prepare("SELECT opens_at FROM lives").get().opens_at, Date.parse("2027-03-01T08:00:00Z"));
  assert.ok(live.code.length >= 20);
  assert.equal((await call(env, `/api/admin/lives/${live.id}`, { cookie: admin, body: form({ venue: "大阪" }) })).status, 200);
  const after = (await call(env, "/api/admin/lives", { cookie: admin })).data.lives[0];
  assert.equal(after.venue, "大阪");
  assert.equal(after.code, live.code, "editing keeps the tag working");
});

test("rejects empty fields, bad dates and closing before opening", async () => {
  const { env, admin } = await setup();
  for (const bad of [{ tour: "" }, { title: " " }, { venue: "" }, { date: "3/1" }, { opens: "" }, { closes: "2027-13-01T10:00" }, { opens: jst(2), closes: jst(1) }])
    assert.equal((await call(env, "/api/admin/lives", { cookie: admin, body: form(bad) })).status, 400, JSON.stringify(bad));
});

test("fans cannot manage lives or see codes", async () => {
  const { env, admin, fan } = await setup();
  const live = await addLive(env, admin);
  for (const [path, body] of [["/api/admin/lives"], ["/api/admin/lives", form()], [`/api/admin/lives/${live.id}`, form()], [`/api/admin/lives/${live.id}/delete`, {}],
    [`/api/admin/lives/${live.id}/code`, {}], [`/api/admin/lives/${live.id}/visitors`], [`/api/admin/lives/${live.id}/visitors.csv`]])
    assert.equal((await call(env, path, { cookie: fan, body })).status, 403, path);
  await stamp(env, fan, live.code);
  for (const path of ["/api/stamps", `/api/checkin?c=${live.code}`]) {
    const r = await call(env, path, { cookie: fan });
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(live.code), path);
  }
});

test("tapping twice gives one stamp; logged-out visitors must log in", async () => {
  const { env, admin, fan } = await setup();
  const { code, id } = await addLive(env, admin);
  const guest = (await call(env, `/api/checkin?c=${code}`)).data;
  assert.deepEqual([guest.state, guest.member, guest.stamped, guest.live.title], ["open", null, false, "東京公演"]);
  assert.equal((await stamp(env, undefined, code)).status, 401);
  assert.equal((await stamp(env, fan, code)).data.already, false);
  assert.equal((await stamp(env, fan, code)).data.already, true);
  assert.equal((await call(env, `/api/checkin?c=${code}`, { cookie: fan })).data.stamped, true);
  assert.equal((await call(env, `/api/admin/lives/${id}/visitors`, { cookie: admin })).data.visitors.length, 1);
});

test("stamps only inside the reception window; wrong codes are 404", async () => {
  const { env, admin, fan } = await setup();
  const before = await addLive(env, admin, { title: "前", opens: jst(1), closes: jst(2) });
  const after = await addLive(env, admin, { title: "後", opens: jst(-3), closes: jst(-2) });
  for (const [live, state] of [[before, "before"], [after, "after"]]) {
    assert.equal((await call(env, `/api/checkin?c=${live.code}`, { cookie: fan })).data.state, state);
    assert.equal((await stamp(env, fan, live.code)).status, 400);
  }
  for (const c of ["nope", ""]) assert.equal((await call(env, `/api/checkin?c=${c}`)).status, 404);
  assert.equal((await stamp(env, fan, "nope")).status, 404);
});

test("a regenerated code kills the old tag", async () => {
  const { env, admin, fan } = await setup();
  const live = await addLive(env, admin);
  await call(env, `/api/admin/lives/${live.id}/code`, { cookie: admin, body: {} });
  assert.equal((await stamp(env, fan, live.code)).status, 404);
});

test("admin check-ins are not counted or exported", async () => {
  const { env, admin, fan } = await setup();
  const live = await addLive(env, admin);
  assert.equal((await stamp(env, admin, live.code)).status, 200);
  await stamp(env, fan, live.code);
  assert.equal((await call(env, "/api/admin/lives", { cookie: admin })).data.lives[0].visitors, 1);
  const csv = (await call(env, `/api/admin/lives/${live.id}/visitors.csv`, { cookie: admin })).text;
  assert.ok(csv.includes('"fan"') && !csv.includes('"staff"') && !csv.includes(live.code));
});

test("stamp book groups lives by tour", async () => {
  const { env, admin, fan } = await setup();
  const a = await addLive(env, admin, { title: "A", date: "2027-03-02" });
  await addLive(env, admin, { title: "B", date: "2027-03-01" });
  await addLive(env, admin, { tour: "夏ツアー", title: "C", date: "2027-08-01" });
  await stamp(env, fan, a.code);
  const { tours } = (await call(env, "/api/stamps", { cookie: fan })).data;
  assert.deepEqual(tours.map((t) => [t.tour, t.lives.map((l) => [l.title, l.stamped])]), [["春ツアー", [["B", false], ["A", true]]], ["夏ツアー", [["C", false]]]]);
  assert.equal((await call(env, "/api/stamps")).status, 401);
});

test("deleting a live or a member removes the stamps", async () => {
  const { env, admin, fan } = await setup();
  const a = await addLive(env, admin, { title: "A" });
  const b = await addLive(env, admin, { title: "B" });
  await stamp(env, fan, a.code);
  await stamp(env, fan, b.code);
  const count = () => env.DB.raw.prepare("SELECT COUNT(*) AS n FROM stamps").get().n;
  await call(env, `/api/admin/lives/${a.id}/delete`, { cookie: admin, body: {} });
  assert.equal(count(), 1);
  const id = (await call(env, "/api/admin/members", { cookie: admin })).data.members.find((m) => m.x === "fan").id;
  await call(env, `/api/admin/members/${id}/delete`, { cookie: admin, body: {} });
  assert.equal(count(), 0);
});

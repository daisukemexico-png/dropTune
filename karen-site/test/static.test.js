import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import worker from "../src/worker.js";

const root = fileURLToPath(new URL("../public", import.meta.url));
const get = (path, init) => worker.fetch(new Request("https://gundan.example" + path, init), {});

test("every file in public/ is served byte for byte", async () => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const e of entries.filter((e) => e.isFile())) {
    const file = join(e.parentPath, e.name);
    const url = "/" + relative(root, file).replace(/index\.html$/, "");
    const res = await get(url);
    assert.equal(res.status, 200, url);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), await readFile(file), url);
  }
});

test("content types, caching and HEAD", async () => {
  const types = {
    "/": "text/html; charset=utf-8", "/assets/style.css": "text/css; charset=utf-8",
    "/assets/app.js": "text/javascript; charset=utf-8", "/img/hero.jpg": "image/jpeg", "/favicon.ico": "image/x-icon",
  };
  for (const [url, type] of Object.entries(types)) assert.equal((await get(url)).headers.get("Content-Type"), type, url);
  const res = await get("/");
  const etag = res.headers.get("ETag");
  assert.ok(etag);
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=0, must-revalidate");
  assert.equal((await get("/", { headers: { "If-None-Match": etag } })).status, 304);
  assert.equal((await (await get("/", { method: "HEAD" })).arrayBuffer()).byteLength, 0);
});

test("folders redirect to a trailing slash, unknown paths are 404", async () => {
  const res = await get("/mypage?a=1");
  assert.equal(res.status, 307);
  assert.equal(res.headers.get("Location"), "/mypage/?a=1");
  for (const url of ["/nope", "/constructor", "/__proto__", "/%2e%2e/schema.sql"]) assert.equal((await get(url)).status, 404, url);
  assert.equal((await get("/", { method: "POST" })).status, 405);
});

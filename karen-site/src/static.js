// 同梱した public/ のファイルを配る
import FILES from "./static-files.js";

const decoded = new Map();
function bytes(path, base64) {
  if (!decoded.has(path)) {
    const bin = atob(base64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    decoded.set(path, out);
  }
  return decoded.get(path);
}

export function serveStatic(req, path) {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("method not allowed", { status: 405 });
  const key = path.endsWith("/") ? path + "index.html" : path;
  const file = FILES.get(key);
  if (!file) {
    if (FILES.has(path + "/index.html")) {
      const url = new URL(req.url);
      return new Response(null, { status: 307, headers: { Location: url.pathname + "/" + url.search } });
    }
    return new Response("not found", { status: 404 });
  }
  const [type, etag, base64] = file;
  const headers = { "Content-Type": type, ETag: etag, "Cache-Control": "public, max-age=0, must-revalidate" };
  if (req.headers.get("If-None-Match")?.replace(/^W\//, "") === etag) return new Response(null, { status: 304, headers });
  return new Response(req.method === "HEAD" ? null : bytes(key, base64), { headers });
}

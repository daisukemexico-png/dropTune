// public/ を src/static-files.js にまとめて Worker に同梱する（npm test・serve と wrangler deploy の前に自動で実行される）
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg", ".ico": "image/x-icon",
};
const root = fileURLToPath(new URL("./public", import.meta.url));
const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && !e.name.startsWith("."))
  .map((e) => join(e.parentPath, e.name))
  .sort()
  .map((file) => {
    const type = TYPES[extname(file)];
    if (!type) throw new Error(`build-static: 対応していない種類のファイルです: ${file}`);
    const data = readFileSync(file);
    const etag = `"${createHash("sha256").update(data).digest("hex").slice(0, 32)}"`;
    return ["/" + relative(root, file).replaceAll("\\", "/"), [type, etag, data.toString("base64")]];
  });

writeFileSync(new URL("./src/static-files.js", import.meta.url),
  `// build-static.mjs が作るファイル。直接編集しない\nexport default new Map(${JSON.stringify(files)});\n`);

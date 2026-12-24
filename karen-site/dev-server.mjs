// 手元の確認用：Worker と public/ を動かす（データはメモリ上で、止めると消える）
// node dev-server.mjs [port]。環境変数 ADMIN に X の ID を入れると、その登録を管理者にする
import http from "node:http";
import worker from "./src/worker.js";
import { makeDB } from "./test/d1.mjs";

const port = Number(process.argv[2] || 8787);
const DB = makeDB();
const env = { DB };

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const r = await worker.fetch(new Request(`http://localhost:${port}${req.url}`, {
    method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
  }), env);
  if (process.env.ADMIN) DB.raw.prepare("UPDATE members SET is_admin = 1 WHERE x_id = ?").run(process.env.ADMIN);
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`http://localhost:${port}`));

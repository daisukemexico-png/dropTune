// 管理画面。public/ に置かず Worker から管理者にだけ返す
export const ADMIN_HTML = String.raw`<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>管理画面｜藤咲軍団</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Mochiy+Pop+One&family=Zen+Maru+Gothic:wght@500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/style.css">
</head>
<body>
<div class="wrap wide">
<header class="top">
  <a class="logo" href="/">♡ 藤咲かれん</a>
  <nav><a href="/mypage/">マイページ</a></nav>
</header>
<main>
  <section class="card">
    <h2>団員の集計<small>管理者は数えません</small></h2>
    <div class="stats">
      <div>団員<b id="sMembers">-</b>人</div>
      <div>VIP<b id="sVip">-</b>枚</div>
      <div>前方<b id="sFront">-</b>枚</div>
      <div>一般<b id="sGeneral">-</b>枚</div>
      <div>合計<b id="sTotal">-</b>枚</div>
    </div>
  </section>
  <section class="card">
    <h2>ライブ<small>スタンプラリー。同じツアー名のライブが1冊のスタンプ帳になります</small></h2>
    <form id="liveForm">
      <label>ツアー名<input name="tour" maxlength="40" required></label>
      <label>公演名<input name="title" maxlength="40" required></label>
      <label>日付<input name="date" type="date" required></label>
      <label>会場<input name="venue" maxlength="40" required></label>
      <label>受付開始<input name="opens" type="datetime-local" required></label>
      <label>受付終了<input name="closes" type="datetime-local" required></label>
      <p class="msg" role="alert"></p>
      <button class="btn" type="submit" id="liveSubmit">ライブを追加する</button>
      <button class="btn btn--sub" type="button" id="liveCancel" hidden>編集をやめる</button>
    </form>
    <p class="msg" id="liveMsg" role="status"></p>
    <div id="lives"></div>
  </section>
  <section class="card">
    <h2>団員一覧</h2>
    <label>名前・XのIDで検索<input id="q" type="search" autocomplete="off"></label>
    <a class="btn btn--sub" href="/api/admin/members.csv" download="karen-gundan.csv">CSVで書き出す</a>
    <p class="msg" id="msg" role="status"></p>
    <div class="scroll"><table>
      <thead><tr><th>番号</th><th>名前</th><th>X</th><th>VIP</th><th>前方</th><th>一般</th><th>合計</th><th>入団日</th><th>操作</th></tr></thead>
      <tbody id="rows"></tbody>
    </table></div>
  </section>
</main>
</div>
<script src="/assets/qrcode.js"></script>
<script type="module" src="/assets/admin-lives.js"></script>
<script type="module">
import { $, api } from "/assets/app.js";

let members = [];
const KEYS = ["vip", "front", "general"];
const say = (text) => { $("#msg").textContent = text; };

const LABELS = ["番号", "名前", "X", "VIP", "前方", "一般", "合計", "入団日", "操作"];

function cell(tr, content) {
  const td = tr.insertCell();
  td.dataset.label = LABELS[td.cellIndex];
  td.append(content);
  return td;
}
function button(label, fn) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", async () => {
    b.disabled = true;
    try { await fn(); } catch (e) { say(e.message); }
    b.disabled = false;
  });
  return b;
}

function render() {
  const q = $("#q").value.trim().toLowerCase().replace(/^@/, "");
  const rows = $("#rows");
  rows.textContent = "";
  for (const m of members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.x.includes(q))) {
    const tr = rows.insertRow();
    cell(tr, m.admin ? "管理者" : String(m.no).padStart(4, "0"));
    cell(tr, m.name);
    const a = document.createElement("a");
    a.href = "https://x.com/" + m.x;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "@" + m.x;
    cell(tr, a);
    const inputs = KEYS.map((key) => {
      const i = document.createElement("input");
      i.type = "number"; i.min = 0; i.max = 99; i.value = m[key];
      i.setAttribute("aria-label", m.name + " " + key);
      cell(tr, i);
      return i;
    });
    cell(tr, String(m.total));
    cell(tr, m.joined);
    const ops = cell(tr, button("枚数を保存", async () => {
      await api("/admin/members/" + m.id, Object.fromEntries(KEYS.map((k, n) => [k, inputs[n].value])));
      await load();
      say(m.name + " さんの枚数を保存しました");
    }));
    ops.append(button("仮パスワード", async () => {
      if (!confirm(m.name + " さんのパスワードを作り直しますか？")) return;
      const r = await api("/admin/members/" + m.id + "/reset", {});
      prompt("仮パスワードです。本人に伝えてください", r.temp_password);
    }));
    const act = (label, action, question, done) => ops.append(button(label, async () => {
      if (!confirm(question)) return;
      await api("/admin/members/" + m.id + "/" + action, {});
      await load();
      say(done);
    }));
    const who = m.name + "（@" + m.x + "）";
    if (!m.admin) act("管理者にする", "promote",
      who + "を管理者にしますか？\n団員の閲覧・削除、パスワードの作り直し、管理者の追加と解除ができるようになります。団員番号はなくなります",
      m.name + " さんを管理者にしました");
    else if (!m.self) act("管理者から外す", "demote",
      who + "を管理者から外しますか？\nファンに戻り、新しい団員番号がつきます",
      m.name + " さんを管理者から外しました");
    if (!m.admin) ops.append(button("削除", async () => {
      if (!confirm(m.name + "（@" + m.x + "）を削除しますか？元に戻せません")) return;
      await api("/admin/members/" + m.id + "/delete", {});
      await load();
      say("削除しました");
    }));
  }
}

async function load() {
  members = (await api("/admin/members")).members;
  const fans = members.filter((m) => !m.admin);
  const sum = (key) => fans.reduce((n, m) => n + m[key], 0);
  $("#sMembers").textContent = fans.length;
  $("#sVip").textContent = sum("vip");
  $("#sFront").textContent = sum("front");
  $("#sGeneral").textContent = sum("general");
  $("#sTotal").textContent = sum("total");
  render();
}
$("#q").addEventListener("input", render);
load().catch((e) => say(e.message));
</script>
</body>
</html>
`;

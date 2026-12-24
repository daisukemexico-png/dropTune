// 管理画面の「ライブ」欄
import { $, api, onSubmit } from "/assets/app.js";

const form = $("#liveForm");
const FIELDS = ["tour", "title", "date", "venue", "opens", "closes"];
let editing = null;

const el = (tag, text, className) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (className) e.className = className;
  return e;
};
const say = (text) => { $("#liveMsg").textContent = text; };
function button(label, fn, className) {
  const b = el("button", label, className);
  b.type = "button";
  b.addEventListener("click", async () => { try { await fn(); } catch (e) { say(e.message); } });
  return b;
}

function reset() {
  editing = null;
  form.reset();
  $("#liveSubmit").textContent = "ライブを追加する";
  $("#liveCancel").hidden = true;
}
function edit(live) {
  editing = live.id;
  for (const key of FIELDS) form.elements[key].value = live[key];
  $("#liveSubmit").textContent = "変更を保存する";
  $("#liveCancel").hidden = false;
  form.scrollIntoView({ behavior: "smooth" });
}

function showUrl(box, live) {
  const url = location.origin + "/checkin/?c=" + live.code;
  const q = qrcode(0, "M");
  q.addData(url);
  q.make();
  const img = el("img");
  img.src = q.createDataURL(6);
  img.alt = live.title + " の入場用QRコード";
  box.replaceChildren(
    el("p", "このURLを会場のNFCタグに書き込みます（QRは印刷して貼れます）"),
    el("p", url),
    button("URLをコピー", async () => { await navigator.clipboard.writeText(url); say("URLをコピーしました"); }, "copy"),
    img,
    button("URLを作り直す", async () => {
      if (!confirm("URLを作り直しますか？書き込み済みのタグや印刷したQRは使えなくなります")) return;
      await api(`/admin/lives/${live.id}/code`, {});
      await load();
      say("URLを作り直しました。タグを書き直してください");
    }, "copy"),
  );
}

async function showVisitors(box, live) {
  const { visitors } = await api(`/admin/lives/${live.id}/visitors`);
  const csv = el("a", "CSVで書き出す", "btn btn--sub");
  csv.href = `/api/admin/lives/${live.id}/visitors.csv`;
  csv.download = `karen-live-${live.date}.csv`;
  box.replaceChildren(
    ...(visitors.length ? visitors.map((v) => el("p", `${String(v.no).padStart(4, "0")}　${v.name}（@${v.x}）　${v.at}`)) : [el("p", "まだいません")]),
    csv,
  );
}

async function load() {
  const { lives } = await api("/admin/lives");
  const list = $("#lives");
  list.replaceChildren(...lives.map((live) => {
    const card = el("div", undefined, "live");
    const more = el("div", undefined, "more");
    const ops = el("div", undefined, "ops");
    ops.append(
      button("URL・QR", () => showUrl(more, live)),
      button("来場者", () => showVisitors(more, live)),
      button("編集", () => edit(live)),
      button("削除", async () => {
        const note = live.visitors ? `\n来場者 ${live.visitors} 人のスタンプも消えます` : "";
        if (!confirm(`「${live.title}」を削除しますか？元に戻せません${note}`)) return;
        await api(`/admin/lives/${live.id}/delete`, {});
        if (editing === live.id) reset();
        await load();
        say("削除しました");
      }),
    );
    card.append(
      el("h3", `${live.tour}｜${live.title}`),
      el("p", `${live.date.replaceAll("-", ".")}　${live.venue}`),
      el("p", `受付 ${live.opens.replace("T", " ")} 〜 ${live.closes.replace("T", " ")}　来場 ${live.visitors} 人`),
      ops,
      more,
    );
    return card;
  }));
  if (!lives.length) list.append(el("p", "まだライブはありません"));
}

// 日付を入れたら、受付時間の初期値（当日 9:00〜23:59）を入れる
form.elements.date.addEventListener("change", () => {
  const d = form.elements.date.value;
  if (d && !form.elements.opens.value) form.elements.opens.value = d + "T09:00";
  if (d && !form.elements.closes.value) form.elements.closes.value = d + "T23:59";
});
$("#liveCancel").addEventListener("click", reset);
onSubmit(form, async (data) => {
  const done = editing ? "変更を保存しました" : "ライブを追加しました";
  await api(editing ? `/admin/lives/${editing}` : "/admin/lives", data);
  reset();
  await load();
  say(done);
});
load().catch((e) => say(e.message));

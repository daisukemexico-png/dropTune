// マイページ／入場記録／管理画面の共通処理
// API は同じサイトの /api/*（Vercel が Cloudflare Workers に転送する）

export async function api(path, body, method) {
  const opt = method === "DELETE"
    ? { method: "DELETE", credentials: "same-origin" }
    : body === undefined
    ? { credentials: "same-origin" }
    : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  let res;
  try {
    res = await fetch("/api" + path, opt);
  } catch {
    throw new Error("通信できませんでした。電波の良いところでもう一度お試しください");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "エラーが起きました（" + res.status + "）");
  return data;
}

export const $ = (s, el = document) => el.querySelector(s);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const JST = { timeZone: "Asia/Tokyo" };
export const md = (dateStr) => esc(String(dateStr).slice(5).replace("-", "."));
export const fmtDateTime = (ms) => {
  const d = new Date(ms);
  const p = Object.fromEntries(new Intl.DateTimeFormat("ja-JP", { ...JST, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}.${p.month}.${p.day} ${p.hour}:${p.minute}`;
};

// ログイン／新規登録フォーム。成功したら onDone() を呼ぶ
export function mountAuth(root, onDone) {
  root.innerHTML = `
    <div class="tabs" role="tablist">
      <button type="button" role="tab" aria-selected="true" data-mode="signup">新規登録</button>
      <button type="button" role="tab" aria-selected="false" data-mode="login">ログイン</button>
    </div>
    <form novalidate>
      <p class="msg" hidden></p>
      <label class="field"><span data-only="signup">ニックネーム</span><span data-only="login">ニックネーム（またはメールアドレス）</span>
        <input name="name" maxlength="200" autocomplete="username" placeholder="例：どろちゅん大好き" required>
        <small data-only="signup">ログインに使います。マイページや入場チケットにも表示されます（20文字まで・ほかの人と同じものは使えません）</small>
        <small data-only="login">前にメールアドレスで登録した方は、メールアドレスでもログインできます</small></label>
      <label class="field"><span>パスワード</span>
        <input name="password" type="password" minlength="8" autocomplete="new-password" required>
        <small data-only="signup">8文字以上。ニックネームとパスワードは忘れないようにメモしておいてください。忘れたときは会場のスタッフか、ツアーサイトのお問い合わせから運営にご連絡ください</small></label>
      <button class="btn btn--fill btn--wide" type="submit">登録してはじめる</button>
      <p class="fine" data-only="signup">登録すると<a href="/privacy-policy/" target="_blank" rel="noopener">プライバシーポリシー</a>に同意したものとみなします</p>
    </form>`;
  let mode = "signup";
  const form = root.querySelector("form"), msg = root.querySelector(".msg"), submit = form.querySelector("[type=submit]");
  const setMode = (m) => {
    mode = m;
    root.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.mode === m)));
    root.querySelectorAll("[data-only]").forEach((el) => (el.hidden = el.dataset.only !== m));
    form.password.autocomplete = m === "signup" ? "new-password" : "current-password";
    submit.textContent = m === "signup" ? "登録してはじめる" : "ログイン";
    msg.hidden = true;
  };
  root.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    msg.hidden = true;
    submit.disabled = true;
    const body = mode === "signup"
      ? { name: form.name.value, password: form.password.value }
      : { id: form.name.value, password: form.password.value };
    try {
      await api(mode === "signup" ? "/signup" : "/login", body);
      onDone();
    } catch (err) {
      msg.textContent = err.message;
      msg.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  setMode("signup");
}

export async function logout() {
  await api("/logout", {}).catch(() => {});
  location.href = "/mypage/";
}

// ツアーのスタンプ帳（4か所）を描く
export function renderStops(el, shows, newId) {
  el.innerHTML = shows.map((s) => {
    const on = !!s.visited_at;
    const open = !on && s.is_open;
    return `<li class="stop${on ? " is-on" : ""}${open ? " is-open" : ""}">
      <div class="stop__slot">${on
        ? `<span class="stamp${s.id === newId ? " is-new" : ""}"><span><b>${md(s.date)}</b><small>ENTRY</small></span></span>`
        : esc(s.city)}</div>
      <p class="stop__city">${esc(s.city)}</p>
      <p class="stop__meta">${md(s.date)}<br>${esc(s.venue)}</p>
      ${open ? `<span class="stop__open">本日受付中</span>` : ""}
    </li>`;
  }).join("");
}

// ---- 推しメン（色はメンバーカラー。ink は白い背景でも読める濃さにした色） ----
export const OSHI = [
  { id: "karen",  name: "藤咲かれん", color: "#B9A6E8", ink: "#7B63C4", img: "/img/member-karen.jpg",
    grad: "radial-gradient(circle at 35% 30%,#E6DDFA,#A58FE0 55%,#6F57BA)",
    theme: { steel: "#7B63C4", sapphire: "#9B7FE0", deep: "#3F3170", mute: "#7F72A6", ice: "#F7F4FD", mist: "#ECE6FA", aqua: "#D3C7F2",
             glow1: "rgba(185,166,232,.5)", glow2: "rgba(211,199,242,.45)" } },
  { id: "ao",     name: "霜凪あお",   color: "#FFFFFF", ink: "#7D8FA6", img: "/img/member-ao.jpg",
    grad: "radial-gradient(circle at 35% 30%,#FFFFFF,#D5DEE8 55%,#8E9FB4)",
    theme: { steel: "#6F8299", sapphire: "#8EA1B8", deep: "#34455C", mute: "#7A889A", ice: "#FAFBFD", mist: "#EEF2F6", aqua: "#D9E1EA",
             glow1: "rgba(255,255,255,.9)", glow2: "rgba(213,222,232,.55)" } },
  { id: "sena",   name: "星山せな",   color: "#5B86E0", ink: "#3F6BC8", img: "/img/member-sena.jpg",
    grad: "radial-gradient(circle at 35% 30%,#B4CBF5,#5B86E0 55%,#2F55A8)",
    theme: { steel: "#3F6BC8", sapphire: "#5B86E0", deep: "#22386B", mute: "#6479A6", ice: "#F2F6FD", mist: "#E2EBFA", aqua: "#BFD0F3",
             glow1: "rgba(91,134,224,.32)", glow2: "rgba(191,208,243,.5)" } },
  { id: "ruu",    name: "丸知るう",   color: "#F3CF7A", ink: "#B88A22", img: "/img/member-ruu.jpg",
    grad: "radial-gradient(circle at 35% 30%,#FFF1C8,#F0C35C 55%,#B88A22)",
    theme: { steel: "#B88A22", sapphire: "#E0AE3C", deep: "#5E4510", mute: "#937B48", ice: "#FDF9EE", mist: "#FAF0D6", aqua: "#F3DDA3",
             glow1: "rgba(243,207,122,.5)", glow2: "rgba(250,232,180,.55)" } },
  { id: "kurumi", name: "空音くるみ", color: "#F6AFC8", ink: "#D0668F", img: "/img/member-kurumi.jpg",
    grad: "radial-gradient(circle at 35% 30%,#FFE1EC,#F29BBB 55%,#C9577F)",
    theme: { steel: "#D0668F", sapphire: "#EA8AAE", deep: "#6E2943", mute: "#A06F82", ice: "#FEF5F8", mist: "#FCE6EE", aqua: "#F6C3D6",
             glow1: "rgba(246,175,200,.5)", glow2: "rgba(252,214,228,.55)" } },
  { id: "all",    name: "箱推し", color: "", ink: "#5C80AE", img: "/img/kv-members.jpg",
    grad: "conic-gradient(from 200deg,#B9A6E8,#D5DEE8,#5B86E0,#F3CF7A,#F6AFC8,#B9A6E8)",
    theme: { glow1: "rgba(185,166,232,.4)", glow2: "rgba(246,175,200,.4)", glow3: "rgba(243,207,122,.35)", glow4: "rgba(91,134,224,.28)" } },
];
export const oshiOf = (id) => OSHI.find((o) => o.id === id) || null;

// 推しメンの色をページ全体に反映する（未設定なら元のサファイア色のまま）
export function applyOshi(id) {
  const o = oshiOf(id), r = document.documentElement;
  r.classList.toggle("has-oshi", !!o);
  r.classList.toggle("oshi-white", id === "ao");
  r.classList.toggle("oshi-all", id === "all");
  // 推しのメンバーカラーでページ全体（背景・枠・飾り・ボタン・見出し・文字）を塗り替える
  const keys = ["steel", "sapphire", "deep", "mute", "ice", "mist", "aqua", "glow1", "glow2", "glow3", "glow4"];
  keys.forEach((k) => r.style.removeProperty("--" + k));
  if (!o) { ["--oshi", "--oshi-grad"].forEach((k) => r.style.removeProperty(k)); return; }
  r.style.setProperty("--oshi", o.ink);
  r.style.setProperty("--oshi-grad", o.grad);
  Object.entries(o.theme || {}).forEach(([k, v]) => r.style.setProperty("--" + k, v));
}

// ---- 入場チケット（スタンプを押したとき／スタンプをタップしたときのポップアップ） ----
const TICKET_ART = { "tokyo-1231": "/img/flyer-tokyo.jpg", "nagoya-0110": "/img/flyer-nagoya.jpg" }; // 公演ごとのフライヤーが届いたら追加
const DOW = ["日", "月", "火", "水", "木", "金", "土"];

export function openTicket(show, name, { fresh = false, actions = true, oshi = null } = {}) {
  document.querySelector(".tk-dlg")?.remove();
  const [y, m, d] = String(show.date).split("-").map(Number);
  const dow = DOW[new Date(y, m - 1, d).getDay()];
  const no = show.demo ? "DEMO" : show.entry_no ? String(show.entry_no).padStart(4, "0") : "----";
  const dlg = document.createElement("dialog");
  const o = oshiOf(oshi);
  dlg.className = "tk-dlg";
  dlg.setAttribute("aria-label", `${show.label} 入場チケット`);
  dlg.innerHTML = `
    <div class="tk">
      <div class="tk__art"><span class="tk__label">ENTRY TICKET</span>
        <img src="${TICKET_ART[show.id] || "/img/kv-members.jpg"}" alt=""></div>
      <div class="tk__body">
        <img class="tk__logo" src="/img/logo.png" alt="彗星♩dropTune°" width="1400" height="295">
        <p class="tk__title">Caerublazia</p>
        <p class="tk__ribbon">${esc(show.label)}</p>
        <p class="tk__date">${md(show.date)}<small style="font-size:14px;margin-left:4px">（${dow}）</small></p>
        <p class="tk__venue">${esc(show.venue)}</p>
      </div>
      <div class="tk__perf" aria-hidden="true"></div>
      <div class="tk__stub">
        <dl>
          <dt>NO.</dt><dd class="tk__no">${no}</dd>
          <dt>NAME</dt><dd>${esc(name)}</dd>
          ${o ? `<dt>OSHI</dt><dd class="tk__oshi">${esc(o.name)}</dd>` : ""}
          <dt>ENTRY</dt><dd>${show.visited_at ? fmtDateTime(show.visited_at) : ""}</dd>
        </dl>
        <div class="tk__seal"><span class="stamp${fresh ? " is-new" : ""}"><span><b>${md(show.date)}</b><small>${esc(show.city)}</small></span></span></div>
      </div>
    </div>
    <div class="tk-actions">
      ${actions ? `<a class="btn btn--fill" href="/mypage/">パスポートを見る</a>` : ""}
      <button class="btn" type="button" data-close>閉じる</button>
    </div>`;
  document.body.append(dlg);
  dlg.addEventListener("click", (e) => { if (e.target === dlg || e.target.closest("[data-close]")) dlg.close(); });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
  if (fresh && navigator.vibrate) navigator.vibrate([40, 60, 40]);
  return dlg;
}

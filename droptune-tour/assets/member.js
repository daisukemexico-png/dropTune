// マイページ／入場記録／管理画面の共通処理
// API は同じサイトの /api/*（Vercel が Cloudflare Workers に転送する）

export async function api(path, body) {
  const opt = body === undefined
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
      <label class="field" data-only="signup"><span>ニックネーム</span>
        <input name="name" maxlength="20" autocomplete="nickname" placeholder="例：どろちゅん大好き">
        <small>マイページに表示されます（20文字まで）</small></label>
      <label class="field"><span>メールアドレス</span>
        <input name="email" type="email" inputmode="email" autocomplete="email" required></label>
      <label class="field"><span>パスワード</span>
        <input name="password" type="password" minlength="8" autocomplete="new-password" required>
        <small data-only="signup">8文字以上。忘れたときは会場のスタッフ・運営にお問い合わせください</small></label>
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
    const body = { email: form.email.value, password: form.password.value };
    if (mode === "signup") body.name = form.name.value;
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
    return `<li class="stop${on ? " is-on" : ""}">
      <div class="stop__slot">${on
        ? `<span class="stamp${s.id === newId ? " is-new" : ""}"><span><b>${md(s.date)}</b><small>ENTRY</small></span></span>`
        : esc(s.city)}</div>
      <p class="stop__city">${esc(s.city)}</p>
      <p class="stop__meta">${md(s.date)}<br>${esc(s.venue)}</p>
    </li>`;
  }).join("");
}

// ---- 入場チケット（スタンプを押したとき／スタンプをタップしたときのポップアップ） ----
const TICKET_ART = { "tokyo-1231": "/img/flyer-tokyo.jpg" }; // 公演ごとのフライヤーが届いたら追加
const DOW = ["日", "月", "火", "水", "木", "金", "土"];

export function openTicket(show, name, { fresh = false, actions = true } = {}) {
  document.querySelector(".tk-dlg")?.remove();
  const [y, m, d] = String(show.date).split("-").map(Number);
  const dow = DOW[new Date(y, m - 1, d).getDay()];
  const no = show.demo ? "DEMO" : show.entry_no ? String(show.entry_no).padStart(4, "0") : "----";
  const dlg = document.createElement("dialog");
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

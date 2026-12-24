export const $ = (s, root = document) => root.querySelector(s);

export async function api(path, body) {
  const res = await fetch("/api" + path, body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "通信に失敗しました。時間をおいてお試しください");
  return data;
}

// 送信中はボタンを止め、失敗したら理由を表示する
export function onSubmit(form, fn) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button[type=submit]", form), msg = $(".msg", form);
    btn.disabled = true;
    msg.textContent = "";
    try {
      await fn(Object.fromEntries(new FormData(form)), msg);
    } catch (err) {
      msg.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}

# 藤咲軍団サイト Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 藤咲かれんの個人サイト（入団・入団許可証・管理画面）を `karen-site/` に作る。

**Architecture:** Cloudflare Worker 1つが静的ページ（`public/`）と `/api/*`、`/admin/` を返す。データは専用の D1。
管理画面の HTML は `public/` に置かず Worker の中に持つので、管理者以外には配られない。

**Tech Stack:** HTML/CSS/素の JS、Cloudflare Workers + D1、テストは `node --test`（`node:sqlite` で D1 を模す。依存なし）

**Spec:** `docs/superpowers/specs/2026-12-24-karen-gundan-site-design.md`

## Global Constraints
- 許可証（画面・画像・共有文）にチケット種別と団員の X ID を載せない
- 種別は `VIP`・`前方`・`一般`、枚数は各 0〜99 の整数
- X ID は `^[a-z0-9_]{1,15}$`（`@`・`＠`・`https://x.com/` を除き小文字化）
- パスワード 8〜100 文字、名前 1〜20 文字
- 文言は日本語。CSV のファイル名は `karen-gundan.csv`
- `droptune-tour/`・`droptune-api/` は変更しない。公開（デプロイ）はしない

## Review Focus
- `@Karen_X`・`＠karen_x`・プロフィール URL → 同じ ID として扱う
- 名前が `<img onerror>` や `=HYPERLINK()` → 画面では文字のまま、CSV では数式にならない
- 枚数に `-1`・`1.5`・`""`・`100` → 保存せずエラー
- 管理者以外が `/admin`、`/admin/`、`/ADMIN/`、`/admin/index.html` → 中身が返らない
- 長い名前の許可証画像 → 枠からはみ出さない（縮小）

---

### Task 1: Worker と DB
**Files:** Create `karen-site/{package.json,wrangler.jsonc,schema.sql,src/worker.js,src/admin-page.js,test/worker.test.js,README.md}`

**Interfaces (Produces):**
- `export default { fetch(req, env) }`。`env.DB`（D1）、`env.ASSETS`
- `POST /api/join {name,x,vip,front,general,password}` / `POST /api/login {x,password}` / `POST /api/logout`
- `GET /api/me` → `{member:null}` または `{member:{no,name,x,vip,front,general,total,joined,admin}}`（`joined` は日本時間の `YYYY.MM.DD`、管理者は `no:null`）
- `POST /api/me {name,vip,front,general}`
- `GET /api/admin/members` → `{members:[{id,no,name,x,vip,front,general,total,joined,admin}]}`、`GET /api/admin/members.csv`
- `POST /api/admin/members/:id {vip,front,general}`、`/:id/reset` → `{temp_password}`、`/:id/delete`
- `export const ADMIN_HTML: string`（admin-page.js。中身は Task 3）

- [ ] 失敗するテストを書く：
  - `join issues sequential numbers and normalizes X ID`：2人の `no` が 1,2。`@Karen_X` と `https://x.com/karen_x` は重複エラー
  - `rejects bad counts`：`-1, 1.5, "", 100` はすべて 400 で登録されない
  - `deleted numbers are not reused`
  - `admin page is only served to admins`：上の4パスで未ログイン・一般団員は 302 `/mypage/`、本文に `ADMIN_HTML` なし。管理者は 200
  - `admin API is forbidden to fans`：401 / 403
  - `admin list and CSV`：種別ごとの枚数と合計。`=1+1` という名前は CSV で `'=1+1`
  - `password reset replaces password and ends sessions`
  - `writes need same origin JSON`、`login is rate limited`
- [ ] `cd karen-site && node --test` が失敗することを確認
- [ ] 実装（`droptune-api/worker.js` のハッシュ・セッション・回数制限の形を流用。番号は `counter` テーブル）
- [ ] `node --test` が全部通る
- [ ] コミット

### Task 2: 公開ページと許可証
**Files:** Create `karen-site/public/{index.html,mypage/index.html,assets/{style.css,app.js,card.js},img/*,favicon.ico}`, `test/card.test.js`

**Interfaces:** Consumes Task 1 の API。Produces `cardLines(member) -> {no,name,total,joined,leader}`、`shareText(member) -> string`、`drawCard(canvas, member)`

- [ ] 失敗するテスト：`card omits ticket type and X ID`：`cardLines`/`shareText` の文字列化に `member.x`・`VIP`・`前方`・`一般` を含まない。`no:1`→`"0001"`、`no:null`→`"STAFF"`。`shareText` は `@karen_sub310` と `#藤咲軍団` を含む
- [ ] 失敗を確認 → 実装 → 通過を確認
- [ ] コミット

### Task 3: 管理画面
**Files:** Modify `karen-site/src/admin-page.js`

- [ ] 一覧・種別ごとの合計（管理者を除く）・検索・CSV・枚数修正・仮パスワード・削除
- [ ] コミット

### Task 4: 通しの確認
**Files:** Create `karen-site/test/serve.mjs`（手元で Worker と `public/` を動かす）

- [ ] Playwright で 390px と 1440px：入団 → 許可証 → 画像保存 → 管理画面。画面を目で確認し、崩れを直す
- [ ] README に公開手順と管理者の設定を書き、コミットして push

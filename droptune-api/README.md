# droptune-api

彗星♩dropTune° ツアーサイトのマイページ（ツアーパスポート）と入場記録の API。

- Cloudflare Workers（`suisei-droptune-api`）+ D1（`droptune-mypage`）
- フロント（`droptune-tour/`）からは `/api/*` で呼ぶ。Vercel の rewrite（`droptune-tour/vercel.json`）で Worker に転送される
- `schema.sql`：テーブル定義
- `deploy.sh`：Worker のアップロード（Cloudflare API トークンが必要）

管理者にするには、マイページで登録したあと D1 で `UPDATE users SET is_admin = 1 WHERE email = '...'` を実行する。
入場コードは秘密情報なのでリポジトリには入れない。管理画面（`/admin/`）で確認・作り直しができる。

# 藤咲かれん 個人サイト／藤咲軍団

- `public/`：トップとマイページ（入団・入団許可証）
- `public/` はデプロイ時に `build-static.mjs` が Worker に同梱する（`npm test`・`npm run serve`・`wrangler deploy` で自動）
- `src/worker.js`：API と管理画面の出し分け。`src/admin-page.js`：管理画面
- `schema.sql`：D1 のテーブル

## 手元で確認
```bash
npm test
```
```bash
ADMIN=staff npm run serve
```
`http://localhost:8787` を開く（データは止めると消える）。`ADMIN` に入れた X の ID で入団すると管理者になる。

## 公開（Cloudflare）
このフォルダで順に実行する。
```bash
npx wrangler d1 create karen-gundan
```
表示された `database_id` を `wrangler.jsonc` の `__D1_DATABASE_ID__` に入れる。
```bash
npx wrangler d1 execute karen-gundan --remote --file=schema.sql
```
```bash
npx wrangler deploy
```

## 管理者の設定（ファンに URL を知らせる前に）
公開したサイトで管理者本人が入団したあと、X の ID を入れて実行する。
```bash
npx wrangler d1 execute karen-gundan --remote --command "UPDATE members SET is_admin = 1, member_no = NULL WHERE x_id = 'ここにID'; UPDATE counter SET n = (SELECT COALESCE(MAX(member_no), 0) FROM members);"
```
管理者は番号なし・集計の対象外になり、ファンは 0001 から始まる。管理画面は `/admin/`。
X の ID は小文字・`@` なしで入れる。

## 管理者を増やす・外す
2人目からは管理画面の団員一覧で操作する。先に本人に入団してもらい「管理者にする」を押す。
- 管理者は番号なしになり、元の番号は欠番になる
- 「管理者から外す」とファンに戻り、新しい番号がつく。自分自身は外せない
- どの管理者も同じ操作ができる（ほかの管理者のパスワード作り直しや解除を含む）ので、信頼できる人だけにする

## ライブとスタンプラリー
管理画面の「ライブ」でツアー名・公演名・日付・会場・受付時間を登録する。同じツアー名が1冊のスタンプ帳になる。
1. ライブの「URL・QR」を開き、URLをコピーする
2. スマホのアプリ（NFC Tools など）で「書く」→「URL」に貼り付けて、NFCタグに書き込む（QRを印刷して貼ってもよい）
3. 受付時間内にタグを読み取ると、ボタンを押してスタンプがもらえる（未入団なら入団してから）

管理者の試し押しは来場者数と CSV に入らない。「URLを作り直す」と前のタグは使えなくなる。
表を追加したときは、デプロイの前に `schema.sql` をもう一度流す（既存のデータは変わらない）。

## 知っておくこと
- X の ID とチケット枚数は自己申告。他人の ID で登録されたら、管理画面で削除して本人に登録し直してもらう
- 集める情報は名前・X の ID・チケット枚数・ライブの来場記録。削除の依頼は管理画面の「削除」で対応する

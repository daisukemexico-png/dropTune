# droptune-counter-api

チケットカウンター（`droptune-tour/counter/`）の API。Cloudflare Workers（`droptune-counter`）+ D1（`droptune-counter`、バインド名 `DB`）。
マイページ・入場記録の Worker とデータベースとは別。テーブルは最初のアクセスで自動で作られる。

- 合言葉は、最初にページを開いた人が決める。D1 にはハッシュだけが入る。リポジトリには書かない
- 合言葉を忘れたとき：D1 で `DELETE FROM settings WHERE k='pass'; DELETE FROM tokens;` を実行すると決め直せる（枚数は残る）

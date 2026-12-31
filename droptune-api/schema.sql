CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  pw_salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  oshi TEXT, -- 推しメン（メンバーID か all＝箱推し。未設定は NULL）
  login TEXT  -- ログイン名（下のインデックスで重複不可）
);
-- 既存のデータベースに足すとき：ALTER TABLE users ADD COLUMN oshi TEXT;
-- ログイン名（ニックネームを NFKC・小文字・空白なしにそろえたもの）。メールなしの登録者の email は「nomail:…」の仮の値
-- 既存のデータベースに足すとき：ALTER TABLE users ADD COLUMN login TEXT; （既存行を埋めてから）CREATE UNIQUE INDEX users_login ON users(login);
CREATE UNIQUE INDEX IF NOT EXISTS users_login ON users(login);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS shows (
  id TEXT PRIMARY KEY,
  sort INTEGER NOT NULL,
  label TEXT NOT NULL,
  city TEXT NOT NULL,
  venue TEXT NOT NULL,
  date TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  opens_at INTEGER NOT NULL,
  closes_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS visits (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  show_id TEXT NOT NULL REFERENCES shows(id),
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, show_id)
);
CREATE TABLE IF NOT EXISTS attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
-- 限定特典：運営が入力するチケット購入枚数と、枚数に応じて見られる特典
CREATE TABLE IF NOT EXISTS tickets (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  show_id TEXT NOT NULL REFERENCES shows(id),
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, show_id)
);
CREATE TABLE IF NOT EXISTS perks (
  tier INTEGER PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO perks (tier) VALUES (1), (5), (10), (20), (30);
-- お問い合わせフォーム（管理画面で確認する）
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS contacts_created ON contacts(created_at);
-- 推しメン限定特典（メンバーごとの個人特典。tier 枚以上で達成）
CREATE TABLE IF NOT EXISTS oshi_perks (
  oshi TEXT NOT NULL,
  sort INTEGER NOT NULL,
  tier INTEGER NOT NULL,
  text TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'venue',
  expires_at INTEGER,
  PRIMARY KEY (oshi, sort)
);
-- サイト全体の設定（推しメン限定特典のタイトルと、枚数を数える公演など）
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- oshi_perks.kind: venue＝会場で引換（電子引換券をスタッフが使用済みにする） / mail＝後日郵送。expires_at＝利用期限（ミリ秒）
-- 既存のデータベースに足すとき：ALTER TABLE oshi_perks ADD COLUMN kind TEXT NOT NULL DEFAULT 'venue'; ALTER TABLE oshi_perks ADD COLUMN expires_at INTEGER;
-- 電子引換券（推しメン＋チケット枚数で達成した段階ごとに自動で付与。内容は付与時点の写し）
CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  oshi TEXT NOT NULL,
  tier INTEGER NOT NULL,
  text TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'venue',
  expires_at INTEGER,
  granted_at INTEGER NOT NULL,
  used_at INTEGER,
  shipped_at INTEGER,
  UNIQUE (user_id, oshi, tier)
);
-- 郵送特典のお届け先（マイページで1回登録）
CREATE TABLE IF NOT EXISTS addresses (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  zip TEXT NOT NULL,
  address TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- チケット購入番号（ファンがマイページで登録。1つの購入番号は1人だけ）
CREATE TABLE IF NOT EXISTS order_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  show_id TEXT NOT NULL REFERENCES shows(id),
  order_no TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (show_id, order_no)
);
-- TicketDive の購入者 CSV から取り込んだ購入番号と枚数（個人情報は保存しない）
CREATE TABLE IF NOT EXISTS ticket_orders (
  show_id TEXT NOT NULL REFERENCES shows(id),
  order_no TEXT NOT NULL,
  qty INTEGER NOT NULL,
  imported_at INTEGER NOT NULL,
  PRIMARY KEY (show_id, order_no)
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  pw_salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  oshi TEXT -- 推しメン（メンバーID か all＝箱推し。未設定は NULL）
);
-- 既存のデータベースに足すとき：ALTER TABLE users ADD COLUMN oshi TEXT;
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
  PRIMARY KEY (oshi, sort)
);
-- サイト全体の設定（推しメン限定特典のタイトルと、枚数を数える公演など）
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

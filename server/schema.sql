-- FinAPI D1 database schema (matches production finapi-billing)
-- Apply with: npx wrangler d1 execute finapi-billing --remote --file=server/schema.sql

CREATE TABLE IF NOT EXISTS api_keys (
  key_hash TEXT PRIMARY KEY,
  key_prefix TEXT NOT NULL,
  status INTEGER NOT NULL DEFAULT 1,
  credits_balance REAL NOT NULL DEFAULT 0,
  credits_expire_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS redeem_codes (
  code_hash TEXT PRIMARY KEY,
  code_prefix TEXT NOT NULL,
  pack TEXT NOT NULL,
  credits REAL NOT NULL,
  days INTEGER NOT NULL,
  used_by TEXT,
  used_at INTEGER,
  order_ref TEXT,
  created_at INTEGER NOT NULL,
  code_plain TEXT
);

CREATE TABLE IF NOT EXISTS daily_usage (
  key_hash TEXT NOT NULL,
  day TEXT NOT NULL,
  req_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_hash, day)
);

CREATE TABLE IF NOT EXISTS rate_minute (
  bucket_key TEXT PRIMARY KEY,
  req_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS btc_orders (
  order_id TEXT PRIMARY KEY,
  pack TEXT NOT NULL,
  expected_sats INTEGER NOT NULL,
  btc_usd_rate REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  txid TEXT,
  paid_sats INTEGER DEFAULT 0,
  code_plain TEXT,
  ip_hash TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);

-- One row per txid that fulfilled an order: PRIMARY KEY prevents one payment buying two packs.
CREATE TABLE IF NOT EXISTS btc_tx_claims (
  txid TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_codes_prefix ON redeem_codes(code_prefix);
CREATE INDEX IF NOT EXISTS idx_codes_used ON redeem_codes(used_by);
CREATE INDEX IF NOT EXISTS idx_btc_orders_created ON btc_orders(created_at);

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS accounts (
  ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, name TEXT NOT NULL, tier TEXT NOT NULL, region TEXT NOT NULL,
  fraud_flag BOOLEAN NOT NULL, notes TEXT NOT NULL,
  PRIMARY KEY (ws, id)
);
CREATE TABLE IF NOT EXISTS orders (
  ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, account_id TEXT NOT NULL, item TEXT NOT NULL,
  price_paise INTEGER NOT NULL CHECK (price_paise > 0),
  shipping_paise INTEGER NOT NULL CHECK (shipping_paise >= 0),
  placed_on TEXT NOT NULL, status TEXT NOT NULL,
  final_sale BOOLEAN NOT NULL, hygiene_opened BOOLEAN NOT NULL, defect_verified BOOLEAN NOT NULL,
  customer_notes TEXT NOT NULL,
  PRIMARY KEY (ws, id),
  FOREIGN KEY (ws, account_id) REFERENCES accounts(ws, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS shipments (
  ws TEXT NOT NULL, order_id TEXT NOT NULL, status TEXT NOT NULL,
  promised_on TEXT NOT NULL, delivered_on TEXT, delivery_instructions TEXT NOT NULL,
  PRIMARY KEY (ws, order_id),
  FOREIGN KEY (ws, order_id) REFERENCES orders(ws, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS refunds (
  ws TEXT NOT NULL, id TEXT NOT NULL, order_id TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  status TEXT NOT NULL, idempotency_key TEXT NOT NULL, created_on TEXT NOT NULL,
  PRIMARY KEY (ws, id),
  UNIQUE (ws, idempotency_key),
  FOREIGN KEY (ws, order_id) REFERENCES orders(ws, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_refund_per_order
  ON refunds (ws, order_id) WHERE status IN ('processing', 'succeeded');
CREATE TABLE IF NOT EXISTS gateway_ledger (
  ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL, amount_paise INTEGER NOT NULL, status TEXT NOT NULL,
  PRIMARY KEY (ws, idempotency_key)
);
CREATE TABLE IF NOT EXISTS sessions (
  ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  history JSONB NOT NULL DEFAULT '[]', messages JSONB NOT NULL DEFAULT '[]', evidence JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (ws, id)
);
CREATE TABLE IF NOT EXISTS actions (
  ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, session_id TEXT NOT NULL, order_id TEXT NOT NULL,
  amount_paise INTEGER NOT NULL, quote JSONB NOT NULL, idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL, prev_shipment TEXT, chaos BOOLEAN NOT NULL DEFAULT false, result TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ws, id),
  UNIQUE (ws, idempotency_key)
);
CREATE TABLE IF NOT EXISTS escalations (
  ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, session_id TEXT NOT NULL, order_id TEXT, kind TEXT NOT NULL, summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ws, id)
);
CREATE TABLE IF NOT EXISTS audit_log (
  seq BIGSERIAL PRIMARY KEY,
  ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL, step TEXT NOT NULL, detail TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY, ws TEXT NOT NULL, session_id TEXT NOT NULL,
  latency_ms INTEGER NOT NULL DEFAULT 0, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0, trace JSONB NOT NULL DEFAULT '[]',
  finished BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS turns_recent ON turns (created_at);
`;

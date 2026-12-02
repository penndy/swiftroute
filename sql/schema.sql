-- SwiftRoute Logistics Relational SQL Schema
-- Strict separation between public non-sensitive tracking milestones
-- and admin-only private recipient delivery details.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS staff_users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'dispatcher')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipments (
  tracking_id TEXT PRIMARY KEY,
  display_tracking_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (
    status IN (
      'Order Created',
      'Picked Up',
      'In Transit at Hub',
      'Out for Delivery',
      'Delivered'
    )
  ),
  origin_city TEXT NOT NULL,
  destination_city TEXT NOT NULL,
  current_hub TEXT NOT NULL,
  estimated_delivery_date TEXT NOT NULL,
  service_tier TEXT NOT NULL CHECK (
    service_tier IN (
      'SwiftRoute Priority Ground',
      'SwiftRoute Express Air',
      'SwiftRoute Commercial Freight'
    )
  ),
  created_by_uid TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipment_milestones (
  id TEXT PRIMARY KEY,
  tracking_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN (
      'Order Created',
      'Picked Up',
      'In Transit at Hub',
      'Out for Delivery',
      'Delivered'
    )
  ),
  hub_city TEXT NOT NULL,
  note TEXT NOT NULL,
  timestamp_iso TEXT NOT NULL,
  recorded_by_uid TEXT NOT NULL,
  FOREIGN KEY (tracking_id) REFERENCES shipments(tracking_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS private_recipient_details (
  tracking_id TEXT PRIMARY KEY,
  recipient_name TEXT NOT NULL,
  recipient_phone TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  street_address TEXT NOT NULL,
  internal_dispatch_notes TEXT NOT NULL DEFAULT '',
  updated_by_uid TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tracking_id) REFERENCES shipments(tracking_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS dispatch_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_uid TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  tracking_id TEXT,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  operation TEXT NOT NULL,
  tracking_id TEXT,
  actor_uid TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shipments_status ON shipments(status);
CREATE INDEX IF NOT EXISTS idx_shipments_updated_at ON shipments(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipments_creator_updated ON shipments(created_by_uid, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_milestones_tracking_time ON shipment_milestones(tracking_id, timestamp_iso DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tracking_time ON dispatch_audit_logs(tracking_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_idempotency_created_at ON sync_idempotency_keys(created_at DESC);

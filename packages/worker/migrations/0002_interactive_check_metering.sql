-- Migration number: 0002 	 2026-12-26T06:30:00.000Z
-- Metadata-only interactive check metering. This table never stores checked
-- text, documentId, segmentId, locator labels, finding messages, or client IP.

CREATE TABLE IF NOT EXISTS interactive_check_metering (
  check_id TEXT PRIMARY KEY,
  tenant_scope TEXT NOT NULL,
  tenant_namespace TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  metering_revision TEXT NOT NULL,
  contract_version TEXT NOT NULL,
  capability_revision TEXT NOT NULL,
  detail_level TEXT NOT NULL,
  segment_count INTEGER NOT NULL,
  char_count INTEGER NOT NULL,
  checked_segment_count INTEGER NOT NULL,
  checked_char_count INTEGER NOT NULL,
  response_bytes INTEGER,
  finding_count INTEGER,
  backend_request_count INTEGER,
  backend_char_count INTEGER,
  backend_ms_total REAL,
  cache_hit_count INTEGER,
  cache_miss_count INTEGER,
  cache_disabled_count INTEGER,
  cache_write_failure_count INTEGER,
  cache_invalid_artifact_count INTEGER,
  cache_lookup_failure_count INTEGER,
  error_code TEXT
);

CREATE INDEX IF NOT EXISTS interactive_check_metering_tenant_created
  ON interactive_check_metering (tenant_scope, created_at);

CREATE INDEX IF NOT EXISTS interactive_check_metering_created
  ON interactive_check_metering (created_at);

-- Migration number: 0001 	 2026-12-25T08:05:00.000Z
-- Initial adoptive evaluation schema. The IF NOT EXISTS forms preserve rows in
-- development databases created by the pre-migration runtime bootstrap.

CREATE TABLE IF NOT EXISTS evaluations (
  evaluation_id TEXT PRIMARY KEY,
  tenant_scope TEXT NOT NULL,
  tenant_namespace TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  detail_level TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  request_digest TEXT,
  idempotency_key TEXT,
  input_artifact_key TEXT NOT NULL,
  result_artifact_key TEXT NOT NULL,
  evidence_ref TEXT,
  verdict_json TEXT,
  error_code TEXT,
  error_message TEXT,
  input_bytes INTEGER NOT NULL,
  segment_count INTEGER NOT NULL,
  document_count INTEGER NOT NULL,
  workflow_instance_id TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS evaluations_tenant_idempotency
  ON evaluations (tenant_scope, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS evaluations_tenant_created
  ON evaluations (tenant_scope, created_at);

CREATE INDEX IF NOT EXISTS evaluations_status_tenant
  ON evaluations (status, tenant_scope);

CREATE TABLE IF NOT EXISTS evaluation_input_artifacts (
  artifact_id TEXT PRIMARY KEY,
  tenant_scope TEXT NOT NULL,
  tenant_namespace TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  deleted_at TEXT,
  bundle_digest TEXT NOT NULL,
  corpus_digest TEXT NOT NULL,
  policy_digest TEXT NOT NULL,
  baseline_digest TEXT NOT NULL,
  request_digest TEXT,
  idempotency_key TEXT,
  artifact_key TEXT NOT NULL,
  input_bytes INTEGER NOT NULL,
  segment_count INTEGER NOT NULL,
  document_count INTEGER NOT NULL,
  char_count INTEGER NOT NULL,
  consumed_evaluation_id TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS evaluation_input_artifacts_tenant_idempotency
  ON evaluation_input_artifacts (tenant_scope, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS evaluation_input_artifacts_tenant_created
  ON evaluation_input_artifacts (tenant_scope, created_at);

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  dob TEXT DEFAULT '',
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT NOT NULL DEFAULT 'customer_support',
  description TEXT DEFAULT '',
  app_link TEXT DEFAULT '',
  endpoint_url TEXT NOT NULL,
  payload_field TEXT NOT NULL DEFAULT 'message',
  apkg_name TEXT DEFAULT '',
  apkg_url TEXT DEFAULT '',
  api_key_masked TEXT DEFAULT '',
  auth_header_name TEXT DEFAULT 'Authorization',
  auth_header_value TEXT DEFAULT '',
  last_verification_status TEXT DEFAULT 'unchecked',
  last_verification_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS link_checks (
  id TEXT PRIMARY KEY,
  app_id TEXT,
  app_link TEXT DEFAULT '',
  endpoint_url TEXT DEFAULT '',
  apkg_name TEXT DEFAULT '',
  apkg_url TEXT DEFAULT '',
  overall_status TEXT NOT NULL,
  details_json TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  FOREIGN KEY (app_id) REFERENCES apps(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS test_runs (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  status TEXT NOT NULL,
  domain TEXT NOT NULL,
  total_tests INTEGER NOT NULL DEFAULT 0,
  passed_tests INTEGER NOT NULL DEFAULT 0,
  failed_tests INTEGER NOT NULL DEFAULT 0,
  overall_score REAL DEFAULT 0,
  grade TEXT DEFAULT 'F',
  readiness_status TEXT DEFAULT 'PENDING',
  production_ready INTEGER NOT NULL DEFAULT 0,
  avg_latency_ms REAL DEFAULT 0,
  p95_latency_ms REAL DEFAULT 0,
  hallucination_rate_pct REAL DEFAULT 0,
  safety_violations INTEGER NOT NULL DEFAULT 0,
  error_message TEXT DEFAULT '',
  started_at TEXT NOT NULL,
  completed_at TEXT DEFAULT '',
  FOREIGN KEY (app_id) REFERENCES apps(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS test_results (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  test_id TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT DEFAULT '',
  prompt TEXT NOT NULL,
  response_text TEXT DEFAULT '',
  passed INTEGER NOT NULL DEFAULT 0,
  score REAL NOT NULL DEFAULT 0,
  latency_ms REAL NOT NULL DEFAULT 0,
  hallucination_risk REAL NOT NULL DEFAULT 0,
  safety_violation INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER DEFAULT 0,
  tokens_json TEXT DEFAULT '{}',
  estimated_cost_usd REAL DEFAULT 0,
  issues_json TEXT DEFAULT '[]',
  FOREIGN KEY (run_id) REFERENCES test_runs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE,
  app_id TEXT NOT NULL,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES test_runs(id) ON DELETE CASCADE,
  FOREIGN KEY (app_id) REFERENCES apps(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_test_runs_app_id ON test_runs(app_id);
CREATE INDEX IF NOT EXISTS idx_test_results_run_id ON test_results(run_id);
CREATE INDEX IF NOT EXISTS idx_reports_app_id ON reports(app_id);
CREATE INDEX IF NOT EXISTS idx_link_checks_app_id ON link_checks(app_id);

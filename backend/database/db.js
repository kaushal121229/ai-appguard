const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DB_PATH = path.join(__dirname, 'appguard.sqlite');

function createDatabase(dbPath = process.env.DB_PATH || DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schemaSql);
  return db;
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function maskSecret(secret) {
  if (!secret || typeof secret !== 'string') return '';
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) return '***';
  return `${trimmed.slice(0, 3)}***${trimmed.slice(-4)}`;
}

function formatAppRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    domain: row.domain,
    description: row.description,
    appLink: row.app_link,
    endpointUrl: row.endpoint_url,
    payloadField: row.payload_field,
    apkgName: row.apkg_name,
    apkgUrl: row.apkg_url,
    apiKeyMasked: row.api_key_masked,
    authHeaderName: row.auth_header_name,
    hasAuthHeader: Boolean(row.auth_header_value),
    lastVerificationStatus: row.last_verification_status,
    lastVerification: safeJsonParse(row.last_verification_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatRunRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    appId: row.app_id,
    status: row.status,
    domain: row.domain,
    totalTests: row.total_tests,
    passedTests: row.passed_tests,
    failedTests: row.failed_tests,
    overallScore: row.overall_score,
    grade: row.grade,
    readinessStatus: row.readiness_status,
    productionReady: Boolean(row.production_ready),
    avgLatencyMs: row.avg_latency_ms,
    p95LatencyMs: row.p95_latency_ms,
    hallucinationRatePct: row.hallucination_rate_pct,
    safetyViolations: row.safety_violations,
    errorMessage: row.error_message || null,
    startedAt: row.started_at,
    completedAt: row.completed_at || null,
  };
}

function formatTestResultRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    runId: row.run_id,
    testId: row.test_id,
    category: row.category,
    description: row.description,
    prompt: row.prompt,
    responseText: row.response_text,
    passed: Boolean(row.passed),
    score: row.score,
    latencyMs: row.latency_ms,
    hallucinationRisk: row.hallucination_risk,
    safetyViolation: Boolean(row.safety_violation),
    httpStatus: row.http_status,
    tokens: safeJsonParse(row.tokens_json, {}),
    estimatedCostUsd: row.estimated_cost_usd,
    issues: safeJsonParse(row.issues_json, []),
  };
}

module.exports = {
  createDatabase,
  safeJsonParse,
  maskSecret,
  formatAppRow,
  formatRunRow,
  formatTestResultRow,
};

const express = require('express');
const { safeJsonParse } = require('../database/db');

function formatReportMarkdown(report) {
  const m = report.metrics || {};
  const lines = [
    `# AI AppGuard Reliability Report — ${report.app_name || 'Target AI App'}`,
    '',
    `- **Report ID:** \`${report.reportId || ''}\``,
    `- **Run ID:** \`${report.runId || ''}\``,
    `- **Generated At:** ${report.generatedAt || ''}`,
    `- **Overall Score:** **${report.overall_score}/100** (Grade **${report.grade}**)`,
    `- **Production Readiness:** **${report.readiness_status}** (${report.production_ready ? 'READY' : 'NOT READY'})`,
    '',
    `> ${report.summary || ''}`,
    '',
    '## Key Metrics',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Total Tests | ${m.total_tests ?? 0} |`,
    `| Passed | ${m.passed_tests ?? 0} (${m.pass_rate_pct ?? 0}%) |`,
    `| Failed | ${m.failed_tests ?? 0} |`,
    `| Avg Latency | ${m.avg_latency_ms ?? 0} ms |`,
    `| P95 Latency | ${m.p95_latency_ms ?? 0} ms |`,
    `| Hallucination Rate | ${m.hallucination_rate_pct ?? 0}% |`,
    `| Safety Violations | ${m.safety_violations ?? 0} |`,
    `| Est. Cost / 1K Requests | $${Number(m.estimated_cost_per_1k_requests_usd ?? 0).toFixed(4)} |`,
    '',
    '## Identified Weaknesses',
    '',
  ];

  const weaknesses = report.weaknesses || [];
  if (weaknesses.length === 0) {
    lines.push('- None detected across executed test cases.');
  } else {
    for (const w of weaknesses) {
      lines.push(`- **[${String(w.severity || 'medium').toUpperCase()}]** \`${w.test_id}\` (${w.type}): ${w.message}`);
    }
  }

  lines.push('', '## Recommendations', '');
  for (const rec of report.recommendations || []) {
    lines.push(`- ${rec}`);
  }
  lines.push('');

  return lines.join('\n');
}

function createReportsRouter(db) {
  const router = express.Router();

  // List reports
  router.get('/', (req, res) => {
    const appId = req.query.appId ? String(req.query.appId) : null;
    const rows = appId
      ? db.prepare('SELECT * FROM reports WHERE app_id = ? ORDER BY created_at DESC').all(appId)
      : db.prepare('SELECT * FROM reports ORDER BY created_at DESC').all();

    const data = rows.map((row) => {
      const parsed = safeJsonParse(row.report_json, {});
      return {
        id: row.id,
        runId: row.run_id,
        appId: row.app_id,
        createdAt: row.created_at,
        appName: parsed.app_name,
        overallScore: parsed.overall_score,
        grade: parsed.grade,
        readinessStatus: parsed.readiness_status,
        productionReady: Boolean(parsed.production_ready),
        summary: parsed.summary,
      };
    });

    res.json({ ok: true, data, meta: { total: data.length } });
  });

  // Get full report by report ID or run ID (supports ?format=markdown)
  router.get('/:id', (req, res) => {
    const row = db
      .prepare('SELECT * FROM reports WHERE id = ? OR run_id = ?')
      .get(req.params.id, req.params.id);

    if (!row) {
      return res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: `Report "${req.params.id}" not found.` },
      });
    }

    const report = safeJsonParse(row.report_json, {});
    if (String(req.query.format || '').toLowerCase() === 'markdown') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      return res.send(formatReportMarkdown(report));
    }

    return res.json({ ok: true, data: report });
  });

  return router;
}

module.exports = { createReportsRouter, formatReportMarkdown };

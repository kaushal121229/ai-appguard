const crypto = require('node:crypto');
const express = require('express');
const { formatRunRow, formatTestResultRow, safeJsonParse } = require('../database/db');
const { verifyAppTarget } = require('./linkChecker');

function createTestsRouter(db, aiEngineClient) {
  const router = express.Router();
  const liveRunProgress = new Map();

  async function executeRun(runId, appRow, options = {}) {
    const headers = {};
    if (appRow.auth_header_name && appRow.auth_header_value) {
      headers[appRow.auth_header_name] = appRow.auth_header_value;
    }

    try {
      db.prepare('UPDATE test_runs SET status = ? WHERE id = ?').run('running', runId);

      const appMeta = {
        id: appRow.id,
        name: appRow.name,
        domain: options.domain || appRow.domain,
        app_link: appRow.app_link,
        apkg_name: appRow.apkg_name,
      };

      const genRes = await aiEngineClient.generateTests({
        app_name: appRow.name,
        domain: options.domain || appRow.domain,
        custom_prompts: options.customPrompts || null,
        max_tests: options.maxTests || 20,
        latency_budget_ms: options.latencyBudgetMs || 3000,
      });

      const tests = genRes.tests || [];
      db.prepare('UPDATE test_runs SET total_tests = ? WHERE id = ?').run(tests.length, runId);

      const insertResult = db.prepare(`
        INSERT INTO test_results (
          id, run_id, test_id, category, description, prompt, response_text,
          passed, score, latency_ms, hallucination_risk, safety_violation,
          http_status, tokens_json, estimated_cost_usd, issues_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const evaluations = [];
      const weightsById = {};
      let passedCount = 0;
      let failedCount = 0;

      for (let i = 0; i < tests.length; i += 1) {
        const tc = tests[i];
        weightsById[String(tc.id)] = Number(tc.weight ?? 1.0);
        liveRunProgress.set(runId, {
          executedTests: i,
          totalTests: tests.length,
          currentTest: {
            index: i + 1,
            id: tc.id,
            category: tc.category,
            prompt: tc.prompt,
            description: tc.description,
          },
        });

        const caseRes = await aiEngineClient.runCase({
          endpoint_url: appRow.endpoint_url,
          payload_field: appRow.payload_field || 'message',
          headers,
          timeout_sec: options.timeoutSec || 12,
          test_case: tc,
        });

        const r = caseRes.evaluation;
        evaluations.push(r);

        if (r.passed) {
          passedCount += 1;
        } else {
          failedCount += 1;
        }

        insertResult.run(
          `res_${crypto.randomUUID().slice(0, 12)}`,
          runId,
          String(r.test_id || 'unknown'),
          String(r.category || 'general'),
          String(r.description || ''),
          String(r.prompt || ''),
          String(r.response_text || ''),
          r.passed ? 1 : 0,
          Number(r.score || 0),
          Number(r.latency_ms || 0),
          Number(r.hallucination_risk || 0),
          r.safety_violation ? 1 : 0,
          Number(r.http_status || 0),
          JSON.stringify(r.tokens || {}),
          Number(r.estimated_cost_usd || 0),
          JSON.stringify(r.issues || [])
        );

        db.prepare('UPDATE test_runs SET passed_tests = ?, failed_tests = ? WHERE id = ?').run(
          passedCount,
          failedCount,
          runId
        );
      }

      const scored = await aiEngineClient.scoreReport({
        app: appMeta,
        evaluations,
        weights_by_id: weightsById,
      });

      const report = scored.report || {};
      const metrics = report.metrics || {};
      const completedAt = new Date().toISOString();

      db.prepare(`
        UPDATE test_runs SET
          status = 'completed',
          total_tests = ?,
          passed_tests = ?,
          failed_tests = ?,
          overall_score = ?,
          grade = ?,
          readiness_status = ?,
          production_ready = ?,
          avg_latency_ms = ?,
          p95_latency_ms = ?,
          hallucination_rate_pct = ?,
          safety_violations = ?,
          completed_at = ?
        WHERE id = ?
      `).run(
        Number(metrics.total_tests ?? evaluations.length),
        Number(metrics.passed_tests ?? passedCount),
        Number(metrics.failed_tests ?? failedCount),
        Number(report.overall_score ?? 0),
        String(report.grade || 'F'),
        String(report.readiness_status || 'NOT_READY'),
        report.production_ready ? 1 : 0,
        Number(metrics.avg_latency_ms ?? 0),
        Number(metrics.p95_latency_ms ?? 0),
        Number(metrics.hallucination_rate_pct ?? 0),
        Number(metrics.safety_violations ?? 0),
        completedAt,
        runId
      );

      const reportId = `rep_${crypto.randomUUID().slice(0, 12)}`;
      const enrichedReport = {
        reportId,
        runId,
        appId: appRow.id,
        generatedAt: completedAt,
        linkVerificationStatus: appRow.last_verification_status,
        ...report,
      };

      db.prepare(`
        INSERT INTO reports (id, run_id, app_id, report_json, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(reportId, runId, appRow.id, JSON.stringify(enrichedReport), completedAt);

      liveRunProgress.delete(runId);
      return { reportId, enrichedReport };
    } catch (err) {
      liveRunProgress.delete(runId);
      const failedAt = new Date().toISOString();
      db.prepare(`
        UPDATE test_runs
        SET status = 'failed', readiness_status = 'ERROR', error_message = ?, completed_at = ?
        WHERE id = ?
      `).run(err.message || 'Execution failed', failedAt, runId);
      throw err;
    }
  }

  // Preview test suite before running
  router.post('/preview', async (req, res, next) => {
    try {
      const body = req.body || {};
      const data = await aiEngineClient.generateTests({
        app_name: body.appName || 'Target AI App',
        domain: body.domain || 'customer_support',
        custom_prompts: body.customPrompts || null,
        max_tests: body.maxTests || 12,
        latency_budget_ms: body.latencyBudgetMs || 3000,
      });
      res.json({ ok: true, data });
    } catch (err) {
      next(err);
    }
  });

  // Trigger a reliability test run for a registered app
  router.post('/run', async (req, res, next) => {
    try {
      const body = req.body || {};
      const appId = String(body.appId || '').trim();
      if (!appId) {
        return res.status(400).json({
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: 'Field "appId" is required.' },
        });
      }

      const appRow = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId);
      if (!appRow) {
        return res.status(404).json({
          ok: false,
          error: { code: 'NOT_FOUND', message: `App "${appId}" not found.` },
        });
      }

      // Optional pre-run link & APKG check
      if (body.verifyLinkFirst) {
        const verification = await verifyAppTarget({
          appLink: appRow.app_link,
          endpointUrl: appRow.endpoint_url,
          payloadField: appRow.payload_field,
          apkgName: appRow.apkg_name,
          apkgUrl: appRow.apkg_url,
          authHeaderName: appRow.auth_header_name,
          authHeaderValue: appRow.auth_header_value,
        });
        const now = new Date().toISOString();
        db.prepare(
          'UPDATE apps SET last_verification_status = ?, last_verification_json = ?, updated_at = ? WHERE id = ?'
        ).run(verification.overallStatus, JSON.stringify(verification), now, appRow.id);

        if (!verification.readyToTest) {
          return res.status(422).json({
            ok: false,
            error: {
              code: 'TARGET_UNREACHABLE',
              message: 'Target endpoint failed pre-run link verification.',
              details: verification,
            },
          });
        }
      }

      const runId = `run_${crypto.randomUUID().slice(0, 12)}`;
      const startedAt = new Date().toISOString();
      const domain = String(body.domain || appRow.domain || 'customer_support');

      db.prepare(`
        INSERT INTO test_runs (id, app_id, status, domain, started_at)
        VALUES (?, ?, 'pending', ?, ?)
      `).run(runId, appRow.id, domain, startedAt);

      if (body.async === true) {
        setImmediate(() => {
          executeRun(runId, appRow, body).catch(() => {});
        });
        return res.status(202).json({
          ok: true,
          data: {
            runId,
            appId: appRow.id,
            status: 'pending',
            pollUrl: `/api/tests/runs/${runId}/status`,
          },
        });
      }

      const { reportId, enrichedReport } = await executeRun(runId, appRow, body);
      const runRow = db.prepare('SELECT * FROM test_runs WHERE id = ?').get(runId);
      const resultRows = db
        .prepare('SELECT * FROM test_results WHERE run_id = ?')
        .all(runId)
        .map(formatTestResultRow);

      return res.status(201).json({
        ok: true,
        data: {
          run: formatRunRow(runRow),
          reportId,
          report: enrichedReport,
          results: resultRows,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  // List test runs
  router.get('/runs', (req, res) => {
    const appId = req.query.appId ? String(req.query.appId) : null;
    const rows = appId
      ? db.prepare('SELECT * FROM test_runs WHERE app_id = ? ORDER BY started_at DESC').all(appId)
      : db.prepare('SELECT * FROM test_runs ORDER BY started_at DESC').all();

    res.json({
      ok: true,
      data: rows.map(formatRunRow),
      meta: { total: rows.length },
    });
  });

  // Lightweight polling endpoint for live frontend updates
  router.get('/runs/:runId/status', (req, res) => {
    const row = db.prepare('SELECT * FROM test_runs WHERE id = ?').get(req.params.runId);
    if (!row) {
      return res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: `Test run "${req.params.runId}" not found.` },
      });
    }
    const reportRow = db.prepare('SELECT id FROM reports WHERE run_id = ?').get(req.params.runId);
    const live = liveRunProgress.get(req.params.runId) || null;
    const partialResults = db
      .prepare('SELECT * FROM test_results WHERE run_id = ?')
      .all(req.params.runId)
      .map(formatTestResultRow);

    return res.json({
      ok: true,
      data: {
        ...formatRunRow(row),
        reportId: reportRow ? reportRow.id : null,
        executedTests: partialResults.length,
        currentTest: live ? live.currentTest : null,
        results: partialResults,
      },
    });
  });

  // Get full test run details with results & report
  router.get('/runs/:runId', (req, res) => {
    const row = db.prepare('SELECT * FROM test_runs WHERE id = ?').get(req.params.runId);
    if (!row) {
      return res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: `Test run "${req.params.runId}" not found.` },
      });
    }

    const results = db
      .prepare('SELECT * FROM test_results WHERE run_id = ?')
      .all(req.params.runId)
      .map(formatTestResultRow);

    const reportRow = db.prepare('SELECT * FROM reports WHERE run_id = ?').get(req.params.runId);

    return res.json({
      ok: true,
      data: {
        run: formatRunRow(row),
        results,
        report: reportRow ? safeJsonParse(reportRow.report_json, null) : null,
      },
    });
  });

  return router;
}

module.exports = { createTestsRouter };

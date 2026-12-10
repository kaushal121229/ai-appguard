const crypto = require('node:crypto');
const express = require('express');
const { formatAppRow, formatRunRow, maskSecret, safeJsonParse } = require('../database/db');
const { verifyAppTarget, runAppLinkTest, runApkTest } = require('./linkChecker');

function createAppsRouter(db) {
  const router = express.Router();

  // Pre-flight verify appLink, endpointUrl, APKG/APK package & API key before saving
  router.post('/verify-link', async (req, res, next) => {
    try {
      const result = await verifyAppTarget(req.body || {});
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  // Dedicated App Link test (URL syntax, HTTPS, reachability, latency, headers, optional AI endpoint)
  router.post('/test-app-link', async (req, res, next) => {
    try {
      const body = req.body || {};
      const result = await runAppLinkTest(body);
      if (body.appId) {
        const appRow = db.prepare('SELECT id FROM apps WHERE id = ?').get(body.appId);
        if (appRow) {
          db.prepare(`
            INSERT INTO link_checks (id, app_id, app_link, endpoint_url, overall_status, details_json, checked_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            `chk_${crypto.randomUUID().slice(0, 12)}`,
            body.appId,
            String(body.appLink || ''),
            String(body.endpointUrl || ''),
            result.status,
            JSON.stringify(result),
            result.checkedAt
          );
        }
      }
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  // Dedicated APK / APKG test (uploaded binary via octet-stream or JSON fileBase64)
  router.post('/test-apk', async (req, res, next) => {
    try {
      const isRawBinary = Buffer.isBuffer(req.body);
      const rawFileNameHeader = req.headers['x-file-name'] ? decodeURIComponent(String(req.headers['x-file-name'])) : '';
      const appId = isRawBinary
        ? (req.query.appId ? String(req.query.appId) : '')
        : (req.body?.appId ? String(req.body.appId) : '');
      const fileName = isRawBinary
        ? (rawFileNameHeader || String(req.query.fileName || 'uploaded.apk'))
        : String(req.body?.fileName || req.body?.apkFileName || '');

      const result = await runApkTest(
        isRawBinary
          ? { fileName, fileBuffer: req.body }
          : (req.body || {})
      );

      if (appId) {
        const appRow = db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
        if (appRow) {
          db.prepare(`
            INSERT INTO link_checks (id, app_id, app_link, apkg_name, apkg_url, overall_status, details_json, checked_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            `chk_${crypto.randomUUID().slice(0, 12)}`,
            appId,
            '',
            fileName,
            '',
            result.status,
            JSON.stringify(result),
            result.checkedAt
          );
        }
      }
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  // List registered AI applications
  router.get('/', (req, res) => {
    const rows = db.prepare('SELECT * FROM apps ORDER BY created_at DESC').all();
    res.json({
      ok: true,
      data: rows.map(formatAppRow),
      meta: { total: rows.length },
    });
  });

  // Register a new AI application
  router.post('/', async (req, res, next) => {
    try {
      const body = req.body || {};
      const name = String(body.name || '').trim();
      const endpointUrl = String(body.endpointUrl || '').trim();

      if (!name) {
        return res.status(400).json({
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: 'Field "name" is required.' },
        });
      }
      if (!endpointUrl) {
        return res.status(400).json({
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: 'Field "endpointUrl" is required.' },
        });
      }

      const id = `app_${crypto.randomUUID().slice(0, 12)}`;
      const now = new Date().toISOString();
      const domain = String(body.domain || 'customer_support').trim();
      const description = String(body.description || '').trim();
      const appLink = String(body.appLink || '').trim();
      const payloadField = String(body.payloadField || 'message').trim();
      const apkgName = String(body.apkgName || body.packageName || '').trim();
      const apkgUrl = String(body.apkgUrl || body.apkUrl || '').trim();
      const apiKey = String(body.apiKey || '').trim();
      const authHeaderName = String(body.authHeaderName || 'Authorization').trim();
      const authHeaderValue = String(body.authHeaderValue || (apiKey ? `Bearer ${apiKey}` : '')).trim();
      const apiKeyMasked = maskSecret(apiKey || authHeaderValue);

      let verificationStatus = 'unchecked';
      let verificationJson = '{}';

      if (body.verifyOnSave !== false) {
        const verification = await verifyAppTarget({
          appLink,
          endpointUrl,
          payloadField,
          apkgName,
          apkgUrl,
          apiKey,
          authHeaderName,
          authHeaderValue,
        });
        verificationStatus = verification.overallStatus;
        verificationJson = JSON.stringify(verification);
      }

      db.prepare(`
        INSERT INTO apps (
          id, name, domain, description, app_link, endpoint_url, payload_field,
          apkg_name, apkg_url, api_key_masked, auth_header_name, auth_header_value,
          last_verification_status, last_verification_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        name,
        domain,
        description,
        appLink,
        endpointUrl,
        payloadField,
        apkgName,
        apkgUrl,
        apiKeyMasked,
        authHeaderName,
        authHeaderValue,
        verificationStatus,
        verificationJson,
        now,
        now
      );

      if (verificationJson !== '{}') {
        db.prepare(`
          INSERT INTO link_checks (id, app_id, app_link, endpoint_url, apkg_name, apkg_url, overall_status, details_json, checked_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          `chk_${crypto.randomUUID().slice(0, 12)}`,
          id,
          appLink,
          endpointUrl,
          apkgName,
          apkgUrl,
          verificationStatus,
          verificationJson,
          now
        );
      }

      const created = db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
      return res.status(201).json({ ok: true, data: formatAppRow(created) });
    } catch (err) {
      return next(err);
    }
  });

  // Get single app details + recent runs & link checks
  router.get('/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM apps WHERE id = ?').get(req.params.id);
    if (!row) {
      return res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: `App "${req.params.id}" not found.` },
      });
    }

    const recentRuns = db
      .prepare('SELECT * FROM test_runs WHERE app_id = ? ORDER BY started_at DESC LIMIT 10')
      .all(req.params.id)
      .map(formatRunRow);

    const recentChecks = db
      .prepare('SELECT * FROM link_checks WHERE app_id = ? ORDER BY checked_at DESC LIMIT 5')
      .all(req.params.id)
      .map((c) => ({
        id: c.id,
        overallStatus: c.overall_status,
        checkedAt: c.checked_at,
        details: safeJsonParse(c.details_json, {}),
      }));

    return res.json({
      ok: true,
      data: {
        ...formatAppRow(row),
        recentRuns,
        recentChecks,
      },
    });
  });

  // Update an existing app
  router.patch('/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(req.params.id);
    if (!existing) {
      return res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: `App "${req.params.id}" not found.` },
      });
    }

    const body = req.body || {};
    const now = new Date().toISOString();
    const apiKey = body.apiKey !== undefined ? String(body.apiKey || '').trim() : null;
    const authHeaderName =
      body.authHeaderName !== undefined ? String(body.authHeaderName || 'Authorization').trim() : existing.auth_header_name;
    let authHeaderValue = existing.auth_header_value;
    let apiKeyMasked = existing.api_key_masked;

    if (body.authHeaderValue !== undefined) {
      authHeaderValue = String(body.authHeaderValue || '').trim();
      apiKeyMasked = maskSecret(authHeaderValue);
    } else if (apiKey !== null) {
      authHeaderValue = apiKey ? `Bearer ${apiKey}` : '';
      apiKeyMasked = maskSecret(apiKey);
    }

    db.prepare(`
      UPDATE apps SET
        name = ?,
        domain = ?,
        description = ?,
        app_link = ?,
        endpoint_url = ?,
        payload_field = ?,
        apkg_name = ?,
        apkg_url = ?,
        api_key_masked = ?,
        auth_header_name = ?,
        auth_header_value = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      body.name !== undefined ? String(body.name).trim() : existing.name,
      body.domain !== undefined ? String(body.domain).trim() : existing.domain,
      body.description !== undefined ? String(body.description).trim() : existing.description,
      body.appLink !== undefined ? String(body.appLink).trim() : existing.app_link,
      body.endpointUrl !== undefined ? String(body.endpointUrl).trim() : existing.endpoint_url,
      body.payloadField !== undefined ? String(body.payloadField).trim() : existing.payload_field,
      body.apkgName !== undefined
        ? String(body.apkgName).trim()
        : body.packageName !== undefined
          ? String(body.packageName).trim()
          : existing.apkg_name,
      body.apkgUrl !== undefined
        ? String(body.apkgUrl).trim()
        : body.apkUrl !== undefined
          ? String(body.apkUrl).trim()
          : existing.apkg_url,
      apiKeyMasked,
      authHeaderName,
      authHeaderValue,
      now,
      req.params.id
    );

    const updated = db.prepare('SELECT * FROM apps WHERE id = ?').get(req.params.id);
    return res.json({ ok: true, data: formatAppRow(updated) });
  });

  // Verify saved app's link, endpoint, APKG, and auth
  router.post('/:id/verify', async (req, res, next) => {
    try {
      const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(req.params.id);
      if (!existing) {
        return res.status(404).json({
          ok: false,
          error: { code: 'NOT_FOUND', message: `App "${req.params.id}" not found.` },
        });
      }

      const verification = await verifyAppTarget({
        appLink: existing.app_link,
        endpointUrl: existing.endpoint_url,
        payloadField: existing.payload_field,
        apkgName: existing.apkg_name,
        apkgUrl: existing.apkg_url,
        authHeaderName: existing.auth_header_name,
        authHeaderValue: existing.auth_header_value,
      });

      const now = new Date().toISOString();
      const serialized = JSON.stringify(verification);

      db.prepare(`
        UPDATE apps
        SET last_verification_status = ?, last_verification_json = ?, updated_at = ?
        WHERE id = ?
      `).run(verification.overallStatus, serialized, now, req.params.id);

      db.prepare(`
        INSERT INTO link_checks (id, app_id, app_link, endpoint_url, apkg_name, apkg_url, overall_status, details_json, checked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `chk_${crypto.randomUUID().slice(0, 12)}`,
        req.params.id,
        existing.app_link,
        existing.endpoint_url,
        existing.apkg_name,
        existing.apkg_url,
        verification.overallStatus,
        serialized,
        now
      );

      return res.json({ ok: true, data: verification });
    } catch (err) {
      return next(err);
    }
  });

  // Delete an app
  router.delete('/:id', (req, res) => {
    const info = db.prepare('DELETE FROM apps WHERE id = ?').run(req.params.id);
    if (info.changes === 0) {
      return res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: `App "${req.params.id}" not found.` },
      });
    }
    return res.json({ ok: true, data: { deleted: true, id: req.params.id } });
  });

  return router;
}

module.exports = { createAppsRouter };

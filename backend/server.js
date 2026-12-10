const path = require('node:path');
const express = require('express');
const cors = require('cors');
const { createDatabase } = require('./database/db');
const { AIEngineClient } = require('./routes/aiEngineClient');
const { createAuthRouter } = require('./routes/auth');
const { createAppsRouter } = require('./routes/apps');
const { createTestsRouter } = require('./routes/tests');
const { createReportsRouter } = require('./routes/reports');
const { createDemoRouter } = require('./routes/demo');

function buildApiDocs(baseUrl = '') {
  return {
    name: 'AI AppGuard Backend API',
    version: '1.0.0',
    description: 'Backend-only REST API for testing, verifying (app links & APKG), scoring, and reporting AI application reliability.',
    baseUrl,
    responseEnvelope: {
      success: '{ ok: true, data: ... }',
      error: '{ ok: false, error: { code, message, details? } }',
    },
    endpoints: [
      { method: 'GET', path: '/health', description: 'Backend and Python AI engine connectivity health check' },
      { method: 'GET', path: '/api/docs', description: 'Frontend integration contract & endpoint catalog' },
      { method: 'POST', path: '/api/auth/register', description: 'Register a new dashboard user account' },
      { method: 'POST', path: '/api/auth/login', description: 'Sign in with email & password to obtain a session token' },
      { method: 'GET', path: '/api/auth/me', description: 'Get the currently authenticated user profile' },
      { method: 'PATCH', path: '/api/auth/profile', description: 'Update user name or email' },
      { method: 'POST', path: '/api/apps/verify-link', description: 'Verify appLink, AI endpointUrl, apkgName, apkgUrl, and apiKey before saving' },
      { method: 'POST', path: '/api/apps/test-app-link', description: 'Run a dedicated App Link test (HTTPS, latency, reachability, headers, endpoint)' },
      { method: 'POST', path: '/api/apps/test-apk', description: 'Run a dedicated APK/APKG test (uploaded .apk/.apkg binary, URL, or package ID)' },
      { method: 'GET', path: '/api/apps', description: 'List registered AI applications' },
      { method: 'POST', path: '/api/apps', description: 'Register an AI application (auto-verifies link/APKG unless verifyOnSave=false)' },
      { method: 'GET', path: '/api/apps/:id', description: 'Get app details, recent test runs, and link check history' },
      { method: 'PATCH', path: '/api/apps/:id', description: 'Update app configuration' },
      { method: 'POST', path: '/api/apps/:id/verify', description: 'Re-run link and APKG verification for a saved app' },
      { method: 'DELETE', path: '/api/apps/:id', description: 'Delete an app and its runs/reports' },
      { method: 'POST', path: '/api/tests/preview', description: 'Preview generated reliability test suite for a domain' },
      { method: 'POST', path: '/api/tests/run', description: 'Execute reliability test suite (sync by default, or async:true for polling)' },
      { method: 'GET', path: '/api/tests/runs', description: 'List test runs (optional ?appId=)' },
      { method: 'GET', path: '/api/tests/runs/:runId/status', description: 'Lightweight polling status for an async run' },
      { method: 'GET', path: '/api/tests/runs/:runId', description: 'Get full run results and reliability report' },
      { method: 'GET', path: '/api/reports', description: 'List reliability reports (optional ?appId=)' },
      { method: 'GET', path: '/api/reports/:id', description: 'Get report by reportId or runId (?format=markdown supported)' },
      { method: 'POST', path: '/api/demo/chatbot', description: 'Built-in demo AI customer-support bot (?mode=reliable|unreliable)' },
      { method: 'GET', path: '/api/demo/apkg/sample.apkg', description: 'Sample APKG artifact endpoint for verification testing' },
    ],
  };
}

function createApp({ dbPath, aiEngineUrl } = {}) {
  const app = express();
  const db = createDatabase(dbPath);
  const aiEngineClient = new AIEngineClient(aiEngineUrl);

  const corsOrigin = process.env.CORS_ORIGIN || true;
  app.use(
    cors({
      origin: corsOrigin,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-File-Name'],
      credentials: true,
    })
  );
  app.use(express.raw({ type: 'application/octet-stream', limit: '200mb' }));
  app.use(express.json({ limit: '100mb' }));

  app.get('/health', async (req, res) => {
    let aiEngine = { ok: false };
    try {
      aiEngine = await aiEngineClient.health();
    } catch (err) {
      aiEngine = { ok: false, error: err.message };
    }
    res.json({
      ok: true,
      data: {
        service: 'ai-appguard-backend',
        version: '1.0.0',
        database: 'connected',
        aiEngine,
      },
    });
  });

  app.get('/api/docs', (req, res) => {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    res.json({ ok: true, data: buildApiDocs(baseUrl) });
  });

  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/apps', createAppsRouter(db));
  app.use('/api/tests', createTestsRouter(db, aiEngineClient));
  app.use('/api/reports', createReportsRouter(db));
  app.use('/api/demo', createDemoRouter());

  const frontendDir = path.join(__dirname, '../frontend');
  app.use(express.static(frontendDir));

  // 404 handler for unknown API or non-static routes
  app.use((req, res) => {
    res.status(404).json({
      ok: false,
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: `Endpoint ${req.method} ${req.originalUrl} not found. See GET /api/docs.`,
      },
    });
  });

  // Global error handler
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    res.status(status).json({
      ok: false,
      error: {
        code: err.code || 'INTERNAL_ERROR',
        message: err.message || 'An unexpected server error occurred.',
      },
    });
  });

  return { app, db, aiEngineClient };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4000);
  const host = process.env.HOST || '127.0.0.1';
  const { app } = createApp();
  app.listen(port, host, () => {
    console.log(`AI AppGuard Backend listening on http://${host}:${port}`);
    console.log(`API docs available at http://${host}:${port}/api/docs`);
  });
}

module.exports = { createApp };

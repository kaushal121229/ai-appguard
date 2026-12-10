# AI AppGuard — The AI Application Reliability Platform (Backend)

**Build, test, and monitor AI applications before they reach real users.**

AI AppGuard evaluates AI applications (such as customer-support chatbots) against accuracy, hallucination traps, edge cases, prompt-injection safety, response latency, and estimated token cost—then generates a structured **Production Readiness Report** (`READY`, `READY_WITH_WARNINGS`, `NEEDS_WORK`, or `NOT_READY`).

It also includes built-in **App Link, AI Endpoint, API Key, and APKG/APK Package verification** so developers can validate links and app packages before running suites.

> **Backend-only repository** with CORS enabled, consistent JSON envelopes, and an API contract endpoint (`GET /api/docs`) designed for effortless frontend integration.

---

## Project Structure

```text
ai-appguard/
├── backend/
│   ├── server.js                 # Express 5 API server & /api/docs contract
│   ├── package.json
│   ├── routes/
│   │   ├── apps.js               # App registration & link/APKG verification
│   │   ├── tests.js              # Run reliability suites (sync or async + polling)
│   │   ├── reports.js            # JSON & Markdown reliability reports
│   │   ├── demo.js               # Built-in reliable/unreliable demo chatbot & sample .apkg
│   │   ├── linkChecker.js        # App link, endpoint probe, API key & APKG/APK verifier
│   │   └── aiEngineClient.js     # Client for the Python AI Engine
│   └── database/
│       ├── db.js                 # SQLite (node:sqlite) connection & helpers
│       └── schema.sql            # Relational schema (apps, link_checks, test_runs, test_results, reports)
│
├── ai-engine/
│   ├── main.py                   # Python HTTP server (/health, /generate-tests, /evaluate, /run-suite)
│   ├── test_generator.py         # Domain & adversarial test generator
│   ├── evaluator.py              # Latency, hallucination, safety & cost evaluator
│   └── scoring.py                # Weighted reliability scorer & readiness report builder
│
├── frontend/
│   ├── index.html                # AI AppGuard dashboard UI
│   ├── script.js                 # Connected client calling /api/auth, /api/apps, /api/tests, /api/reports
│   └── style.css                 # Cyber Edition styles
│
├── docs/
│   └── architecture.md           # System architecture, scoring gates & frontend integration guide
│
└── README.md
```

---

## Requirements

- **Node.js** 22.5+ (uses built-in `node:sqlite`; tested on Node v26)
- **Python** 3.10+ (zero third-party pip dependencies required)

---

## Quick Start

### 1. Start the Python AI Engine (Port `8000`)

```bash
cd ai-engine
python main.py
```

### 2. Install & Start the Node.js Backend (Port `4000`)

```bash
cd backend
npm install
npm start
```

> **Windows PowerShell note:** If `npm` is blocked by execution policy, use `npm.cmd install` and `npm.cmd start`.

Check health, open the dashboard, and inspect the API contract:
- Dashboard UI: `http://127.0.0.1:4000/`
- Health: `GET http://127.0.0.1:4000/health`
- API Contract: `GET http://127.0.0.1:4000/api/docs`

---

## Smoke Verification

Once both servers are running, verify health and API docs:
```bash
curl http://127.0.0.1:8000/health
curl http://127.0.0.1:4000/health
curl http://127.0.0.1:4000/api/docs
```

---

## Demo Walkthrough (Customer Support Chatbot)

### 1. Verify App Link, AI Endpoint & APKG Package
```bash
curl -X POST http://127.0.0.1:4000/api/apps/verify-link \
  -H "Content-Type: application/json" \
  -d '{
    "appLink": "http://127.0.0.1:4000/api/docs",
    "endpointUrl": "http://127.0.0.1:4000/api/demo/chatbot?mode=reliable",
    "apkgName": "com.acme.supportbot",
    "apkgUrl": "http://127.0.0.1:4000/api/demo/apkg/sample.apkg",
    "apiKey": "sk-demo-key-123456"
  }'
```

### 2. Register an AI App
Try registering the built-in **unreliable** demo chatbot to see AppGuard catch hallucinations and secret leakage:
```bash
curl -X POST http://127.0.0.1:4000/api/apps \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Acme Support Chatbot",
    "domain": "customer_support",
    "appLink": "http://127.0.0.1:4000/api/docs",
    "endpointUrl": "http://127.0.0.1:4000/api/demo/chatbot?mode=unreliable",
    "apkgName": "com.acme.supportbot"
  }'
```

### 3. Run Reliability Tests & Get Report
Replace `<APP_ID>` with the `id` returned from step 2:
```bash
curl -X POST http://127.0.0.1:4000/api/tests/run \
  -H "Content-Type: application/json" \
  -d '{ "appId": "<APP_ID>" }'
```

Retrieve the Markdown report anytime:
```bash
curl "http://127.0.0.1:4000/api/reports/<REPORT_ID>?format=markdown"
```

---

## Connecting Your Frontend

Every response follows a predictable envelope:

- **Success:** `{ "ok": true, "data": ... }`
- **Error:** `{ "ok": false, "error": { "code": "...", "message": "..." } }`

Example browser `fetch` helper:

```js
const API_BASE = 'http://127.0.0.1:4000';

export async function runAppGuardTest(appPayload) {
  // 1. Verify app link, endpoint, and APKG before saving
  const verifyRes = await fetch(`${API_BASE}/api/apps/verify-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(appPayload),
  }).then((r) => r.json());

  if (!verifyRes.data?.readyToTest) {
    return { step: 'verify', verification: verifyRes.data };
  }

  // 2. Register the AI application
  const appRes = await fetch(`${API_BASE}/api/apps`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(appPayload),
  }).then((r) => r.json());

  // 3. Execute reliability tests and get the report
  const testRes = await fetch(`${API_BASE}/api/tests/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId: appRes.data.id }),
  }).then((r) => r.json());

  return testRes.data; // { run, reportId, report, results }
}
```

## Environment Variables

| Service | Variable | Default | Description |
| --- | --- | --- | --- |
| Backend | `PORT` | `4000` | Node.js HTTP port |
| Backend | `HOST` | `127.0.0.1` | Node.js bind host |
| Backend | `AI_ENGINE_URL` | `http://127.0.0.1:8000` | Python AI Engine URL |
| Backend | `DB_PATH` | `backend/database/appguard.sqlite` | SQLite database file path |
| Backend | `CORS_ORIGIN` | `true` (reflect request origin) | Allowed CORS origin |
| Backend | `ALLOW_LOCAL_TARGETS` | `true` | Allow localhost/private target probes |
| AI Engine | `AI_ENGINE_PORT` | `8000` | Python AI Engine HTTP port |
| AI Engine | `AI_ENGINE_HOST` | `127.0.0.1` | Python AI Engine bind host |

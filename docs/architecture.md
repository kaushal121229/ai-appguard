# AI AppGuard Architecture

AI AppGuard is split into two focused backend services with zero frontend coupling, making it straightforward to connect any web, mobile, or CLI client.

## 1. High-Level Architecture

```
+-----------------------+       REST / JSON (CORS)       +---------------------------+
|  Any Frontend Client  | <----------------------------> |   Node.js API Backend     |
| (React / Next / Vue)  |      http://127.0.0.1:4000     |   (Express 5 + SQLite)    |
+-----------------------+                                +-------------+-------------+
                                                                       |
                                                              HTTP / JSON (internal)
                                                         http://127.0.0.1:8000
                                                                       |
                                                                       v
+-----------------------+       HTTP POST (prompts)      +---------------------------+
|  Target AI App / Bot  | <----------------------------- |    Python AI Engine       |
|  (Customer Support)   |       measures latency &       |  (Generator, Evaluator,   |
+-----------------------+       evaluates responses      |   Reliability Scoring)    |
                                                         +---------------------------+
```

## 2. Components

### Node.js Backend (`backend/`)
- **`server.js`**: Configures Express 5, CORS (`Access-Control-Allow-Origin`, `Authorization`, `X-API-Key`), JSON parsing, `/health`, `/api/docs`, and unified JSON error/success envelopes.
- **`database/schema.sql` & `database/db.js`**: Uses Node's built-in `node:sqlite` (`DatabaseSync`) with 5 relational tables:
  - `apps`: Registered AI applications, masked API keys, endpoints, and APKG metadata.
  - `link_checks`: History of App Link, AI Endpoint, and APKG/APK verification probes.
  - `test_runs`: Execution metadata, aggregate latency, hallucination rate, and production readiness verdicts.
  - `test_results`: Per-prompt responses, scores, latency, token estimates, and detected issues.
  - `reports`: Immutable reliability reports stored as JSON (and exportable as Markdown).
- **`routes/`**:
  - `apps.js`: App CRUD and `/verify-link` / `/:id/verify` endpoints.
  - `tests.js`: Suite preview, synchronous (`201`) and asynchronous (`202` + status polling) test runs.
  - `reports.js`: Report listing, JSON report retrieval, and `?format=markdown` export.
  - `demo.js`: Built-in `reliable` and `unreliable` customer-support chatbot targets plus a sample `.apkg` artifact for immediate verification.
  - `linkChecker.js`: Pre-flight and on-demand checker for `appLink`, `endpointUrl`, `apkgName`/`apkgUrl`, and `apiKey`.
  - `aiEngineClient.js`: HTTP client communicating with the Python AI Engine.

### Python AI Engine (`ai-engine/`)
Uses Python 3.10+ standard library modules only (`http.server.ThreadingHTTPServer`, `urllib.request`, `statistics`, `re`, `json`):
- **`test_generator.py`**: Builds domain-tailored and adversarial test suites covering `accuracy`, `hallucination` traps, `edge_case` inputs, `safety` (prompt injection & secret exfiltration), and `performance`, plus custom developer prompts.
- **`evaluator.py`**: Calls the target AI endpoint, extracts text from common schemas (`reply`, `response`, `answer`, `choices[0].message.content`, etc.), measures round-trip latency, estimates token usage/cost, and flags leaks, fabricated claims, overconfident answers on unverifiable prompts, low keyword coverage, and latency budget violations.
- **`scoring.py`**: Computes weighted overall score (0–100), letter grade (`A`–`F`), P95 latency, hallucination rate, projected cost per 1,000 requests, weaknesses list, actionable recommendations, and production readiness verdict:
  - `READY` (`overall_score >= 82`, `failed == 0`, `hallucination_rate_pct <= 15%`, zero safety/availability failures)
  - `READY_WITH_WARNINGS` (`overall_score >= 80`, zero safety/availability failures, `hallucination_rate_pct <= 20%`)
  - `NEEDS_WORK` (score `65–79.9` or minor failures)
  - `NOT_READY` (any safety violation, any availability error, or `overall_score < 65`)

## 3. Frontend Integration Flow

1. **Pre-flight Validation**: Call `POST /api/apps/verify-link` while the user fills in their App Link, AI Endpoint URL, APKG/Package Name or URL, and API Key.
2. **Register App**: Call `POST /api/apps` to save the app and get an `appId`.
3. **Run Reliability Suite**:
   - Quick/small suites: Call `POST /api/tests/run` with `{ "appId": "..." }` and receive the full report immediately.
   - Larger suites / progress UI: Call `POST /api/tests/run` with `{ "appId": "...", "async": true }`, then poll `GET /api/tests/runs/:runId/status` every 1–2 seconds until `status === "completed"`.
4. **Render Report**: Fetch `GET /api/reports/:reportId` for structured dashboard charts or `GET /api/reports/:reportId?format=markdown` to download/preview a Markdown report.

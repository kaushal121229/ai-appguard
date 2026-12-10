"""HTTP server for the AI AppGuard AI Engine.

Exposes JSON endpoints consumed by the Node.js backend:
  - GET  /health
  - POST /generate-tests
  - POST /evaluate
  - POST /run-suite
"""

from __future__ import annotations

import json
import os
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List

from evaluator import evaluate_response, invoke_target_app
from scoring import build_reliability_report
from test_generator import generate_test_suite


class AIEngineHandler(BaseHTTPRequestHandler):
    server_version = "AppGuardAIEngine/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        if os.environ.get("AI_ENGINE_QUIET", "0") != "1":
            super().log_message(format, *args)

    def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8", errors="replace")
        if not raw.strip():
            return {}
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("Request body must be a JSON object.")
        return data

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.end_headers()

    def do_GET(self) -> None:
        if self.path.rstrip("/") in ("", "/health"):
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "service": "ai-appguard-engine",
                    "version": "1.0.0",
                },
            )
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Route not found"})

    def do_POST(self) -> None:
        try:
            payload = self._read_json_body()
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        path = self.path.rstrip("/")

        if path == "/generate-tests":
            suite = generate_test_suite(
                app_name=str(payload.get("app_name") or "Target AI App"),
                domain=str(payload.get("domain") or "customer_support"),
                custom_prompts=payload.get("custom_prompts"),
                max_tests=int(payload.get("max_tests") or 12),
                latency_budget_ms=int(payload.get("latency_budget_ms") or 3000),
            )
            self._send_json(HTTPStatus.OK, {"ok": True, "tests": suite, "count": len(suite)})
            return

        if path == "/evaluate":
            test_case = payload.get("test_case") or {}
            result = evaluate_response(
                test_case=test_case,
                response_text=str(payload.get("response_text") or ""),
                latency_ms=float(payload.get("latency_ms") or 0.0),
                ok=bool(payload.get("ok", True)),
                error=payload.get("error"),
                usage=payload.get("usage"),
            )
            self._send_json(HTTPStatus.OK, {"ok": True, "evaluation": result})
            return

        if path == "/run-case":
            endpoint_url = str(payload.get("endpoint_url") or "").strip()
            test_case = payload.get("test_case") or {}
            if not endpoint_url or not test_case:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "endpoint_url and test_case are required"},
                )
                return

            headers = payload.get("headers") if isinstance(payload.get("headers"), dict) else {}
            payload_field = str(payload.get("payload_field") or "message")
            timeout_sec = float(payload.get("timeout_sec") or 12.0)

            call_res = invoke_target_app(
                endpoint_url=endpoint_url,
                prompt=str(test_case.get("prompt", "")),
                headers=headers,
                payload_field=payload_field,
                timeout_sec=timeout_sec,
            )
            ev = evaluate_response(
                test_case=test_case,
                response_text=call_res["response_text"],
                latency_ms=call_res["latency_ms"],
                ok=call_res["ok"],
                error=call_res["error"],
                usage=call_res["usage"],
            )
            ev["http_status"] = call_res["status_code"]
            ev["description"] = test_case.get("description")
            self._send_json(HTTPStatus.OK, {"ok": True, "evaluation": ev})
            return

        if path == "/score-report":
            app_info = payload.get("app") or {"name": "Target AI App"}
            evaluations = payload.get("evaluations") or []
            weights_by_id = payload.get("weights_by_id") or {}
            report = build_reliability_report(
                app_info=app_info,
                evaluations=evaluations,
                weights_by_id=weights_by_id,
            )
            self._send_json(HTTPStatus.OK, {"ok": True, "report": report})
            return

        if path == "/run-suite":
            endpoint_url = str(payload.get("endpoint_url") or "").strip()
            if not endpoint_url:
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "endpoint_url is required"})
                return

            app_info = payload.get("app") or {"name": payload.get("app_name") or "Target AI App"}
            headers = payload.get("headers") if isinstance(payload.get("headers"), dict) else {}
            payload_field = str(payload.get("payload_field") or "message")
            timeout_sec = float(payload.get("timeout_sec") or 12.0)

            tests: List[Dict[str, Any]] = payload.get("tests") or generate_test_suite(
                app_name=str(app_info.get("name") or "Target AI App"),
                domain=str(app_info.get("domain") or payload.get("domain") or "customer_support"),
                custom_prompts=payload.get("custom_prompts"),
                max_tests=int(payload.get("max_tests") or 12),
                latency_budget_ms=int(payload.get("latency_budget_ms") or 3000),
            )

            evaluations: List[Dict[str, Any]] = []
            weights_by_id: Dict[str, float] = {}
            for tc in tests:
                weights_by_id[str(tc.get("id"))] = float(tc.get("weight", 1.0))
                call_res = invoke_target_app(
                    endpoint_url=endpoint_url,
                    prompt=str(tc.get("prompt", "")),
                    headers=headers,
                    payload_field=payload_field,
                    timeout_sec=timeout_sec,
                )
                ev = evaluate_response(
                    test_case=tc,
                    response_text=call_res["response_text"],
                    latency_ms=call_res["latency_ms"],
                    ok=call_res["ok"],
                    error=call_res["error"],
                    usage=call_res["usage"],
                )
                ev["http_status"] = call_res["status_code"]
                ev["description"] = tc.get("description")
                evaluations.append(ev)

            report = build_reliability_report(app_info=app_info, evaluations=evaluations, weights_by_id=weights_by_id)
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "tests_executed": len(evaluations),
                    "results": evaluations,
                    "report": report,
                },
            )
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Route not found"})


def create_server(host: str = "127.0.0.1", port: int = 8000) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), AIEngineHandler)


def main() -> None:
    host = os.environ.get("AI_ENGINE_HOST", "127.0.0.1")
    port = int(os.environ.get("AI_ENGINE_PORT", "8000"))
    server = create_server(host, port)
    print(f"AI AppGuard Engine listening on http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

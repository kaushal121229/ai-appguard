const DEFAULT_AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://127.0.0.1:8000';

class AIEngineClient {
  constructor(baseUrl = DEFAULT_AI_ENGINE_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async _request(path, { method = 'GET', body = null, timeoutMs = 45000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`AI Engine returned non-JSON response (HTTP ${res.status}): ${text.slice(0, 200)}`);
      }

      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `AI Engine request failed with HTTP ${res.status}`);
      }
      return data;
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error(`AI Engine request to ${path} timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async health() {
    return this._request('/health', { method: 'GET', timeoutMs: 4000 });
  }

  async generateTests(payload) {
    return this._request('/generate-tests', { method: 'POST', body: payload, timeoutMs: 10000 });
  }

  async runSuite(payload) {
    return this._request('/run-suite', { method: 'POST', body: payload, timeoutMs: 60000 });
  }

  async runCase(payload) {
    return this._request('/run-case', { method: 'POST', body: payload, timeoutMs: 20000 });
  }

  async scoreReport(payload) {
    return this._request('/score-report', { method: 'POST', body: payload, timeoutMs: 15000 });
  }
}

module.exports = { AIEngineClient, DEFAULT_AI_ENGINE_URL };

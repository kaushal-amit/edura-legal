// Shared helpers for the Edura k6 scripts.
import http from 'k6/http';
import { fail } from 'k6';

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';
export const API = `${BASE_URL}/api`;
export const EMAIL = __ENV.EDURA_EMAIL || '';
export const PASSWORD = __ENV.EDURA_PASSWORD || '';

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };

/**
 * Signs in once per VU. The session cookie lands in k6's cookie jar and is sent on every later request of that VU.
 * The account must exist; create it once with the web app or POST /api/auth/signup.
 */
export function login() {
  if (!EMAIL || !PASSWORD) fail('set EDURA_EMAIL and EDURA_PASSWORD (k6 -e EDURA_EMAIL=... -e EDURA_PASSWORD=...)');
  const res = http.post(`${API}/auth/login`, JSON.stringify({ email: EMAIL, password: PASSWORD }), {
    headers: JSON_HEADERS,
    tags: { name: 'login' },
  });
  if (res.status !== 200) fail(`login failed with HTTP ${res.status}`);
  return res.json();
}

export function postJson(path, body, name, params = {}) {
  return http.post(`${API}${path}`, JSON.stringify(body), {
    headers: JSON_HEADERS,
    tags: { name },
    ...params,
  });
}

export function getJson(path, name, params = {}) {
  return http.get(`${API}${path}`, { headers: { Accept: 'application/json' }, tags: { name }, ...params });
}

/** Thresholds shared by every scenario. Scenario files add their own latency limits on top. */
export const COMMON_THRESHOLDS = {
  http_req_failed: ['rate<0.01'],
  checks: ['rate>0.99'],
};

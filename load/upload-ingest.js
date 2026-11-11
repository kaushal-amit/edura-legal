// Upload and ingest load: each iteration uploads one document to a project, then polls the file until ingestion reports
// `ready` (or `failed`). Measures upload latency and time from upload to ready, which is the number users feel.
//
//   k6 run -e BASE_URL=... -e EDURA_EMAIL=... -e EDURA_PASSWORD=... -e PROJECT_ID=<uuid> load/upload-ingest.js
//
// PROJECT_ID is optional: without it, each VU creates its own project on first use.
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';
import { API, COMMON_THRESHOLDS, getJson, login, postJson } from './lib/common.js';

const sample = open('./fixtures/sample-contract.txt', 'b');

const uploadLatency = new Trend('upload_ms', true);
const readyLatency = new Trend('ingest_ready_ms', true);
const ingestFailed = new Counter('ingest_failed');

export const options = {
  scenarios: {
    ingest: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '2m', target: Number(__ENV.VUS || 5) },
        { duration: __ENV.HOLD || '5m', target: Number(__ENV.VUS || 5) },
        { duration: '1m', target: 0 },
      ],
      exec: 'ingest',
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    ...COMMON_THRESHOLDS,
    'http_req_duration{name:upload}': ['p(95)<3000'],
    ingest_ready_ms: ['p(95)<120000'],
    ingest_failed: ['count<5'],
  },
};

let loggedIn = false;
let projectId = __ENV.PROJECT_ID || null;

export function ingest() {
  if (!loggedIn) {
    login();
    loggedIn = true;
  }
  if (!projectId) {
    const res = postJson('/projects', { name: `k6 ingest ${__VU}-${Date.now()}` }, 'project_create');
    if (res.status !== 201 && res.status !== 200) fail(`project create failed: HTTP ${res.status}`);
    projectId = res.json('id');
  }

  const name = `load-${__VU}-${__ITER}-${Date.now()}.txt`;
  const started = Date.now();
  const up = http.post(`${API}/projects/${projectId}/files`, {
    files: http.file(sample, name, 'text/plain'),
  }, { tags: { name: 'upload' }, timeout: '60s' });
  uploadLatency.add(Date.now() - started);
  if (!check(up, { 'upload accepted': (r) => r.status === 200 || r.status === 201 })) {
    sleep(2);
    return;
  }
  const fileId = up.json('0.id');
  if (!fileId) return;

  // Poll the file row until it is ready. Each poll is cheap; the wait is what we are measuring.
  const deadline = Date.now() + 180_000;
  let status = 'uploaded';
  while (Date.now() < deadline && status !== 'ready' && status !== 'failed') {
    sleep(2);
    const res = getJson(`/files/${fileId}`, 'file_status');
    status = res.status === 200 ? res.json('status') : 'unknown';
  }
  if (status === 'ready') {
    readyLatency.add(Date.now() - started);
  } else {
    ingestFailed.add(1);
  }
}

// Review grid load: setup() uploads a few documents to one project and waits until they are ready. Each iteration
// creates a grid over those files with two classification-style columns, starts the run, and polls until no cell is
// pending or running. Measures the time from run start to a finished grid.
//
//   k6 run -e BASE_URL=... -e EDURA_EMAIL=... -e EDURA_PASSWORD=... -e RATE=2 -e DURATION=15m load/grids.js
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Trend } from 'k6/metrics';
import { API, COMMON_THRESHOLDS, getJson, login, postJson } from './lib/common.js';

const RATE = Number(__ENV.RATE || 2);
const DURATION = __ENV.DURATION || '15m';
const DOCS = Number(__ENV.DOCS || 3);
const sample = open('./fixtures/sample-contract.txt', 'b');

const gridRun = new Trend('grid_run_ms', true);
const gridStart = new Trend('grid_start_ms', true);

export const options = {
  scenarios: {
    grids: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1m',
      duration: DURATION,
      preAllocatedVUs: Number(__ENV.VUS || 4),
      maxVUs: Number(__ENV.MAX_VUS || 20),
      exec: 'grid',
    },
  },
  thresholds: {
    ...COMMON_THRESHOLDS,
    'http_req_duration{name:grid_create}': ['p(95)<1000'],
    'http_req_duration{name:grid_run}': ['p(95)<1000'],
    grid_start_ms: ['p(95)<1000'],
    grid_run_ms: ['p(95)<900000'],
  },
};

/** One project with DOCS ready files, shared by every iteration. Set PROJECT_ID to reuse an existing one. */
export function setup() {
  login();
  if (__ENV.PROJECT_ID) return { projectId: __ENV.PROJECT_ID };
  const project = postJson('/projects', { name: `k6 grids ${Date.now()}` }, 'project_create');
  if (project.status !== 201 && project.status !== 200) fail(`project create failed: HTTP ${project.status}`);
  const projectId = project.json('id');

  const files = [];
  for (let i = 0; i < DOCS; i++) {
    const up = http.post(`${API}/projects/${projectId}/files`, {
      files: http.file(sample, `grid-doc-${i}-${Date.now()}.txt`, 'text/plain'),
    }, { tags: { name: 'upload' }, timeout: '60s' });
    if (up.status === 200 || up.status === 201) files.push(up.json('0.id'));
  }
  // Wait for ingestion so the grid has something to read.
  const deadline = Date.now() + 300_000;
  let ready = 0;
  while (Date.now() < deadline && ready < files.length) {
    sleep(3);
    ready = files.filter((id) => getJson(`/files/${id}`, 'file_status').json('status') === 'ready').length;
  }
  if (ready === 0) fail('no documents became ready in setup()');
  return { projectId };
}

let loggedIn = false;

export function grid(data) {
  if (!loggedIn) {
    login();
    loggedIn = true;
  }
  const created = postJson('/grids', {
    projectId: data.projectId,
    name: `k6 grid ${__VU}-${__ITER}`,
    columns: [
      { title: 'Governing law', prompt: 'Which law governs the agreement?', type: 'text' },
      { title: 'Notice period', prompt: 'How much notice is required to terminate?', type: 'text' },
    ],
  }, 'grid_create');
  if (!check(created, { 'grid created': (r) => r.status === 201 || r.status === 200 })) return;
  const gridId = created.json('id');

  const started = Date.now();
  const run = postJson(`/grids/${gridId}/run`, {}, 'grid_run');
  gridStart.add(Date.now() - started);
  check(run, { 'run accepted': (r) => r.status === 202 || r.status === 200 });

  // A cell is finished when none is pending or running.
  const deadline = Date.now() + 900_000;
  let unfinished = true;
  while (Date.now() < deadline && unfinished) {
    sleep(5);
    const res = getJson(`/grids/${gridId}`, 'grid_poll');
    if (res.status !== 200) continue;
    const cells = res.json('cells') || [];
    unfinished = cells.some((c) => c.status === 'pending' || c.status === 'running');
  }
  gridRun.add(Date.now() - started);
}

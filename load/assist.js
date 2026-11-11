// Assist load: each iteration opens a thread and asks one question. The answer streams as SSE, and k6 reads it to the
// end, so the latency measured here is the full answer including model time.
//
//   k6 run -e BASE_URL=https://app.example.com -e EDURA_EMAIL=... -e EDURA_PASSWORD=... \
//     -e RATE=6 -e DURATION=10m load/assist.js
//
// RATE is iterations per minute (default 6). Set a model-backed run only in an environment you are allowed to load.
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';
import { COMMON_THRESHOLDS, login, postJson } from './lib/common.js';

const RATE = Number(__ENV.RATE || 6);
const DURATION = __ENV.DURATION || '10m';

const askLatency = new Trend('assist_answer_ms', true);

const QUESTIONS = [
  'What is the notice period for termination in the sample agreement?',
  'Which law governs the agreement, and how is liability capped?',
  'Summarise the confidentiality obligations and how long they last.',
];

export const options = {
  scenarios: {
    assist: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1m',
      duration: DURATION,
      preAllocatedVUs: Number(__ENV.VUS || 10),
      maxVUs: Number(__ENV.MAX_VUS || 60),
      exec: 'assist',
    },
  },
  thresholds: {
    ...COMMON_THRESHOLDS,
    // Thread creation is database work only and should stay fast.
    'http_req_duration{name:thread_create}': ['p(95)<500'],
    // Full answers include model time, so the limit is generous. Tighten it once the baseline is known.
    'http_req_duration{name:assist_send}': ['p(95)<90000'],
    assist_answer_ms: ['p(95)<90000'],
  },
};

let loggedIn = false;

export function assist() {
  if (!loggedIn) {
    login();
    loggedIn = true;
  }

  const thread = postJson('/threads', { title: 'k6 load' }, 'thread_create');
  check(thread, { 'thread created': (r) => r.status === 201 || r.status === 200 });
  const threadId = thread.json('id');
  if (!threadId) return;

  const question = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)];
  const started = Date.now();
  const answer = postJson(`/threads/${threadId}/messages`, { content: question, mode: 'answer' }, 'assist_send', {
    timeout: '180s',
  });
  askLatency.add(Date.now() - started);
  check(answer, {
    'answer streamed': (r) => r.status === 200,
    'answer has events': (r) => r.body && r.body.length > 0,
  });

  // Think time between questions, as a reviewer would have.
  sleep(1 + Math.random() * 3);
}

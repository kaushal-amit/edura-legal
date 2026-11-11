# Load tests (k6)

Three scenarios, each with thresholds that fail the run when broken:

| Script | What it does | Main thresholds |
|---|---|---|
| `assist.js` | Opens a thread and asks a question (SSE answer read to the end) at a fixed rate | `http_req_failed < 1%`, thread create p95 < 500 ms, answer p95 < 90 s |
| `upload-ingest.js` | Uploads a document and polls until ingestion is `ready`, ramping VUs | upload p95 < 3 s, ready p95 < 120 s, fewer than 5 failed ingests |
| `grids.js` | Creates a review grid over ready files, starts it and polls until no cell is pending | run accepted p95 < 1 s, grid completion p95 < 15 min |

They target a real stack. Nothing here starts services. Run them against a staging environment, or a local stack you
started yourself.

## Setup

1. Install k6 (https://grafana.com/docs/k6/latest/set-up/install-k6/). It is not a repo dependency.
2. Create one account in the target environment (sign up in the web app, or `POST /api/auth/signup`). Use a dedicated
   load-test workspace. Do not reuse a personal account.
3. Pass the credentials through the environment. Never commit them.

## Run

```bash
# Assist: 6 questions a minute for 10 minutes
k6 run -e BASE_URL=https://staging.example.com -e EDURA_EMAIL=loadtest@example.com \
  -e EDURA_PASSWORD="$EDURA_LOAD_PASSWORD" -e RATE=6 -e DURATION=10m load/assist.js

# Upload and ingest: ramp to 5 VUs, hold 5 minutes
k6 run -e BASE_URL=... -e EDURA_EMAIL=... -e EDURA_PASSWORD=... -e VUS=5 -e HOLD=5m load/upload-ingest.js

# Grids: 2 runs a minute over 3 documents for 15 minutes
k6 run -e BASE_URL=... -e EDURA_EMAIL=... -e EDURA_PASSWORD=... -e RATE=2 -e DOCS=3 -e DURATION=15m load/grids.js
```

Add `-e PROJECT_ID=<uuid>` to reuse an existing project. Add `--out json=results.json` to keep raw data.

## Cost and side effects

- `assist.js` and `grids.js` call the model, which costs money at the rate you set. Estimate first:
  `RATE x DURATION` answers, each about the cost of one normal question. Get approval from the workspace owner before a
  run against a shared environment.
- Every run leaves projects, threads and grids behind. Clean up the load-test workspace afterwards.
- Start small (RATE=1, VUS=1), then raise the rate while watching the API and worker dashboards (`/api/metrics`,
  queue gauges in `edura_queue_jobs`).

## Interpreting results

- A failed threshold exits non-zero, which is what CI should check.
- Compare `http_req_duration{name:assist_send}` against the model latency, which is in the answer's own timing.
  A slow answer with fast queues points at the model. A growing `edura_queue_jobs{state="waiting"}` points at worker
  capacity.
- SSE caveat: k6 reads the whole response, so the answer latency is the time to the last event. Time to first event
  needs a dedicated probe.

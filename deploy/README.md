# Deployment

Images are built from the pruned workspace (`turbo prune`), so each one contains only what its service needs.

| Image | Dockerfile | Build args (see the Dockerfile header) |
|---|---|---|
| `edura-api` | `docker/Dockerfile.node` | `APP=@edura/api APP_DIR=apps/api PRELOAD=apps/api/dist/instrumentation.js` |
| `edura-worker` | `docker/Dockerfile.node` | `APP=@edura/worker APP_DIR=apps/worker PRELOAD=apps/worker/dist/instrumentation.js` |
| `edura-collab` | `docker/Dockerfile.node` | `APP=@edura/collab APP_DIR=apps/collab PRELOAD=` |
| `edura-web` | `docker/Dockerfile.web` | `API_URL` (build time: the internal API address) |

Each container runs `node --import <PRELOAD> <APP_DIR>/dist/main.js`. Migrations are a separate step:
`node packages/db/dist/migrate.js` from the API image.

## Build (from the repository root)

```bash
docker build -f deploy/docker/Dockerfile.node -t edura-api:local . \
  --build-arg APP=@edura/api --build-arg APP_DIR=apps/api \
  --build-arg PRELOAD=apps/api/dist/instrumentation.js --build-arg HEALTH_URL=http://127.0.0.1:4000/api/health/live

docker build -f deploy/docker/Dockerfile.web -t edura-web:local . --build-arg API_URL=http://api:4000
```

The web image needs `output: 'standalone'` and `outputFileTracingRoot` (repository root) in `apps/web/next.config.ts`.

## Single host: docker compose

```bash
cp deploy/env.prod.example deploy/env.prod    # then fill in secrets; never commit this file
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/env.prod build
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/env.prod up -d
```

`migrate` runs first. Only the web app is published (port `WEB_PORT`, default 3000).

## Kubernetes: Helm

Prerequisites in the cluster: External Secrets Operator (`ClusterSecretStore`), KEDA, and optionally the Prometheus
Operator and an ingress controller.

```bash
helm lint deploy/helm/edura --strict
helm upgrade --install edura deploy/helm/edura -n edura --create-namespace -f values.production.yaml \
  --set global.imageRegistry=ghcr.io/<owner> --set global.imageTag=0.1.0
```

What the chart creates:

- Deployments with startup, readiness and liveness probes: API (`/api/health/live|ready`), web, worker
  (`/live|ready` on port 9464) and collab (`/health`).
- Services, an HPA for the API and web, PodDisruptionBudgets when there are two or more replicas.
- A KEDA `ScaledObject` for the worker. It scales on `edura_queue_jobs` (waiting + active + delayed) read from
  Prometheus. Every worker pod reports the same Redis-wide counts, so the query takes `max` per queue before the sum.
- A migration Job, a pre-install / pre-upgrade hook that runs before the new pods roll out.
- An `ExternalSecret` that writes the `edura-secrets` Secret from a remote secret (`externalSecret.remoteKey`).
- An optional Ingress (`/api` and `/collab` go straight to their services, everything else to web) and optional
  ServiceMonitors.

Set `web` build-time `API_URL` to the in-cluster API address (`http://<release>-edura-api:4000`). It is baked into the
web image at build time, so pass the same value to the image build.

## Observability

Tracing is off until `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Then the API, worker and web send spans over OTLP/HTTP.
Metrics are always on:

- API: `GET /api/metrics` (set `METRICS_TOKEN` to require a bearer token).
- Worker: `GET :9464/metrics` (`WORKER_HEALTH_PORT`).

Model token and cost counters need prices in `EDURA_MODEL_PRICING_JSON`. No prices are built in.

## Validation status

This repository's build environment has no Docker build, helm or actionlint. The Dockerfiles, compose file and chart
were checked statically (YAML parse, template block balance). Run `helm lint` and `docker build` in CI or on a machine
with the disk space, then fix anything they report.

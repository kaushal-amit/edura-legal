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

`migrate` runs first. Only the `proxy` service (Caddy, `docker/Caddyfile`) is published, on ports 80 and 443. It
routes `/api/` to the API, `/collab/` to the collaboration WebSocket and everything else to the web app, the same
routes as the EC2 Nginx site.

- **HTTPS:** set `EDURA_SITE_ADDRESS` to your domain. Caddy gets and renews a Let's Encrypt certificate (the DNS record
  must point at the host, ports 80 and 443 open). Keep the `caddydata` volume so certificates survive rebuilds.
- **Behind a load balancer** that terminates TLS: `EDURA_SITE_ADDRESS=:80` and forward to port 80.
- **Settings that must match the domain:** `WEB_ORIGIN`, `API_PUBLIC_URL`, `MCP_PUBLIC_URL` and
  `COLLAB_PUBLIC_URL=wss://<domain>/collab/`.
- **Email:** fill in the SMTP block. Without it, email is only logged and new users cannot verify their address.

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

- **Docker images and compose:** built and run end to end (migrate, health, sign-up, upload, worker ingest, a question
  thread), then again through the Caddy proxy (`/api/`, the `/collab/` WebSocket and the web app).
- **Helm chart:** checked statically only (YAML parse, template block balance). Run `helm lint` and a test install on
  a cluster before relying on it.

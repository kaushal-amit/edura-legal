#!/usr/bin/env bash
# Build and (re)deploy Edura on the EC2 instance. Run from the repository root:
#
#   bash deploy/ec2/deploy.sh --first-run    # first time: start Postgres + Redis, build, migrate, start PM2
#   bash deploy/ec2/deploy.sh                # each release: pull, build, migrate, reload PM2
#   bash deploy/ec2/deploy.sh --no-pull      # rebuild the current checkout
#
# Order matters: migrations run BEFORE the new code is reloaded, so the database is ready for it.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
ENV_FILE="deploy/ec2/.env"
COMPOSE=(docker compose -f deploy/ec2/docker-compose.data.yml --env-file "$ENV_FILE")
FIRST=0; PULL=1
for a in "$@"; do
  case "$a" in
    --first-run) FIRST=1 ;;
    --no-pull) PULL=0 ;;
    *) echo "Unknown option: $a"; exit 2 ;;
  esac
done

[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE — copy deploy/ec2/env.example and fill it in."; exit 1; }
[ "$(stat -c %a "$ENV_FILE")" = "600" ] || { echo "Fixing permissions on $ENV_FILE (600)"; chmod 600 "$ENV_FILE"; }
set -a; . "$ENV_FILE"; set +a
export NODE_ENV=production
# The model credential: ANTHROPIC_API_KEY, or with LLM_PROVIDER=bedrock an AWS region (credentials come from the instance role).
if [ "$(echo "${LLM_PROVIDER:-anthropic}" | tr "[:upper:]" "[:lower:]")" = "bedrock" ]; then MODEL_VARS="BEDROCK_REGION"; else MODEL_VARS="ANTHROPIC_API_KEY"; fi
for v in DATABASE_URL REDIS_URL SESSION_SECRET MASTER_KEY_HEX WEB_ORIGIN $MODEL_VARS; do
  [ -n "${!v:-}" ] || { echo "$v is empty in $ENV_FILE"; exit 1; }
done
if [ -n "${EDURA_DEV_EXPOSE_VERIFICATION:-}" ] || [ "${CONNECTORS_ALLOW_LOCALHOST:-}" = "true" ]; then
  echo "Refusing to deploy: development-only settings are set in $ENV_FILE"; exit 1
fi

step() { printf '\n==> %s\n' "$*"; }

if [ "$PULL" = "1" ] && [ -d .git ]; then
  step "Pull latest code"
  git pull --ff-only
fi

step "Data services (Postgres + Redis)"
"${COMPOSE[@]}" up -d
for i in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T postgres pg_isready -U "${POSTGRES_USER:-edura}" >/dev/null 2>&1; then break; fi
  sleep 2
  [ "$i" = "60" ] && { echo "Postgres did not become ready"; exit 1; }
done

step "Install dependencies"
pnpm install --frozen-lockfile

step "Build (backend packages, then the web app)"
export NODE_OPTIONS="--max-old-space-size=6144"
# API_URL is read at web build time for the Next.js /api rewrite (Nginx routes /api directly in production).
API_URL="http://127.0.0.1:${API_PORT:-4000}" pnpm build
unset NODE_OPTIONS

step "Database migrations"
pnpm db:migrate

step "Start or reload the services (PM2)"
if [ "$FIRST" = "1" ] || ! pm2 describe edura-api >/dev/null 2>&1; then
  pm2 start deploy/ec2/ecosystem.config.cjs
  pm2 save
  echo "Run the command PM2 prints next, once, so the services start on boot:"
  pm2 startup systemd -u "$USER" --hp "$HOME" | tail -1
else
  pm2 reload deploy/ec2/ecosystem.config.cjs --update-env
  pm2 save
fi

step "Health checks"
ok=1
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${API_PORT:-4000}/api/health/ready" >/dev/null 2>&1; then break; fi
  sleep 2; [ "$i" = "30" ] && ok=0
done
[ "$ok" = "1" ] && echo "API: ready" || { echo "API: NOT ready — pm2 logs edura-api"; exit 1; }
curl -fsS -o /dev/null "http://127.0.0.1:3000/login" && echo "Web: ok" || echo "Web: not answering yet — pm2 logs edura-web"
curl -fsS -o /dev/null "http://127.0.0.1:${WORKER_HEALTH_PORT:-9464}/ready" 2>/dev/null && echo "Worker: ok" || echo "Worker: check pm2 logs edura-worker"
pm2 status
echo
echo "Deployed. Public status page: ${WEB_ORIGIN}/status"

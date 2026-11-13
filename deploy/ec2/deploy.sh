#!/usr/bin/env bash
# Build and (re)deploy Edura on the EC2 instance. Run from the repository root:
#
#   bash deploy/ec2/deploy.sh --first-run    # first time: start Postgres + Redis, build, migrate, start PM2
#   bash deploy/ec2/deploy.sh                # each release: pull, build, migrate, reload PM2
#   bash deploy/ec2/deploy.sh --no-pull      # rebuild the current checkout
#   --skip-resource-check                    # run even when memory or disk space is below the minimum
#
# Order matters: migrations run BEFORE the new code is reloaded, so the database is ready for it.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
ENV_FILE="deploy/ec2/.env"
COMPOSE=(docker compose -f deploy/ec2/docker-compose.data.yml --env-file "$ENV_FILE")
FIRST=0; PULL=1; CHECK_RESOURCES=1
for a in "$@"; do
  case "$a" in
    --first-run) FIRST=1 ;;
    --no-pull) PULL=0 ;;
    --skip-resource-check) CHECK_RESOURCES=0 ;;
    *) echo "Unknown option: $a"; exit 2 ;;
  esac
done

# Memory and disk space, before anything is installed or built. The web build alone uses up to 6 GB of memory;
# dependencies, build output and the Docker images take well over 10 GB of disk on the first run.
gib() { awk -v k="$1" 'BEGIN { printf "%.1f", k / 1048576 }'; }   # KiB → GiB, one decimal
check_resources() {
  local mem_kb swap_kb need_gb seen="" d line avail mount problems=0
  mem_kb=$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo)
  swap_kb=$(awk '/^SwapTotal:/ { print $2 }' /proc/meminfo)
  echo "Memory: $(gib "$mem_kb") GiB, swap: $(gib "$swap_kb") GiB"
  if [ "$mem_kb" -lt $((7 * 1048576)) ]; then
    echo "  Too little memory: the build needs 16 GB (8 GB at the very least). Change the instance type to t3.xlarge."
    problems=1
  elif [ "$mem_kb" -lt $((14 * 1048576)) ]; then
    echo "  Warning: under 16 GB. The build will lean on swap and may run out of memory; t3.xlarge is recommended."
  fi
  [ "$swap_kb" -gt 0 ] || echo "  Warning: no swap. deploy/ec2/setup-instance.sh adds a 4 GB swap file."

  need_gb=5; [ "$FIRST" = "1" ] && need_gb=15
  for d in "$ROOT" "$HOME" /var/lib/docker; do
    [ -e "$d" ] || continue
    line=$(df -Pk "$d" 2>/dev/null | awk 'NR == 2 { print $4, $6 }') || continue
    [ -n "$line" ] || continue
    avail=${line%% *}; mount=${line#* }
    case " $seen " in *" $mount "*) continue ;; esac
    seen="$seen $mount"
    echo "Disk free on $mount: $(gib "$avail") GiB"
    if [ "$avail" -lt $((need_gb * 1048576)) ]; then
      echo "  Too little disk space: $( [ "$FIRST" = "1" ] && echo "the first deploy" || echo "a release" ) needs ${need_gb} GB free. Grow the EBS volume (100 GB recommended)."
      problems=1
    fi
  done

  if [ "$problems" = "1" ]; then
    echo
    echo "Stopping before anything is installed or built. How to resize: \"Server too small\" in deploy/ec2/README.md."
    echo "To run anyway, add --skip-resource-check."
    exit 1
  fi
}
if [ "$CHECK_RESOURCES" = "1" ]; then
  printf '==> %s\n' "Memory and disk space"
  check_resources
fi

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

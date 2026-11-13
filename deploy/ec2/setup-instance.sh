#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 or 26.04 EC2 instance for Edura (run as the default "ubuntu" user, with sudo).
#
#   git clone <your repo> ~/edura && cd ~/edura && bash deploy/ec2/setup-instance.sh
#
# Installs: Docker (for Postgres + Redis), Node.js 24 + npm + pnpm, PM2, Nginx, Certbot, a PostgreSQL 16+ client
# (backups), the AWS CLI (backup upload) and a 4 GB swap file. Safe to re-run.
set -euo pipefail

PNPM_VERSION=11.0.8   # keep in step with "packageManager" in package.json

if [ "$(id -u)" = "0" ]; then echo "Run as a normal user with sudo, not root."; exit 1; fi
. /etc/os-release
case "${VERSION_ID:-}" in
  24.04|26.04) ;;
  *) echo "Warning: tested on Ubuntu 24.04 and 26.04 (this is ${PRETTY_NAME:-unknown})." ;;
esac

echo "==> System packages"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
sudo apt-get install -y ca-certificates curl gnupg git unzip nginx certbot python3-certbot-nginx docker.io docker-compose-v2 ufw

echo "==> Docker"
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"

echo "==> Node.js 24, npm and pnpm"
# pnpm is installed with npm, not corepack: corepack is missing from some Node.js packages (and from newer Node.js
# releases), and `sudo corepack` cannot see a per-user Node.js (nvm, fnm) at all.
if ! command -v node >/dev/null || ! node -v | grep -q '^v24'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
command -v npm >/dev/null || sudo apt-get install -y npm
# Global installs: as this user when npm's global folder is theirs (nvm, fnm), otherwise with sudo (system Node.js).
npm_global() {
  if [ -w "$(npm prefix -g)" ]; then npm install -g "$@"; else sudo env "PATH=$PATH" npm install -g "$@"; fi
}
if ! command -v pnpm >/dev/null || [ "$(pnpm --version 2>/dev/null)" != "$PNPM_VERSION" ]; then
  npm_global "pnpm@${PNPM_VERSION}"
fi
echo "node $(node -v) ($(command -v node)), npm $(npm -v), pnpm $(pnpm --version)"

echo "==> PM2"
npm_global pm2@latest
pm2 install pm2-logrotate >/dev/null 2>&1 || true
pm2 set pm2-logrotate:max_size 50M >/dev/null 2>&1 || true
pm2 set pm2-logrotate:retain 14 >/dev/null 2>&1 || true

echo "==> PostgreSQL 16+ client (pg_dump for backups)"
pg_dump_ok() { command -v pg_dump >/dev/null && pg_dump --version 2>/dev/null | grep -qE ' (1[6-9]|[2-9][0-9])\.'; }
# Ubuntu's own client is new enough on 24.04 and 26.04 (a newer pg_dump can dump the Postgres 16 server); the
# PostgreSQL apt repository is only the fallback.
pg_dump_ok || sudo apt-get install -y postgresql-client || true
if ! pg_dump_ok; then
  sudo install -d /usr/share/postgresql-common/pgdg
  sudo curl -fsSo /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
  sudo apt-get update -y && sudo apt-get install -y postgresql-client-16
fi

echo "==> AWS CLI v2 (backup uploads to S3)"
if ! command -v aws >/dev/null; then
  tmp="$(mktemp -d)"; curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip" -o "$tmp/awscliv2.zip"
  unzip -q "$tmp/awscliv2.zip" -d "$tmp" && sudo "$tmp/aws/install" --update && rm -rf "$tmp"
fi

echo "==> Swap (4 GB) — keeps the web build and OCR from running out of memory"
if ! swapon --show | grep -q '/swapfile'; then
  sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo "==> Firewall (defence in depth; the security group is the main control)"
sudo ufw allow OpenSSH >/dev/null && sudo ufw allow 'Nginx Full' >/dev/null && sudo ufw --force enable >/dev/null

echo "==> Backup folder"
sudo install -d -o "$USER" -g "$USER" /var/backups/edura

cat <<'NEXT'

Setup done. Log out and back in (so the docker group applies), then:
  1. cp deploy/ec2/env.example deploy/ec2/.env && chmod 600 deploy/ec2/.env   # fill in every value
  2. bash deploy/ec2/deploy.sh --first-run                                    # data services, build, migrate, PM2
  3. Nginx + HTTPS: see deploy/ec2/README.md (step 6)
NEXT

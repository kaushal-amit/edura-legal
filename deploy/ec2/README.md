# Edura on a single EC2 instance (Docker + PM2 + S3 + SES)

A simple production setup for a pilot or a small firm:

| Piece | How it runs |
|---|---|
| Postgres 16 + pgvector, Redis 7 | Docker (`docker-compose.data.yml`), on `127.0.0.1` only |
| API, worker, collaboration server, web app | PM2 (`ecosystem.config.cjs`), on `127.0.0.1` |
| HTTPS, routing | Nginx (`nginx-edura.conf`) + Let's Encrypt (certbot) |
| Uploaded files | Amazon S3 (instance IAM role, no access keys) |
| Email | Amazon SES over SMTP |
| Backups | nightly `pg_dump` to a separate S3 bucket (`backup.sh`) + EBS snapshots |

One machine means no failover. To grow, move Postgres to RDS and Redis to ElastiCache (only `DATABASE_URL` and `REDIS_URL` change), then move the services to ECS.

## Files

| File | Purpose |
|---|---|
| `setup-instance.sh` | One-time instance setup: Docker, Node 24, pnpm, PM2, Nginx, Certbot, Postgres client, AWS CLI, swap, firewall |
| `env.example` | Every setting, documented. Copy to `.env` (chmod 600), never commit |
| `docker-compose.data.yml` | Postgres + Redis |
| `ecosystem.config.cjs` | PM2 processes for the four Node services |
| `nginx-edura.conf` | Nginx site: `/api/` → API, `/collab/` → WebSocket, rest → web |
| `deploy.sh` | Pull, build, migrate, start/reload, health checks |
| `backup.sh` | Nightly database backup to S3 |

## 1. AWS resources (console)

1. **EC2 instance:** Ubuntu Server 24.04 or 26.04 LTS, `t3.xlarge` or `m7i.xlarge` (4 vCPU, 16 GB RAM — smaller sizes run out of memory building the web app and running OCR), **gp3 EBS 100 GB**, an **Elastic IP**.
2. **Security group:** inbound **80** and **443** from anywhere; **22** from your IP only. Nothing else (Postgres, Redis and the Node ports are never exposed).
3. **S3 buckets** (same region as the instance), both with Block Public Access ON and default encryption ON:
   - `yourfirm-edura-files` — uploaded documents (turn on Versioning);
   - `yourfirm-edura-backups` — database dumps (add a lifecycle rule, e.g. expire after 90 days).
4. **IAM role for the instance** (attach it: EC2 → Actions → Security → Modify IAM role), with this policy:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": ["arn:aws:s3:::yourfirm-edura-files", "arn:aws:s3:::yourfirm-edura-backups"] },
       { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], "Resource": ["arn:aws:s3:::yourfirm-edura-files/*"] },
       { "Effect": "Allow", "Action": ["s3:PutObject"], "Resource": ["arn:aws:s3:::yourfirm-edura-backups/*"] }
     ]
   }
   ```
   To call Claude through **Amazon Bedrock** instead of an Anthropic API key, add model access to the same role (see [Amazon Bedrock](#amazon-bedrock) below).
5. **SES:** verify your domain (Easy DKIM, add the DNS records), request **production access** (leave the sandbox), then create **SMTP credentials** (SES → SMTP settings). Without this, sign-up verification and invitation emails never arrive.
6. **DNS (Route 53 or your provider):** an `A` record `app.yourfirm.com` → the Elastic IP.
7. **Secrets:** keep a copy of `MASTER_KEY_HEX` and `SESSION_SECRET` in AWS Secrets Manager or your password manager. Losing `MASTER_KEY_HEX` makes stored files unreadable.
8. **EBS snapshots:** EC2 → Lifecycle Manager → a daily snapshot policy for the instance volume (keep 7–14).

## 2. Set up the instance

```bash
ssh ubuntu@<elastic-ip>
git clone <your-repository-url> ~/edura
cd ~/edura
bash deploy/ec2/setup-instance.sh
exit     # log out and back in so the docker group applies
```

## 3. Configure

```bash
cd ~/edura
cp deploy/ec2/env.example deploy/ec2/.env
chmod 600 deploy/ec2/.env
nano deploy/ec2/.env
```

Fill in every value: your domain (four URLs), `POSTGRES_PASSWORD` (and the same password inside `DATABASE_URL`), `SESSION_SECRET`, `MASTER_KEY_HEX` and `METRICS_TOKEN` (`openssl rand -hex 32`), `S3_BUCKET` and `S3_REGION`, the SES SMTP settings and `EMAIL_FROM`, `ANTHROPIC_API_KEY` (or `LLM_PROVIDER=bedrock` and `BEDROCK_REGION`, see below), `BACKUP_S3_BUCKET`.

### Amazon Bedrock

Set `LLM_PROVIDER=bedrock` to call Claude through Amazon Bedrock with the instance IAM role. No Anthropic API key is needed, the mock model never runs, and `/api/health` reports `"llm": "bedrock"`. The API and worker refuse to start when `BEDROCK_REGION` (or `AWS_REGION`) is missing.

1. **Model access:** in the Bedrock console (Model access), enable the Claude models you will use, in the region you will call. Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5 have access criteria set by AWS; Opus 4.8, Opus 4.7 and Sonnet 5 are open to all Bedrock customers.
2. **Choose the endpoint** with `BEDROCK_API`:
   - `mantle` (default): Claude in Amazon Bedrock, the Messages API at `https://bedrock-mantle.<region>.api.aws/anthropic`. Model ids default to `anthropic.claude-opus-5-5` (deep), `anthropic.claude-sonnet-5-5` (standard) and `anthropic.claude-haiku-5-5` (fast); override them with `BEDROCK_MODEL_DEEP`, `BEDROCK_MODEL_STANDARD` and `BEDROCK_MODEL_FAST`.
   - `runtime`: the `bedrock-runtime` InvokeModel API, for inference profiles (`global.anthropic.…`, `us.anthropic.…`, `eu.anthropic.…`) or inference-profile ARNs. Set all three `BEDROCK_MODEL_*` values; there are no defaults.
3. **IAM:** add one statement to the instance role.

   For `BEDROCK_API=mantle`:
   ```json
   { "Effect": "Allow", "Action": ["bedrock-mantle:CreateInference"], "Resource": "*" }
   ```
   Narrow `Resource` to the model ARNs you use (see "Actions defined by Amazon Bedrock" in the AWS Service Authorization Reference).

   For `BEDROCK_API=runtime` (the inference profiles and the models they route to):
   ```json
   {
     "Effect": "Allow",
     "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:GetInferenceProfile"],
     "Resource": [
       "arn:aws:bedrock:*:<account-id>:inference-profile/*anthropic.claude-*",
       "arn:aws:bedrock:*::foundation-model/anthropic.claude-*"
     ]
   }
   ```
4. **Settings** in `deploy/ec2/.env`: `LLM_PROVIDER=bedrock`, `BEDROCK_REGION=us-east-1` (your region), optionally `BEDROCK_API` and `BEDROCK_MODEL_*`. Leave `ANTHROPIC_API_KEY` empty. Credentials come from the default AWS chain (here the instance role through the metadata service); do not put access keys in the file.

What differs on Bedrock:
- Streaming, tool use, structured outputs and prompt caching (explicit cache breakpoints) work as with the Anthropic API. Usage, credits and the insights cost panels are recorded the same way, but costs are estimates at Anthropic list prices: AWS bills Bedrock usage on its own price list (regional endpoints and inference profiles cost 10 percent more than global ones).
- Eval runs in batch mode judge live (Bedrock has no Message Batches API), at the standard price.
- Per-workspace model endpoints (`ANTHROPIC_BASE_URL_<REGION>`) are not used: every call goes to `BEDROCK_REGION`. For data residency, use a regional endpoint or a geographic inference profile.
- Models numbered below 4.7 (for example Haiku 4.5) are not supported: the SDK sends API version `2026-10-21`, which Bedrock accepts only for Claude 4.7 and later.

## 4. First deploy

```bash
bash deploy/ec2/deploy.sh --first-run
```

It starts Postgres and Redis, installs dependencies, builds everything, runs the database migrations, starts the four services under PM2 and checks their health. Run the `sudo env PATH=... pm2 startup ...` command it prints, once, so the services come back after a reboot.

## 5. Nginx and HTTPS

```bash
sudo cp deploy/ec2/nginx-edura.conf /etc/nginx/sites-available/edura
sudo sed -i 's/app.example.com/app.yourfirm.com/g' /etc/nginx/sites-available/edura
sudo ln -sf /etc/nginx/sites-available/edura /etc/nginx/sites-enabled/edura
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d app.yourfirm.com --redirect -m you@yourfirm.com --agree-tos
```

Certbot adds the HTTPS server block and renews the certificate automatically.

## 6. Backups

```bash
( crontab -l 2>/dev/null; echo "15 3 * * * cd $HOME/edura && bash deploy/ec2/backup.sh >> /var/backups/edura/backup.log 2>&1" ) | crontab -
bash deploy/ec2/backup.sh      # run once now to check it works
```

Rehearse a restore once: `scripts/backup/RESTORE-DRILL.md`.

## 7. First sign-in

Open `https://app.yourfirm.com`, choose **Get started**, sign up (you become the workspace owner) and confirm the verification email. Then in Settings: invite colleagues, review **Plan & billing**, and accept the preview and AI-service terms for the features you want (web search, dictation, MCP access, agent schedules and simulation are off until an admin turns them on).

## Every release

```bash
cd ~/edura && bash deploy/ec2/deploy.sh
```

## Day-to-day

| Task | Command |
|---|---|
| Service status | `pm2 status` |
| Logs | `pm2 logs edura-api` (or `edura-worker`, `edura-collab`, `edura-web`) |
| Restart one service | `pm2 restart edura-worker` |
| Data services | `docker compose -f deploy/ec2/docker-compose.data.yml --env-file deploy/ec2/.env ps` |
| Database shell | `docker compose -f deploy/ec2/docker-compose.data.yml --env-file deploy/ec2/.env exec postgres psql -U edura` |
| Health | `curl -s https://app.yourfirm.com/api/health` and the public page `/status` |
| OS updates | `sudo apt-get update && sudo apt-get upgrade -y`, then reboot in a quiet hour |

## Server too small

`deploy.sh` checks memory and disk space first and stops when the instance has less than 7 GiB of memory, or less
than 15 GB free (first run; 5 GB for a release). It warns under 14 GiB of memory. Resize without losing anything:

1. **Disk:** EC2 → Volumes → the instance's volume → Actions → Modify volume → 100 GiB, gp3. Wait until its state is
   "optimizing" or "completed" (a volume can be modified once every 6 hours).
2. **Memory:** EC2 → Instances → Instance state → Stop; Actions → Instance settings → Change instance type →
   `t3.xlarge`; Instance state → Start. Without an Elastic IP the public address changes.
3. **Check:** `free -h && df -h /` should show about 15 GiB of memory and the new disk size. Ubuntu grows the root
   partition at boot; if it did not, find it with `lsblk`, then `sudo growpart /dev/nvme0n1 1` and
   `sudo resize2fs /dev/nvme0n1p1` (ext4; use `xfs_growfs /` for XFS).

`--skip-resource-check` runs the deploy anyway, for instances where you know the limits do not apply.

## Notes

- Never set `EDURA_DEV_EXPOSE_VERIFICATION` or `CONNECTORS_ALLOW_LOCALHOST` on a server; `deploy.sh` refuses to run if they are set.
- The model provider is the Anthropic API (outbound HTTPS from the instance) by default, or Amazon Bedrock with `LLM_PROVIDER=bedrock` and the instance role (see [Amazon Bedrock](#amazon-bedrock)).
- The legal pages (`/legal/*`) and subprocessor list are templates: have them reviewed and completed before going live.

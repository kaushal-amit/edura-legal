/**
 * PM2 process file for Edura on a single EC2 instance.
 *
 *   pm2 start deploy/ec2/ecosystem.config.cjs      (first time)
 *   pm2 reload deploy/ec2/ecosystem.config.cjs     (after each deploy; zero-downtime for web and API)
 *   pm2 save && pm2 startup                         (start on boot)
 *
 * Every process reads its settings from deploy/ec2/.env (loaded below), so secrets live in one file that is
 * readable only by the deploy user (chmod 600). Paths are relative to the repository root, which is the cwd.
 */
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '../..');
const ENV_FILE = path.join(__dirname, '.env');

/** Minimal .env parser (KEY=VALUE, # comments, optional quotes) so PM2 needs no extra dependency. */
function loadEnv(file) {
  if (!fs.existsSync(file)) throw new Error(`Missing ${file}: copy deploy/ec2/env.example to deploy/ec2/.env and fill it in`);
  const env = {};
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    let value = line.slice(i + 1).trim();
    const hash = value.indexOf(' #');
    if (hash >= 0 && !value.startsWith('"') && !value.startsWith("'")) value = value.slice(0, hash).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[line.slice(0, i).trim()] = value;
  }
  return env;
}

const env = { ...loadEnv(ENV_FILE), NODE_ENV: 'production' };
const common = {
  cwd: ROOT,
  env,
  autorestart: true,
  max_restarts: 20,
  restart_delay: 3000,
  kill_timeout: 15000, // let in-flight requests and jobs finish on reload/stop
  time: true,
  merge_logs: true,
  log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
};

module.exports = {
  apps: [
    {
      ...common,
      name: 'edura-api',
      script: 'apps/api/dist/main.js',
      node_args: '--import ./apps/api/dist/instrumentation.js --max-old-space-size=2048',
      cwd: ROOT,
      // One process by default. API_INSTANCES=2+ runs PM2 cluster mode (Redis carries live updates and cache
      // invalidation between processes); raise it only after load testing on your instance size.
      exec_mode: Number(env.API_INSTANCES || 1) > 1 ? 'cluster' : 'fork',
      instances: Number(env.API_INSTANCES || 1),
      max_memory_restart: '2500M',
      wait_ready: false,
      listen_timeout: 30000,
    },
    {
      ...common,
      name: 'edura-worker',
      script: 'apps/worker/dist/main.js',
      node_args: '--import ./apps/worker/dist/instrumentation.js --max-old-space-size=3072',
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '3500M',
      kill_timeout: 60000, // let running jobs reach a checkpoint
    },
    {
      ...common,
      name: 'edura-collab',
      script: 'apps/collab/dist/main.js',
      node_args: '--max-old-space-size=1024',
      exec_mode: 'fork', // one process: WebSocket sessions for a document must meet in the same process
      instances: 1,
      max_memory_restart: '1200M',
    },
    {
      ...common,
      name: 'edura-web',
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3000 -H 127.0.0.1',
      cwd: path.join(ROOT, 'apps/web'),
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '1500M',
    },
  ],
};

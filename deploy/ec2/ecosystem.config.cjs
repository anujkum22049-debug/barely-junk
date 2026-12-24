const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const BACKEND_BUNDLE = path.join(REPO_ROOT, 'backend', 'dist-server', 'server.mjs');
const ROOT_BUNDLE = path.join(REPO_ROOT, 'dist-server', 'server.mjs');
const USE_BACKEND_DIR = !fs.existsSync(ROOT_BUNDLE) && fs.existsSync(BACKEND_BUNDLE);

const PRODUCTION_ENV = {
  NODE_ENV: 'production',
  PORT: 3000,
  SERVE_FRONTEND: 'true',
};

module.exports = {
  apps: [
    {
      name: 'barely-junk-api',
      cwd: USE_BACKEND_DIR ? path.join(REPO_ROOT, 'backend') : REPO_ROOT,
      script: 'dist-server/server.mjs',
      instances: 1,
      exec_mode: 'cluster',
      wait_ready: true,
      autorestart: true,
      watch: false,
      node_args: '--max-old-space-size=512',
      max_memory_restart: '512M',
      env: PRODUCTION_ENV,
      env_production: PRODUCTION_ENV,
      error_file: path.join(REPO_ROOT, 'logs', 'pm2-error.log'),
      out_file: path.join(REPO_ROOT, 'logs', 'pm2-out.log'),
      merge_logs: true,
      time: true,
      kill_timeout: 10000,
      listen_timeout: 20000,
    },
  ],
};

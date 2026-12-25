/**
 * Minimal PM2 process configuration for Barely Junk API (1 GB RAM EC2, fork mode).
 * Ensures kill_timeout exceeds the server's 10s graceful shutdown timer so buffered
 * API health metrics and active sweeps finish flushing cleanly on pm2 reload/restart.
 */
module.exports = {
  apps: [
    {
      name: 'barely-junk-api',
      script: 'dist-server/server.mjs',
      instances: 1,
      exec_mode: 'fork',
      kill_timeout: 12000,
      env: {
        NODE_ENV: 'production',
        SERVE_FRONTEND: 'true',
      },
    },
  ],
};

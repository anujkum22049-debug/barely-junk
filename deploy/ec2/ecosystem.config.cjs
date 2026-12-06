module.exports = {
  apps: [
    {
      name: 'barely-junk-api',
      cwd: '/var/www/barely-junk',
      script: 'dist-server/server.mjs',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        SERVE_FRONTEND: 'true',
      },
      error_file: '/var/www/barely-junk/logs/pm2-error.log',
      out_file: '/var/www/barely-junk/logs/pm2-out.log',
      merge_logs: true,
      time: true,
      kill_timeout: 10000,
      listen_timeout: 10000,
    },
  ],
};

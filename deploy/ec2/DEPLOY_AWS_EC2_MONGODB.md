# Deploying Barely Junk on AWS EC2 + MongoDB Atlas

This project is split cleanly into three workspaces:

- `frontend/` — Vite + React 19 storefront + Admin console + PWA (builds to `frontend/dist/`)
- `backend/` — Express + TypeScript API server using the official `mongodb` Node driver (`^7.10.0`)
- `shared/` — Pure domain types, GST/pricing rules, payment math, review logic, and SEO helpers shared cleanly between frontend and backend

---

## 1. Provision MongoDB Atlas

1. Create a **MongoDB Atlas** cluster (M0 Free for staging or M10+ dedicated replica set for production with automated continuous backup/PITR enabled).
2. Under **Database Access**:
   - Create a dedicated database user (for example `barelyjunk_app`) with **readWrite** access to the `barely_junk` database (avoid overly broad Atlas Admin roles).
3. Under **Network Access**:
   - Add your AWS EC2 instance's **Elastic IP** (`/32`), or configure AWS VPC Peering / PrivateLink if using an M10+ cluster.
   - Wait for Atlas to finish deploying the IP Access List rule before migrating.
4. Click **Connect -> Drivers -> Node.js** and copy the SRV connection string:
   ```text
   mongodb+srv://<user>:<password>@<cluster-host>.mongodb.net/?retryWrites=true&w=majority&appName=barely-junk
   ```
   > MongoDB Atlas clusters are replica sets, so ACID multi-document checkout & inventory transactions (`withTransaction`) work automatically in production.

---

## 2. Launch & Prepare the AWS EC2 Instance

Recommended instance: **Ubuntu 24.04 LTS**, `t3.small` or larger (if using a 1 GB `t2.micro` / `t3.micro`, add a 2 GB swap file before running `vite build`), with an attached **Elastic IP** and a Security Group allowing:

- Port `22` (SSH — restricted to your IP)
- Port `80` (HTTP — public, redirected to HTTPS by Certbot)
- Port `443` (HTTPS — public)
- Do **not** expose port `3000` publicly; Nginx proxies `80/443 -> 127.0.0.1:3000`.

SSH into your EC2 instance and install **Node.js 22 LTS** (avoid unstable odd/bleeding-edge Node releases such as Node 26 with Vite 8 native bindings), PM2, and Nginx:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get update && sudo apt-get install -y nodejs nginx git certbot python3-certbot-nginx
sudo npm install -g pm2
```

If using a 1 GB RAM instance (`t2.micro` / `t3.micro`), add a 2 GB swap file so Vite + Tailwind v4 builds smoothly:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

(Optional, for manual backup drills via `mongodump`, install `mongodb-database-tools` from MongoDB's official apt repository.)

---

## 3. Clone, Configure `.env`, Build, and Initialize Indexes

```bash
sudo mkdir -p /var/www/barely-junk/logs
sudo chown -R $USER:$USER /var/www/barely-junk
cd /var/www/barely-junk
git clone <YOUR_REPO_URL> .

cp .env.example .env
```

Edit `/var/www/barely-junk/.env` with your production secrets:

- `APP_URL="https://barelyjunk.tech"` *(for initial IP-only testing before SSL, set `APP_URL="http://<EC2_PUBLIC_IP>"` so Helmet omits HTTPS upgrade headers and allows plain-HTTP sessions until Certbot runs)*
- `MONGODB_URI="mongodb+srv://..."` *(URL-encode special password characters such as `@` as `%40`)*
- `MONGODB_DB_NAME="barely_junk"`
- `SESSION_SECRET="<64-hex random string>"` (generate with `openssl rand -hex 32`)
- `ADMIN_EMAILS="owner@barelyjunk.tech"`
- `TRUST_PROXY="1"` (behind Nginx on EC2)
- `SERVE_FRONTEND="true"` (Express serves `frontend/dist` with per-route SEO HTML injection, or set `"false"` if serving `frontend/dist` directly from S3/CloudFront/Nginx-only)
- `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_WEBHOOK_SECRET`, `CASHFREE_API_VERSION="2025-01-01"` *(Cashfree Production API credentials only; never enable Sandbox)*
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` *(required in production for Email OTP; for Gmail use `smtp.gmail.com`, port `587`, `SMTP_SECURE=false`, and a Google App Password)*
- `FIREBASE_CLIENT_EMAIL` & `FIREBASE_PRIVATE_KEY` (or `FIREBASE_SERVICE_ACCOUNT_JSON`) for Google Sign-In ID token revocation checks
- `BACKUP_ENCRYPTION_AT_REST_VERIFIED="true"` once Atlas encryption/snapshots are verified

Install dependencies, build both workspaces, create MongoDB Atlas indexes, and seed initial catalog data:

```bash
npm ci
RAYON_NUM_THREADS=1 NODE_OPTIONS="--max-old-space-size=1536" npm run build
npm run db:migrate
npm run db:seed
```

Run the test suite to verify:

```bash
npm test
```

---

## 4. Start with PM2 & Configure Nginx + HTTPS

Start the Express backend + built frontend server under PM2:

```bash
pm2 start deploy/ec2/ecosystem.config.cjs
pm2 save
pm2 startup
```

Configure Nginx and obtain a free Let's Encrypt TLS certificate:

```bash
sudo mkdir -p /var/www/certbot
sudo cp deploy/ec2/nginx.conf /etc/nginx/sites-available/barelyjunk
sudo ln -sf /etc/nginx/sites-available/barelyjunk /etc/nginx/sites-enabled/barelyjunk
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

sudo certbot --nginx -d barelyjunk.tech -d www.barelyjunk.tech
```

Verify live endpoints:

```bash
curl -sS https://barelyjunk.tech/healthz
curl -sS https://barelyjunk.tech/api/status
```

---

## 5. External Integrations & Backups Checklist

- **Firebase Authentication**: Add `barelyjunk.tech` under **Firebase Console -> Authentication -> Settings -> Authorized domains**.
- **Cashfree Webhooks & Domain Whitelist (Production)**: Configure webhook URL `https://barelyjunk.tech/api/webhooks/cashfree` for `PAYMENT_SUCCESS_WEBHOOK`, `PAYMENT_FAILED_WEBHOOK`, `PAYMENT_USER_DROPPED_WEBHOOK`, and `REFUND_STATUS_WEBHOOK` using the exact `CASHFREE_WEBHOOK_SECRET` in `.env`, and whitelist `https://barelyjunk.tech` in your Cashfree Production Merchant Dashboard.
- **MongoDB Atlas Backups**: Verify automated Cloud Backups in Atlas (or run encrypted `mongodump --uri="$MONGODB_URI" --archive=backup.gz --gzip` on EC2) and log backup checkpoints in **Admin -> System Health**.

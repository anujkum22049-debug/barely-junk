import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { createApp } from '../../server.ts';
import { COLLECTION_NAMES } from '../db/collections.ts';
import {
  buildMongoClientConfig,
  getMongoDbName,
  isDatabaseConfigured,
  redactMongoUri,
} from '../db/mongodb.ts';
import { escapeRegexPattern } from '../routes/adminRoutes.ts';

const ORIGINAL_ENV = {
  MONGODB_URI: process.env.MONGODB_URI,
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME,
  MONGODB_TLS: process.env.MONGODB_TLS,
  SERVE_FRONTEND: process.env.SERVE_FRONTEND,
  NODE_ENV: process.env.NODE_ENV,
};

afterEach(() => {
  for (const [key, val] of Object.entries(ORIGINAL_ENV)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
});

describe('MongoDB Atlas Configuration, Collections & Standalone API Separation', () => {
  it('defines all 29 collections explicitly for Barely Junk commerce, maintenance & analytics', () => {
    const names = Object.values(COLLECTION_NAMES);
    assert.equal(names.length, 29);
    for (const expected of [
      'users',
      'sessions',
      'email_otps',
      'addresses',
      'products',
      'product_variants',
      'categories',
      'media_assets',
      'stock_history',
      'orders',
      'order_items',
      'payments',
      'webhook_events',
      'reviews',
      'review_snoozes',
      'cart_items',
      'admin_audit_logs',
      'store_settings',
      'rate_limits',
      'operation_locks',
      'cleanup_runs',
      'system_storage_snapshots',
      'system_alerts',
      'backup_records',
      'store_visits',
      'scheduled_emails',
      'analytics_daily_visitors',
      'analytics_daily_summary',
      'analytics_metric_batches',
    ]) {
      assert.ok(names.includes(expected as never), `Expected collection ${expected}`);
    }
  });

  it('resolves Atlas SRV TLS, EC2 direct URI, database name extraction, and URI credential redaction', () => {
    const srv = buildMongoClientConfig(
      'mongodb+srv://barely_user:p%40ssw0rd@barelyjunk.xy123.mongodb.net/barely_junk_atlas?retryWrites=true&w=majority'
    );
    assert.equal(srv.isAtlasSrv, true);
    assert.equal(srv.dbName, 'barely_junk_atlas');
    assert.equal(srv.options.tls, true);
    assert.equal(srv.options.retryWrites, true);
    assert.equal(srv.options.w, 'majority');

    const local = buildMongoClientConfig('mongodb://localhost:27017');
    assert.equal(local.isAtlasSrv, false);
    assert.equal(local.dbName, 'barely_junk');
    assert.equal(local.options.tls, undefined);

    process.env.MONGODB_DB_NAME = 'ec2_override_db';
    assert.equal(getMongoDbName('mongodb+srv://u:p@cluster.mongodb.net/other'), 'ec2_override_db');

    delete process.env.MONGODB_URI;
    assert.equal(isDatabaseConfigured(), false);
    process.env.MONGODB_URI = 'mongodb+srv://u:<db_password>@cluster.mongodb.net/';
    assert.equal(isDatabaseConfigured(), false);
    assert.throws(
      () => buildMongoClientConfig('mongodb+srv://u:<db_password>@cluster.mongodb.net/'),
      /placeholder/i
    );
    process.env.MONGODB_URI = 'mongodb+srv://u:p@cluster.mongodb.net/bj';
    assert.equal(isDatabaseConfigured(), true);

    assert.equal(
      redactMongoUri('mongodb+srv://user:TopSecret99@cluster0.mongodb.net/barely_junk'),
      'mongodb+srv://user:[REDACTED]@cluster0.mongodb.net/barely_junk'
    );
  });

  it('escapes regex metacharacters cleanly for safe case-insensitive MongoDB searches', () => {
    const escaped = escapeRegexPattern('peri-peri (100%) [spicy]+?$^*');
    const regex = new RegExp(escaped, 'i');
    assert.equal(regex.test('Peri-Peri (100%) [Spicy]+?$^* Pack'), true);
    assert.equal(regex.test('Peri-Peri anything else'), false);
  });

  it('supports API-only deployment mode (SERVE_FRONTEND=false) returning JSON 404 for unknown routes', async () => {
    process.env.SERVE_FRONTEND = 'false';
    delete process.env.MONGODB_URI;

    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/some-spa-route`);
      assert.equal(res.status, 404);
      assert.match(res.headers.get('content-type') || '', /application\/json/);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'NOT_FOUND');

      const health = await fetch(`http://127.0.0.1:${port}/healthz`);
      assert.equal(health.status, 200);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('omits upgrade-insecure-requests and HSTS when APP_URL is explicitly plain http:// for pre-SSL EC2 access', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = '9f8e7d6c5b4a392817263544536271809abcdef0123456789abcdef012345678';
    process.env.APP_URL = 'http://3.106.20.100';
    delete process.env.MONGODB_URI;

    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const health = await fetch(`http://127.0.0.1:${port}/healthz`);
      assert.equal(health.status, 200);
      const csp = health.headers.get('content-security-policy') || '';
      assert.equal(csp.includes('upgrade-insecure-requests'), false);
      assert.equal(health.headers.get('strict-transport-security'), null);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

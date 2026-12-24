import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../../server.ts';

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '../../..');

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

describe('Phase 7: Vite PWA compliance, icon assets & unused demo cleanup', () => {
  it('provides required SVG and PNG PWA icon assets in frontend/public/', async () => {
    const publicDir = path.resolve(WORKSPACE_ROOT, 'frontend', 'public');
    const requiredAssets = [
      'icon.svg',
      'apple-touch-icon.png',
      'pwa-192x192.png',
      'pwa-512x512.png',
      'pwa-maskable-512x512.png',
      'offline.html',
    ];

    for (const filename of requiredAssets) {
      const stat = await fs.stat(path.join(publicDir, filename));
      assert.equal(stat.isFile(), true, `Expected ${filename} in frontend/public/`);
      assert.ok(stat.size > 200, `Expected non-empty asset for ${filename}`);
    }
  });

  it('includes PWA metadata in frontend/index.html + frontend/vite.config.ts and keeps demoData removed', async () => {
    const frontendDir = path.resolve(WORKSPACE_ROOT, 'frontend');
    const indexHtml = await fs.readFile(path.join(frontendDir, 'index.html'), 'utf-8');
    assert.match(indexHtml, /<meta name="theme-color" content="#1D3F1E" \/>/);
    assert.match(indexHtml, /<meta name="apple-mobile-web-app-capable" content="yes" \/>/);
    assert.match(
      indexHtml,
      /<link rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon\.png" \/>/
    );
    assert.match(indexHtml, /<link rel="icon" type="image\/svg\+xml" href="\/icon\.svg" \/>/);

    const viteConfig = await fs.readFile(path.join(frontendDir, 'vite.config.ts'), 'utf-8');
    assert.match(viteConfig, /short_name:\s*'Barely Junk'/);
    assert.match(viteConfig, /purpose:\s*'maskable'/);
    assert.match(viteConfig, /urlPattern:\s*\/\^https\?:\\\/\\\/\[\^\/\]\+\\\/api\\\/\.\*\/i/);
    assert.match(viteConfig, /\^\\\/\(auth\|checkout\|orders\|admin\|order-success\|cart\|addresses\|account\|reviews\)\(\\\/\|\$\)/);
    assert.match(viteConfig, /handler:\s*'NetworkOnly'/);
    assert.match(viteConfig, /fallbackURL:\s*'\/offline\.html'/);
    assert.match(viteConfig, /barely-junk-public-catalog/);

    await assert.rejects(
      fs.stat(path.join(frontendDir, 'src', 'data', 'demoData.ts')),
      /ENOENT/
    );
  });

  it('returns 404 for missing .webmanifest paths instead of serving SPA HTML', async () => {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/non-existent.webmanifest`);
      assert.equal(res.status, 404);
    });
  });
});

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { createApp } from '../../../server.ts';
import type { Order } from '../../types.ts';
import {
  buildOrderCancelledEmail,
  buildOrderConfirmedEmail,
  buildOrderDispatchedEmail,
  buildRefundUpdateEmail,
  dispatchIdempotentTransactionalEmail,
  type EmailClaimStore,
  type EmailSendTransport,
} from '../emailService.ts';
import { injectSeoIntoHtml, resolveServerRouteSeo } from '../seoHtml.ts';

const ORIGINAL_ENV = {
  DATABASE_URL: process.env.DATABASE_URL,
  APP_URL: process.env.APP_URL,
};

afterEach(() => {
  if (ORIGINAL_ENV.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = ORIGINAL_ENV.DATABASE_URL;
  if (ORIGINAL_ENV.APP_URL === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = ORIGINAL_ENV.APP_URL;
});

function sampleOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'BJ-2026-9001',
    userId: 'usr_1',
    customerName: '<script>alert(1)</script>Aarav',
    customerEmail: 'aarav@example.com',
    customerPhone: '9876543210',
    placedAt: '28 Nov 2026',
    status: 'Order Placed',
    items: [
      {
        productId: 'makhana-sour-cream-onion',
        name: 'Roasted Makhana <img src=x onerror=alert(2)>',
        image: 'makhana-sour-cream-onion',
        packSize: '100g',
        quantity: 2,
        unitPrice: 149,
      },
    ],
    subtotal: 298,
    deliveryFee: 40,
    handlingFee: 2,
    total: 340,
    address: {
      id: 'addr_1',
      fullName: '<b>Aarav</b>',
      phone: '9876543210',
      pincode: '380015',
      houseBuilding: '12B',
      streetArea: 'SG Highway',
      city: 'Ahmedabad',
      state: 'Gujarat',
      label: 'Home',
    },
    paymentMethod: 'Online Payment',
    paymentStatus: 'Paid',
    ...overrides,
  };
}

describe('Phase 2 — Legal Pages SEO, Sitemap & Transactional Email Safety', () => {
  it('escapes HTML payloads in all transactional order and refund email templates', () => {
    const order = sampleOrder({
      trackingCourier: 'BlueDart <script>',
      trackingNumber: 'BD12345" onclick="evil()',
      trackingUrl: 'https://track.example.com/BD12345',
    });

    const confirmed = buildOrderConfirmedEmail({
      order,
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
    });
    assert.equal(confirmed.html.includes('<script>'), false);
    assert.equal(confirmed.html.includes('<img'), false);
    assert.match(confirmed.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;Aarav/);

    const dispatched = buildOrderDispatchedEmail({
      order,
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
    });
    assert.equal(dispatched.html.includes('<script>'), false);
    assert.match(dispatched.html, /BlueDart &lt;script&gt;/);
    assert.match(dispatched.html, /https:\/\/track\.example\.com\/BD12345/);

    const cancelled = buildOrderCancelledEmail({
      order,
      reason: '<img src=x onerror=alert(3)>Out of stock',
      refundId: 'rfnd_123',
      refundAmountRupees: 340,
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
    });
    assert.equal(cancelled.html.includes('<img'), false);
    assert.match(cancelled.html, /&lt;img src=x onerror=alert\(3\)&gt;Out of stock/);

    const refund = buildRefundUpdateEmail({
      order,
      refundId: 'rfnd_999',
      amountRupees: 150,
      refundStatus: 'Processed',
      reason: '"Partial adjustment"',
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
    });
    assert.equal(refund.html.includes('<script>'), false);
    assert.match(refund.html, /&quot;Partial adjustment&quot;/);
  });

  it('prevents duplicate emails with idempotent dedup keys and never throws on SMTP failures', async () => {
    const claims = new Set<string>();
    const claimStore: EmailClaimStore = {
      async claim(key) {
        if (claims.has(key)) return false;
        claims.add(key);
        return true;
      },
      async release(key) {
        claims.delete(key);
      },
    };

    let sentCount = 0;
    const goodTransport: EmailSendTransport = {
      async sendMail() {
        sentCount += 1;
      },
    };

    const content = buildOrderConfirmedEmail({
      order: sampleOrder(),
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
    });

    const first = await dispatchIdempotentTransactionalEmail({
      dedupKey: 'email:order_confirmed:BJ-2026-9001',
      eventName: 'email.order_confirmed',
      to: 'customer@example.com',
      content,
      claimStore,
      transport: goodTransport,
      smtpConfigured: true,
    });
    const duplicate = await dispatchIdempotentTransactionalEmail({
      dedupKey: 'email:order_confirmed:BJ-2026-9001',
      eventName: 'email.order_confirmed',
      to: 'customer@example.com',
      content,
      claimStore,
      transport: goodTransport,
      smtpConfigured: true,
    });

    assert.equal(first.status, 'sent');
    assert.equal(duplicate.status, 'duplicate');
    assert.equal(sentCount, 1);

    const failingTransport: EmailSendTransport = {
      async sendMail() {
        throw new Error('SMTP connection timeout');
      },
    };
    const failed = await dispatchIdempotentTransactionalEmail({
      dedupKey: 'email:order_confirmed:BJ-2026-9002',
      eventName: 'email.order_confirmed',
      to: 'customer@example.com',
      content,
      claimStore,
      transport: failingTransport,
      smtpConfigured: true,
    });
    assert.equal(failed.status, 'failed');
    // Failed sends release claim so future retry succeeds
    assert.equal(claims.has('email:order_confirmed:BJ-2026-9002'), false);
  });

  it('serves indexable SEO metadata and sitemap entries for Privacy, Terms, Refund, and Shipping policy pages', async () => {
    delete process.env.DATABASE_URL;
    process.env.APP_URL = 'https://barelyjunk.in';

    for (const path of ['/privacy-policy', '/terms', '/refund-policy', '/shipping-policy']) {
      const resolved = await resolveServerRouteSeo({
        originalUrl: path,
        protocol: 'https',
        get: () => 'barelyjunk.in',
      });
      assert.equal(resolved.descriptor.robots, 'index, follow');
      assert.equal(resolved.descriptor.canonicalUrl, `https://barelyjunk.in${path}`);

      const html = injectSeoIntoHtml(
        '<!doctype html><html><head><!-- BARELY_JUNK_SEO_HEAD_START --><!-- BARELY_JUNK_SEO_HEAD_END --></head><body></body></html>',
        resolved
      );
      assert.match(html, new RegExp(`<link rel="canonical" href="https://barelyjunk\\.in${path}" />`));
    }

    const app = createApp({ enableStaticHtmlFallback: false });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/sitemap.xml`);
      assert.equal(res.status, 200);
      const xml = await res.text();
      assert.match(xml, /<loc>https:\/\/barelyjunk\.in\/privacy-policy<\/loc>/);
      assert.match(xml, /<loc>https:\/\/barelyjunk\.in\/terms<\/loc>/);
      assert.match(xml, /<loc>https:\/\/barelyjunk\.in\/refund-policy<\/loc>/);
      assert.match(xml, /<loc>https:\/\/barelyjunk\.in\/shipping-policy<\/loc>/);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

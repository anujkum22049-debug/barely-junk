import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Order } from '../../../shared/types.ts';
import type { ScheduledEmailDoc } from '../db/collections.ts';
import type { OperationLockStore } from '../services/dbRateLimitAndLocks.ts';
import {
  cancelPendingDispatchEmails,
  getDispatchEmailDelayMs,
  processDueDispatchEmails,
  scheduleDispatchEmail,
  STALE_PROCESSING_RECOVERY_MS,
  type ScheduledDispatchEmailStore,
} from '../services/emailNotifications.ts';
import {
  buildOrderConfirmedEmail,
  buildOrderDispatchedEmail,
  buildRefundUpdateEmail,
  dispatchIdempotentTransactionalEmail,
  resolveRefundEmailNotification,
  shouldSendOrderConfirmedEmail,
  type EmailClaimStore,
  type EmailSendTransport,
} from '../services/emailService.ts';

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'BJ-2026-7701',
    userId: 'usr_cust_1',
    customerName: 'Riya Sharma',
    customerEmail: 'riya@example.com',
    customerPhone: '9876543210',
    placedAt: '23 Dec 2026',
    createdAt: '2026-12-23T06:00:00.000Z',
    updatedAt: '2026-12-23T06:05:00.000Z',
    status: 'Order Placed',
    items: [
      {
        productId: 'makhana-sour-cream-onion',
        name: 'Makhana Chips (Sour Cream & Onion)',
        image: 'makhana-sour-cream-onion',
        packSize: '100g',
        quantity: 2,
        unitPrice: 149,
      },
    ],
    subtotal: 298,
    deliveryFee: 0,
    handlingFee: 2,
    total: 300,
    currency: 'INR',
    address: {
      id: 'addr_1',
      fullName: 'Riya Sharma',
      phone: '9876543210',
      pincode: '380015',
      houseBuilding: '14B',
      streetArea: 'Prahlad Nagar',
      city: 'Ahmedabad',
      state: 'Gujarat',
      label: 'Home',
    },
    paymentMethod: 'Online Payment',
    paymentStatus: 'Paid',
    payment: {
      paymentId: 'pay_internal_1',
      orderId: 'BJ-2026-7701',
      paymentGateway: 'cashfree',
      cashfreeOrderId: 'cf_ord_secret_1',
      cashfreePaymentId: 'cf_pay_secret_1',
      paymentMethod: 'Online Payment',
      gatewayStatus: 'SUCCESS',
      paymentStatus: 'Paid',
      amount: 30000,
      currency: 'INR',
      createdAt: '2026-12-23T06:00:00.000Z',
      updatedAt: '2026-12-23T06:05:00.000Z',
    },
    ...overrides,
  };
}

function createInMemoryScheduledEmailStore(): {
  store: ScheduledDispatchEmailStore;
  rows: ScheduledEmailDoc[];
} {
  const rows: ScheduledEmailDoc[] = [];
  const store: ScheduledDispatchEmailStore = {
    async findLatestForOrder(orderId) {
      const matched = rows
        .filter((r) => r.orderId === orderId && r.type === 'order_dispatched')
        .sort((a, b) => b.revision - a.revision);
      return matched[0] ? { ...matched[0] } : null;
    },
    async findPendingForOrder(orderId) {
      const matched = rows
        .filter(
          (r) =>
            r.orderId === orderId &&
            r.type === 'order_dispatched' &&
            (r.status === 'pending' || r.status === 'processing')
        )
        .sort((a, b) => b.revision - a.revision);
      return matched[0] ? { ...matched[0] } : null;
    },
    async insertJob(doc) {
      if (rows.some((r) => r.dedupKey === doc.dedupKey)) {
        throw new Error(`Duplicate dedupKey: ${doc.dedupKey}`);
      }
      rows.push({ ...doc });
    },
    async updateJob(id, patch) {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx >= 0) {
        rows[idx] = { ...rows[idx], ...patch };
      }
    },
    async cancelPendingByOrderId(orderId, nowIso) {
      let count = 0;
      for (const row of rows) {
        if (
          row.orderId === orderId &&
          row.type === 'order_dispatched' &&
          (row.status === 'pending' || row.status === 'processing')
        ) {
          row.status = 'cancelled';
          row.cancelledAt = nowIso;
          row.updatedAt = nowIso;
          count += 1;
        }
      }
      return count;
    },
    async listDuePending(nowMs, limit) {
      const staleCutoffIso = new Date(nowMs - STALE_PROCESSING_RECOVERY_MS).toISOString();
      return rows
        .filter(
          (r) =>
            r.type === 'order_dispatched' &&
            r.scheduledForMs <= nowMs &&
            ((r.status === 'pending' && (r.nextRetryAtMs === null || r.nextRetryAtMs <= nowMs)) ||
              (r.status === 'processing' && r.updatedAt <= staleCutoffIso))
        )
        .sort((a, b) => a.scheduledForMs - b.scheduledForMs)
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
  };
  return { store, rows };
}

function createInMemoryClaimStore(): { store: EmailClaimStore; claims: Set<string> } {
  const claims = new Set<string>();
  return {
    claims,
    store: {
      async claim(key) {
        if (claims.has(key)) return false;
        claims.add(key);
        return true;
      },
      async release(key) {
        claims.delete(key);
      },
    },
  };
}

function createAlwaysFreeLockStore(): OperationLockStore {
  return {
    async tryClaimLock() {
      return true;
    },
    async releaseLock() {},
  };
}

const BRAND = {
  storeName: 'Barely Junk',
  supportEmail: 'support@barelyjunk.tech',
  supportPhone: '+91 8320462841',
  supportHours: 'Everyday · 9:00 AM – 9:00 PM',
  baseUrl: 'https://barelyjunk.tech',
};

describe('Automated Customer Email Notification System', () => {
  it('1. Sends order confirmation email only after order is confirmed and hides internal payment IDs', () => {
    const order = makeOrder();
    assert.equal(shouldSendOrderConfirmedEmail(order), true);

    const email = buildOrderConfirmedEmail({
      ...BRAND,
      order,
      discountRupees: 25,
      estimatedDeliveryDate: '26 Dec 2026',
    });

    assert.match(email.subject, /Order Confirmed #BJ-2026-7701/);
    assert.match(email.html, /Your Order Has Been Confirmed/);
    assert.match(email.html, /barely-junk-logo\.webp/);
    assert.match(email.html, /sour-cream-onion\.jpg/);
    assert.match(email.html, /Pack: 100g/);
    assert.match(email.html, /Qty: 2/);
    assert.match(email.html, /₹298/);
    assert.match(email.html, /Free/);
    assert.match(email.html, /Discount/);
    assert.match(email.html, /−₹25/);
    assert.match(email.html, /26 Dec 2026/);
    assert.match(email.html, /View My Order/);
    assert.match(email.html, /https:\/\/barelyjunk\.tech\/orders/);
    assert.match(email.html, /support@barelyjunk\.tech/);
    assert.equal(email.html.includes('cf_pay_secret_1'), false);
    assert.equal(email.html.includes('cf_ord_secret_1'), false);
    assert.equal(email.html.includes('pay_internal_1'), false);
  });

  it('2. Blocks confirmation email for unpaid, awaiting-payment, cancelled, pending, or test orders', () => {
    assert.equal(
      shouldSendOrderConfirmedEmail(
        makeOrder({ paymentStatus: 'Pending', payment: { ...makeOrder().payment!, paymentStatus: 'Pending', gatewayStatus: 'PENDING' } })
      ),
      false
    );
    assert.equal(
      shouldSendOrderConfirmedEmail(makeOrder({ status: 'Awaiting Payment' as Order['status'] })),
      false
    );
    assert.equal(shouldSendOrderConfirmedEmail(makeOrder({ status: 'Cancelled' })), false);
    assert.equal(shouldSendOrderConfirmedEmail(makeOrder({ isTestOrder: true })), false);
    assert.equal(shouldSendOrderConfirmedEmail(makeOrder({ customerEmail: '' })), false);
  });

  it('3. Schedules dispatch email for 1–2 hours after admin saves Dispatched status', async () => {
    assert.equal(getDispatchEmailDelayMs({}), 90 * 60 * 1000);
    assert.equal(getDispatchEmailDelayMs({ DISPATCH_EMAIL_DELAY_MINUTES: '30' }), 60 * 60 * 1000);
    assert.equal(getDispatchEmailDelayMs({ DISPATCH_EMAIL_DELAY_MINUTES: '180' }), 120 * 60 * 1000);

    const { store, rows } = createInMemoryScheduledEmailStore();
    const t0 = Date.parse('2026-12-23T08:00:00.000Z');
    const order = makeOrder({
      status: 'Dispatched',
      dispatchedAt: '2026-12-23T08:00:00.000Z',
      trackingCourier: 'Delhivery',
      trackingNumber: 'DLV10001',
      trackingUrl: 'https://track.delhivery.com/DLV10001',
    });

    const res = await scheduleDispatchEmail(store, { order, nowMs: t0 });
    assert.equal(res.action, 'scheduled');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].scheduledForMs, t0 + 90 * 60 * 1000);

    // Not due yet 30 minutes later
    const earlySent: string[] = [];
    const earlySweep = await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => order,
      getBrandContext: async () => BRAND,
      claimStore: createInMemoryClaimStore().store,
      transport: { async sendMail(m) { earlySent.push(m.subject); } },
      smtpConfigured: true,
      nowMs: t0 + 30 * 60 * 1000,
    });
    assert.equal(earlySweep.checked, 0);
    assert.equal(earlySent.length, 0);

    // Dispatched orders only — non-dispatched never schedule
    const skipped = await scheduleDispatchEmail(store, {
      order: makeOrder({ id: 'BJ-2026-7702', status: 'Processing' }),
      nowMs: t0,
    });
    assert.equal(skipped.action, 'unchanged');
  });

  it('4. Uses latest saved tracking details when edited before scheduled send time', async () => {
    const { store, rows } = createInMemoryScheduledEmailStore();
    const t0 = Date.parse('2026-12-23T08:00:00.000Z');
    const initialOrder = makeOrder({
      status: 'Dispatched',
      dispatchedAt: '2026-12-23T08:00:00.000Z',
      trackingCourier: 'BlueDart',
      trackingNumber: 'BD-OLD',
      trackingUrl: 'https://track.example.com/old',
    });

    const first = await scheduleDispatchEmail(store, { order: initialOrder, nowMs: t0 });
    assert.equal(first.action, 'scheduled');

    const editedOrder = {
      ...initialOrder,
      trackingCourier: 'Delhivery Express',
      trackingNumber: 'DLV-NEW-999',
      trackingUrl: 'https://track.delhivery.com/DLV-NEW-999',
    };
    const second = await scheduleDispatchEmail(store, {
      order: editedOrder,
      nowMs: t0 + 15 * 60 * 1000,
    });
    assert.equal(second.action, 'updated_pending');
    assert.equal(rows.length, 1);

    const sentEmails: Array<{ html: string; text: string }> = [];
    const sweep = await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => editedOrder,
      getBrandContext: async () => BRAND,
      claimStore: createInMemoryClaimStore().store,
      transport: { async sendMail(m) { sentEmails.push({ html: m.html, text: m.text }); } },
      smtpConfigured: true,
      nowMs: t0 + 95 * 60 * 1000,
    });
    assert.equal(sweep.sent, 1);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].html, /Delhivery Express/);
    assert.match(sentEmails[0].html, /DLV-NEW-999/);
    assert.match(sentEmails[0].html, /https:\/\/track\.delhivery\.com\/DLV-NEW-999/);
    assert.match(sentEmails[0].html, /Track Your Order/);
    assert.equal(sentEmails[0].html.includes('BD-OLD'), false);
  });

  it('5. Cancels pending dispatch emails when an order is cancelled before send time', async () => {
    const { store, rows } = createInMemoryScheduledEmailStore();
    const t0 = Date.parse('2026-12-23T08:00:00.000Z');
    const order = makeOrder({ status: 'Dispatched', trackingNumber: 'DLV123' });

    await scheduleDispatchEmail(store, { order, nowMs: t0 });
    const cancelledCount = await cancelPendingDispatchEmails(store, order.id, t0 + 20 * 60_000);
    assert.equal(cancelledCount, 1);
    assert.equal(rows[0].status, 'cancelled');

    const sent: string[] = [];
    const sweep = await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => ({ ...order, status: 'Cancelled' }),
      getBrandContext: async () => BRAND,
      claimStore: createInMemoryClaimStore().store,
      transport: { async sendMail(m) { sent.push(m.subject); } },
      smtpConfigured: true,
      nowMs: t0 + 120 * 60_000,
    });
    assert.equal(sweep.checked, 0);
    assert.equal(sent.length, 0);

    // Even if a job stayed pending (race), sweep suppresses it when latest DB order is Cancelled
    const { store: raceStore } = createInMemoryScheduledEmailStore();
    await scheduleDispatchEmail(raceStore, { order, nowMs: t0 });
    const raceSweep = await processDueDispatchEmails({
      store: raceStore,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => ({ ...order, status: 'Cancelled' }),
      getBrandContext: async () => BRAND,
      claimStore: createInMemoryClaimStore().store,
      transport: { async sendMail(m) { sent.push(m.subject); } },
      smtpConfigured: true,
      nowMs: t0 + 120 * 60_000,
    });
    assert.equal(raceSweep.cancelled, 1);
    assert.equal(raceSweep.sent, 0);
    assert.equal(sent.length, 0);
  });

  it('6. Prevents duplicate dispatch emails on repeated saves, while allowing meaningful post-send tracking updates', async () => {
    const { store, rows } = createInMemoryScheduledEmailStore();
    const claim = createInMemoryClaimStore();
    const sent: string[] = [];
    const transport: EmailSendTransport = {
      async sendMail(m) {
        sent.push(m.subject);
      },
    };
    const t0 = Date.parse('2026-12-23T08:00:00.000Z');
    const order = makeOrder({
      status: 'Dispatched',
      trackingCourier: 'BlueDart',
      trackingNumber: 'BD-111',
      trackingUrl: 'https://track.example.com/BD-111',
    });

    await scheduleDispatchEmail(store, { order, nowMs: t0 });
    await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => order,
      getBrandContext: async () => BRAND,
      claimStore: claim.store,
      transport,
      smtpConfigured: true,
      nowMs: t0 + 95 * 60_000,
    });
    assert.equal(sent.length, 1);

    // Identical save after email sent -> no-op
    const repeated = await scheduleDispatchEmail(store, { order, nowMs: t0 + 100 * 60_000 });
    assert.equal(repeated.action, 'unchanged');
    assert.equal(rows.length, 1);

    // Meaningful post-send tracking update -> revision 2 scheduled with distinct dedup key
    const updatedOrder = {
      ...order,
      trackingNumber: 'BD-222-CORRECTED',
      trackingUrl: 'https://track.example.com/BD-222-CORRECTED',
    };
    const revised = await scheduleDispatchEmail(store, {
      order: updatedOrder,
      nowMs: t0 + 110 * 60_000,
    });
    assert.equal(revised.action, 'scheduled');
    assert.equal(rows.length, 2);
    assert.equal(rows[1].revision, 2);
    assert.notEqual(rows[1].dedupKey, rows[0].dedupKey);

    await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => updatedOrder,
      getBrandContext: async () => BRAND,
      claimStore: claim.store,
      transport,
      smtpConfigured: true,
      nowMs: t0 + 210 * 60_000,
    });
    assert.equal(sent.length, 2);
    assert.match(sent[1], /Updated Tracking/);
  });

  it('7-10. Sends accurate Refund Initiated, Processed, and Failed emails with exact Full vs Partial labels', () => {
    const order = makeOrder({ total: 500 });

    // Full Refund Initiated (PENDING / ONHOLD)
    const fullInit = resolveRefundEmailNotification({
      orderId: order.id,
      refundId: 'cfref_full_1',
      entryStatus: 'PENDING',
      totalOrderAmountPaise: 50000,
      entryAmountPaise: 50000,
    });
    assert.equal(fullInit.statusLabel, 'Full Refund Initiated');
    const fullInitMail = buildRefundUpdateEmail({
      ...BRAND,
      order,
      refundId: 'cfref_full_1',
      amountRupees: 500,
      refundStatus: fullInit.statusLabel,
    });
    assert.match(fullInitMail.html, /Your Refund Has Been Initiated/);
    assert.match(fullInitMail.html, /Full Refund Initiated/);
    assert.match(fullInitMail.html, /has not been completed yet/i);
    assert.doesNotMatch(fullInitMail.html, /successfully processed/i);

    // Partial Refund Initiated (ONHOLD)
    const partialInit = resolveRefundEmailNotification({
      orderId: order.id,
      refundId: 'cfref_part_1',
      entryStatus: 'ONHOLD',
      totalOrderAmountPaise: 50000,
      refundRecords: [{ refundId: 'cfref_part_1', status: 'ONHOLD', amountPaise: 15000 }],
    });
    assert.equal(partialInit.statusLabel, 'Partial Refund Initiated');

    // Partial Refund Processed (only after explicit SUCCESS)
    const partialOk = resolveRefundEmailNotification({
      orderId: order.id,
      refundId: 'cfref_part_1',
      entryStatus: 'SUCCESS',
      totalOrderAmountPaise: 50000,
      refundRecords: [{ refundId: 'cfref_part_1', status: 'SUCCESS', amountPaise: 15000 }],
    });
    assert.equal(partialOk.statusLabel, 'Partial Refund Processed');
    const partialOkMail = buildRefundUpdateEmail({
      ...BRAND,
      order,
      refundId: 'cfref_part_1',
      amountRupees: 150,
      refundStatus: partialOk.statusLabel,
      arn: 'ARN123456',
    });
    assert.match(partialOkMail.html, /Your Refund Has Been Processed/);
    assert.match(partialOkMail.html, /Partial Refund Processed/);
    assert.match(partialOkMail.html, /ARN123456/);

    // Full Refund Processed
    const fullOk = resolveRefundEmailNotification({
      orderId: order.id,
      refundId: 'cfref_full_1',
      entryStatus: 'SUCCESS',
      totalOrderAmountPaise: 50000,
      refundRecords: [{ refundId: 'cfref_full_1', status: 'SUCCESS', amountPaise: 50000 }],
    });
    assert.equal(fullOk.statusLabel, 'Full Refund Processed');

    // Full Refund Failed (FAILED) and Partial Refund Failed (CANCELLED)
    const fullFail = resolveRefundEmailNotification({
      orderId: order.id,
      refundId: 'cfref_full_f',
      entryStatus: 'FAILED',
      totalOrderAmountPaise: 50000,
      entryAmountPaise: 50000,
    });
    assert.equal(fullFail.statusLabel, 'Full Refund Failed');
    const fullFailMail = buildRefundUpdateEmail({
      ...BRAND,
      order,
      refundId: 'cfref_full_f',
      amountRupees: 500,
      refundStatus: fullFail.statusLabel,
    });
    assert.match(fullFailMail.html, /Your Refund Could Not Be Processed/);
    assert.match(fullFailMail.html, /Full Refund Failed/);
    assert.match(fullFailMail.html, /support@barelyjunk\.tech/);

    const partialFail = resolveRefundEmailNotification({
      orderId: order.id,
      refundId: 'cfref_part_f',
      entryStatus: 'CANCELLED',
      totalOrderAmountPaise: 50000,
      entryAmountPaise: 15000,
    });
    assert.equal(partialFail.statusLabel, 'Partial Refund Failed');
  });

  it('11. Deduplicates webhook retries and reconciliation emails using stable ledger dedup keys', async () => {
    const claim = createInMemoryClaimStore();
    let sends = 0;
    const transport: EmailSendTransport = {
      async sendMail() {
        sends += 1;
      },
    };
    const notif = resolveRefundEmailNotification({
      orderId: 'BJ-2026-7701',
      refundId: 'cfref_dedup_1',
      entryStatus: 'SUCCESS',
      totalOrderAmountPaise: 50000,
      entryAmountPaise: 50000,
    });
    const content = buildRefundUpdateEmail({
      ...BRAND,
      order: makeOrder({ total: 500 }),
      refundId: 'cfref_dedup_1',
      amountRupees: 500,
      refundStatus: notif.statusLabel,
    });

    const first = await dispatchIdempotentTransactionalEmail({
      dedupKey: notif.dedupKey,
      eventName: notif.eventName,
      to: 'riya@example.com',
      content,
      claimStore: claim.store,
      transport,
      smtpConfigured: true,
    });
    const retry = await dispatchIdempotentTransactionalEmail({
      dedupKey: notif.dedupKey,
      eventName: notif.eventName,
      to: 'riya@example.com',
      content,
      claimStore: claim.store,
      transport,
      smtpConfigured: true,
    });

    assert.equal(first.status, 'sent');
    assert.equal(retry.status, 'duplicate');
    assert.equal(sends, 1);
  });

  it('12. Handles email provider failures safely with bounded retry and never breaks dispatch/order flows', async () => {
    const { store, rows } = createInMemoryScheduledEmailStore();
    const claim = createInMemoryClaimStore();
    const t0 = Date.parse('2026-12-23T08:00:00.000Z');
    const order = makeOrder({
      status: 'Dispatched',
      trackingUrl: 'https://track.example.com/123',
    });

    await scheduleDispatchEmail(store, { order, nowMs: t0 });

    const firstSweep = await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => order,
      getBrandContext: async () => BRAND,
      claimStore: claim.store,
      transport: {
        async sendMail() {
          throw new Error('Brevo SMTP 421 temporary failure');
        },
      },
      smtpConfigured: true,
      nowMs: t0 + 95 * 60_000,
    });
    assert.equal(firstSweep.retried, 1);
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].attempts, 1);
    assert.ok(rows[0].nextRetryAtMs && rows[0].nextRetryAtMs > t0 + 95 * 60_000);
    // Dedup claim must be released so the retry actually sends
    assert.equal(claim.claims.size, 0);

    // Retry succeeds after backoff elapses
    const sentSubjects: string[] = [];
    const retrySweep = await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => order,
      getBrandContext: async () => BRAND,
      claimStore: claim.store,
      transport: {
        async sendMail(m) {
          sentSubjects.push(m.subject);
        },
      },
      smtpConfigured: true,
      nowMs: rows[0].nextRetryAtMs! + 1000,
    });
    assert.equal(retrySweep.sent, 1);
    assert.equal(rows[0].status, 'sent');
    assert.equal(sentSubjects.length, 1);

    // Safe URL blocking in dispatch emails
    const unsafe = buildOrderDispatchedEmail({
      ...BRAND,
      order: makeOrder({
        status: 'Dispatched',
        trackingUrl: 'javascript:alert(1)',
      }),
    });
    assert.equal(unsafe.html.includes('javascript:'), false);
  });

  it('13. Recovers stale processing jobs after crash/restart without duplicating sent emails and isolates per-job errors', async () => {
    const { store, rows } = createInMemoryScheduledEmailStore();
    const claim = createInMemoryClaimStore();
    const t0 = Date.parse('2026-12-23T08:00:00.000Z');
    const dueAt = t0 + 90 * 60_000;
    const order = makeOrder({
      id: 'BJ-2026-7799',
      status: 'Dispatched',
      trackingNumber: 'DLV-REC-1',
    });

    await scheduleDispatchEmail(store, { order, nowMs: t0 });
    // Simulate process killed mid-send right after marking job processing
    await store.updateJob(rows[0].id, {
      status: 'processing',
      attempts: 1,
      updatedAt: new Date(dueAt).toISOString(),
    });

    const sent: string[] = [];
    const transport: EmailSendTransport = {
      async sendMail(m) {
        sent.push(m.subject);
      },
    };

    // Too recent (< 5 min): must NOT reclaim yet
    const freshSweep = await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => order,
      getBrandContext: async () => BRAND,
      claimStore: claim.store,
      transport,
      smtpConfigured: true,
      nowMs: dueAt + 60_000,
    });
    assert.equal(freshSweep.checked, 0);
    assert.equal(sent.length, 0);

    // Stale (>= 5 min): must reclaim and send once
    const recoveredSweep = await processDueDispatchEmails({
      store,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => order,
      getBrandContext: async () => BRAND,
      claimStore: claim.store,
      transport,
      smtpConfigured: true,
      nowMs: dueAt + STALE_PROCESSING_RECOVERY_MS + 1000,
    });
    assert.equal(recoveredSweep.checked, 1);
    assert.equal(recoveredSweep.sent, 1);
    assert.equal(rows[0].status, 'sent');
    assert.equal(sent.length, 1);

    // Crash after SMTP claim already existed -> marks sent without duplicate send
    const { store: dupStore, rows: dupRows } = createInMemoryScheduledEmailStore();
    await scheduleDispatchEmail(dupStore, { order, nowMs: t0 });
    await dupStore.updateJob(dupRows[0].id, {
      status: 'processing',
      attempts: 1,
      updatedAt: new Date(dueAt).toISOString(),
    });
    const dupSweep = await processDueDispatchEmails({
      store: dupStore,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async () => order,
      getBrandContext: async () => BRAND,
      claimStore: claim.store, // already contains dedupKey from previous send
      transport,
      smtpConfigured: true,
      nowMs: dueAt + STALE_PROCESSING_RECOVERY_MS + 1000,
    });
    assert.equal(dupSweep.duplicates, 1);
    assert.equal(dupRows[0].status, 'sent');
    assert.equal(sent.length, 1);

    // Per-job error isolation: failing first job must not block second job in same batch
    const { store: batchStore, rows: batchRows } = createInMemoryScheduledEmailStore();
    const batchClaim = createInMemoryClaimStore();
    const goodOrder = makeOrder({ id: 'BJ-2026-7802', status: 'Dispatched' });
    const badOrder = makeOrder({ id: 'BJ-2026-7801', status: 'Dispatched' });
    await scheduleDispatchEmail(batchStore, { order: badOrder, nowMs: t0 });
    await scheduleDispatchEmail(batchStore, { order: goodOrder, nowMs: t0 + 1000 });

    const batchSent: string[] = [];
    const batchSweep = await processDueDispatchEmails({
      store: batchStore,
      lockStore: createAlwaysFreeLockStore(),
      hydrateOrder: async (id) => {
        if (id === badOrder.id) throw new Error('Transient Mongo read timeout');
        return goodOrder;
      },
      getBrandContext: async () => BRAND,
      claimStore: batchClaim.store,
      transport: { async sendMail(m) { batchSent.push(m.subject); } },
      smtpConfigured: true,
      nowMs: dueAt + 5000,
    });
    assert.equal(batchSweep.checked, 2);
    assert.equal(batchSweep.retried, 1);
    assert.equal(batchSweep.sent, 1);
    assert.equal(batchRows[0].status, 'pending');
    assert.equal(batchRows[1].status, 'sent');
    assert.equal(batchSent.length, 1);
  });
});

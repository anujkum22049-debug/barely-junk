import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express, { type RequestHandler } from 'express';
import {
  aggregateApprovedReviewStatsByProduct,
  calculateProductReviewSummary,
  getEligibleProductsForReview,
  isProductEligibleForReview,
  validateReviewInput,
} from '../../../shared/reviewLogic.ts';
import type { Order, Product } from '../../../shared/types.ts';
import type { MongoCollections } from '../db/collections.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  createReviewRouter,
  createReviewSchema,
  snoozeSchema,
  updateReviewSchema,
} from '../routes/reviewRoutes.ts';
import { moderateReviewSchema } from '../routes/adminRoutes.ts';
import { serializeReview } from '../services/serializers.ts';
import { computeLiveProductRatingSummary } from '../services/reviewStats.ts';

function matchesFilter<T extends Record<string, unknown>>(
  doc: T,
  filter: Record<string, unknown>
): boolean {
  for (const [key, expected] of Object.entries(filter)) {
    if (expected && typeof expected === 'object' && '$in' in expected) {
      const list = (expected as { $in: unknown[] }).$in;
      if (!list.includes(doc[key])) return false;
      continue;
    }
    if (expected && typeof expected === 'object' && '$ne' in expected) {
      if (doc[key] === (expected as { $ne: unknown }).$ne) return false;
      continue;
    }
    if (doc[key] !== expected) return false;
  }
  return true;
}

function createInMemoryCollection<T extends Record<string, unknown>>(initial: T[] = []) {
  const rows: T[] = initial.map((r) => ({ ...r }));

  return {
    rows,
    find(filter: Record<string, unknown> = {}) {
      let matched = rows.filter((r) => matchesFilter(r, filter)).map((r) => ({ ...r }));
      return {
        sort(spec: Record<string, 1 | -1>) {
          const [[field, dir]] = Object.entries(spec);
          if (field) {
            matched = [...matched].sort((a, b) => {
              const av = String(a[field] ?? '');
              const bv = String(b[field] ?? '');
              return dir === -1 ? bv.localeCompare(av) : av.localeCompare(bv);
            });
          }
          return this;
        },
        async toArray() {
          return matched;
        },
      };
    },
    async findOne(filter: Record<string, unknown>) {
      const found = rows.find((r) => matchesFilter(r, filter));
      return found ? { ...found } : null;
    },
    async insertOne(doc: T) {
      rows.push({ ...doc });
      return { acknowledged: true };
    },
    async findOneAndUpdate(
      filter: Record<string, unknown>,
      update: { $set?: Partial<T> }
    ) {
      const idx = rows.findIndex((r) => matchesFilter(r, filter));
      if (idx < 0) return null;
      rows[idx] = { ...rows[idx], ...(update.$set ?? {}) };
      return { ...rows[idx] };
    },
    async updateOne(
      filter: Record<string, unknown>,
      update: { $set?: Partial<T>; $setOnInsert?: Partial<T> },
      options?: { upsert?: boolean }
    ) {
      const idx = rows.findIndex((r) => matchesFilter(r, filter));
      if (idx >= 0) {
        rows[idx] = { ...rows[idx], ...(update.$set ?? {}) };
        return { matchedCount: 1, modifiedCount: 1 };
      }
      if (options?.upsert) {
        rows.push({ ...(update.$setOnInsert ?? {}), ...(update.$set ?? {}) } as T);
      }
      return { matchedCount: 0, modifiedCount: 0 };
    },
    async deleteMany(filter: Record<string, unknown>) {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matchesFilter(rows[i], filter)) {
          rows.splice(i, 1);
        }
      }
      return { acknowledged: true };
    },
  };
}

function createFakeReviewCols() {
  const users = createInMemoryCollection([
    {
      id: 'usr_buyer1',
      name: 'Ananya',
      email: 'ananya@example.com',
      phone: '9876543210',
      role: 'customer',
    },
    {
      id: 'usr_buyer2',
      name: 'Kabir',
      email: 'kabir@example.com',
      phone: '9876543211',
      role: 'customer',
    },
    {
      id: 'usr_nonbuyer',
      name: 'Neha',
      email: 'neha@example.com',
      phone: '9876543212',
      role: 'customer',
    },
  ]);

  const products = createInMemoryCollection([
    {
      id: 'makhana-sour-cream-onion',
      slug: 'makhana-chips-sour-cream-onion',
      name: 'Makhana Chips (Sour Cream & Onion)',
      shortName: 'Sour Cream & Onion',
      category: 'Makhana',
      inStock: true,
      isActive: true,
      shortDescription: 'Crisp roasted makhana',
      fullDescription: 'Crisp roasted makhana',
      ingredients: 'Fox Nuts',
      imageKey: 'makhana-sour-cream-onion',
      galleryKeysJson: '["makhana-sour-cream-onion"]',
      defaultSize: '100g',
      isBestSeller: true,
      popularityScore: 95,
      isNew: false,
      dietaryJson: '["Vegetarian"]',
      nutritionJson: '[{"label":"Energy","per100g":"400 kcal"}]',
    },
  ]);

  const productVariants = createInMemoryCollection([
    {
      id: 'var_1',
      productId: 'makhana-sour-cream-onion',
      packSize: '100g',
      pricePaise: 9900,
      mrpPaise: 12000,
      stockCount: 25,
      isAvailable: true,
    },
  ]);

  const orders = createInMemoryCollection([
    {
      id: 'BJ-1001',
      userId: 'usr_buyer1',
      status: 'Completed',
      placedAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
      createdAt: '2026-12-01T10:00:00.000Z',
      subtotalPaise: 9900,
      taxPaise: 0,
      deliveryFeePaise: 0,
      handlingFeePaise: 0,
      totalPaise: 9900,
      addressJson: '{}',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
    },
    {
      id: 'BJ-1002',
      userId: 'usr_buyer2',
      status: 'Completed',
      placedAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
      createdAt: '2026-12-01T10:00:00.000Z',
      subtotalPaise: 9900,
      taxPaise: 0,
      deliveryFeePaise: 0,
      handlingFeePaise: 0,
      totalPaise: 9900,
      addressJson: '{}',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
    },
    {
      id: 'BJ-1003',
      userId: 'usr_nonbuyer',
      status: 'Processing',
      placedAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
      createdAt: '2026-12-01T10:00:00.000Z',
      subtotalPaise: 9900,
      taxPaise: 0,
      deliveryFeePaise: 0,
      handlingFeePaise: 0,
      totalPaise: 9900,
      addressJson: '{}',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
    },
  ]);

  const orderItems = createInMemoryCollection([
    {
      orderId: 'BJ-1001',
      productId: 'makhana-sour-cream-onion',
      name: 'Makhana Chips (Sour Cream & Onion)',
      imageKey: 'makhana-sour-cream-onion',
      packSize: '100g',
      quantity: 1,
      unitPricePaise: 9900,
    },
    {
      orderId: 'BJ-1002',
      productId: 'makhana-sour-cream-onion',
      name: 'Makhana Chips (Sour Cream & Onion)',
      imageKey: 'makhana-sour-cream-onion',
      packSize: '100g',
      quantity: 2,
      unitPricePaise: 9900,
    },
    {
      orderId: 'BJ-1003',
      productId: 'makhana-sour-cream-onion',
      name: 'Makhana Chips (Sour Cream & Onion)',
      imageKey: 'makhana-sour-cream-onion',
      packSize: '100g',
      quantity: 1,
      unitPricePaise: 9900,
    },
  ]);

  const reviews = createInMemoryCollection<Record<string, unknown>>([]);
  const reviewSnoozes = createInMemoryCollection<Record<string, unknown>>([]);

  return {
    users,
    products,
    productVariants,
    orders,
    orderItems,
    reviews,
    reviewSnoozes,
  };
}

describe('Star-Only Product Rating System', () => {
  it('enforces strict star-only integer validation (1-5) and rejects text fields or invalid ratings', () => {
    assert.equal(validateReviewInput({ rating: 1 }).valid, true);
    assert.equal(validateReviewInput({ rating: 5 }).valid, true);
    assert.equal(validateReviewInput({ rating: 0 }).valid, false);
    assert.equal(validateReviewInput({ rating: 6 }).valid, false);
    assert.equal(validateReviewInput({ rating: 4.2 }).valid, false);
    assert.equal(validateReviewInput({ rating: Number.NaN }).valid, false);

    // Backend Zod strict schemas must reject title, comment, verifiedPurchase, or status injection
    assert.equal(
      createReviewSchema.safeParse({
        productId: 'p1',
        orderId: 'BJ-1',
        rating: 5,
      }).success,
      true
    );
    assert.equal(
      createReviewSchema.safeParse({
        productId: 'p1',
        orderId: 'BJ-1',
        rating: 5,
        comment: 'Great snack!',
      }).success,
      false
    );
    assert.equal(
      createReviewSchema.safeParse({
        productId: 'p1',
        orderId: 'BJ-1',
        rating: 5,
        title: 'Nice',
      }).success,
      false
    );
    assert.equal(
      updateReviewSchema.safeParse({
        rating: 4,
        verifiedPurchase: false,
      }).success,
      false
    );
    assert.equal(
      snoozeSchema.safeParse({
        productId: 'p1',
        userId: 'usr_hijack',
      }).success,
      false
    );
    assert.equal(
      moderateReviewSchema.safeParse({
        status: 'Approved',
        userId: 'usr_hijack',
      }).success,
      false
    );

    const blankAuthorSerialized = serializeReview(
      {
        id: 'rev_test',
        productId: 'p1',
        userId: 'usr_1',
        orderId: 'BJ-1',
        rating: 5,
        title: null,
        comment: '',
        status: 'Approved',
        verifiedPurchase: true,
        moderationNote: null,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      { name: '   ', email: 'buyer@example.com' },
      { includePrivateFields: false }
    );
    assert.equal(blankAuthorSerialized.customerName, 'Verified Customer');
    assert.equal(blankAuthorSerialized.userId, 'verified-customer');
    assert.equal(blankAuthorSerialized.customerEmail, undefined);
  });

  it('determines eligibility strictly from Completed orders without fake defaults', () => {
    const sampleProducts: Product[] = [
      {
        id: 'p1',
        slug: 'p1',
        name: 'Peri Peri Makhana',
        shortName: 'Peri Peri',
        category: 'Makhana',
        shortDescription: 'Snack',
        fullDescription: 'Snack',
        ingredients: 'Fox Nuts',
        image: '/img.png',
        gallery: ['/img.png'],
        prices: {
          '50g': { price: 59, mrp: 69 },
          '100g': { price: 99, mrp: 120 },
          '200g': { price: 185, mrp: 220 },
        },
        availableSizes: ['100g'],
        defaultSize: '100g',
        isBestSeller: false,
        popularityScore: 10,
        dietary: ['Vegetarian'],
        nutrition: [{ label: 'Energy', per100g: '400 kcal' }],
      },
    ];

    const orders: Order[] = [
      {
        id: 'BJ-1',
        customerEmail: 'buyer@example.com',
        placedAt: '2026-12-01',
        status: 'Processing',
        items: [
          {
            productId: 'p1',
            name: 'Peri Peri Makhana',
            image: '/img.png',
            packSize: '100g',
            quantity: 1,
            unitPrice: 99,
          },
        ],
        subtotal: 99,
        deliveryFee: 0,
        total: 99,
        address: {
          id: 'a1',
          fullName: 'Buyer',
          phone: '9876543210',
          pincode: '110001',
          houseBuilding: '1',
          streetArea: 'Street',
          city: 'Delhi',
          state: 'Delhi',
          label: 'Home',
        },
        paymentMethod: 'Online Payment',
      },
    ];

    assert.equal(isProductEligibleForReview(orders, 'p1', 'buyer@example.com'), false);
    assert.equal(
      getEligibleProductsForReview(orders, [], sampleProducts, 'buyer@example.com').length,
      0
    );

    orders[0].status = 'Completed';
    assert.equal(isProductEligibleForReview(orders, 'p1', 'buyer@example.com'), true);
    assert.equal(
      getEligibleProductsForReview(orders, [], sampleProducts, 'buyer@example.com').length,
      1
    );
  });

  it('publishes ratings immediately, recalculates averages, blocks duplicates & unauthorized edits, and excludes admin-hidden ratings', async () => {
    const fakeCols = createFakeReviewCols();
    const nowIso = new Date().toISOString();
    const userByToken: Record<string, AuthRequest['auth']> = {
      buyer1: {
        user: {
          id: 'usr_buyer1',
          uid: null,
          name: 'Ananya',
          email: 'ananya@example.com',
          phone: '9876543210',
          role: 'customer',
          providersJson: '["email-otp"]',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        sessionId: 'ses_1',
        via: 'cookie',
      },
      buyer2: {
        user: {
          id: 'usr_buyer2',
          uid: null,
          name: 'Kabir',
          email: 'kabir@example.com',
          phone: '9876543211',
          role: 'customer',
          providersJson: '["email-otp"]',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        sessionId: 'ses_2',
        via: 'cookie',
      },
      nonbuyer: {
        user: {
          id: 'usr_nonbuyer',
          uid: null,
          name: 'Neha',
          email: 'neha@example.com',
          phone: '9876543212',
          role: 'customer',
          providersJson: '["email-otp"]',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        sessionId: 'ses_3',
        via: 'cookie',
      },
    };

    const mockAuthGuard: RequestHandler = (req, res, next) => {
      const token = (req.headers['x-test-user'] as string | undefined) ?? '';
      const auth = userByToken[token];
      if (!auth) {
        res.status(401).json({ code: 'UNAUTHORIZED', message: 'Sign in required.' });
        return;
      }
      (req as AuthRequest).auth = auth;
      next();
    };

    const app = express();
    app.use(express.json());
    app.use(
      '/api/reviews',
      createReviewRouter({
        getCols: async () => fakeCols as unknown as MongoCollections,
        runMongoTransaction: async (fn) =>
          fn(undefined as unknown as Parameters<Parameters<typeof import('../db/mongodb.ts').runMongoTransaction>[0]>[0]),
        requireAuthMiddleware: mockAuthGuard,
        rateLimitMiddleware: (_req, _res, next) => next(),
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Unauthenticated rating submission rejected
      const unauthRes = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: 'makhana-sour-cream-onion',
          orderId: 'BJ-1001',
          rating: 5,
        }),
      });
      assert.equal(unauthRes.status, 401);

      // 2. Customer with non-completed (Processing) order cannot rate
      const nonCompletedRes = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'nonbuyer',
        },
        body: JSON.stringify({
          productId: 'makhana-sour-cream-onion',
          orderId: 'BJ-1003',
          rating: 5,
        }),
      });
      assert.equal(nonCompletedRes.status, 403);

      // 3. Buyer1 cannot use Buyer2's Completed order ID
      const wrongOrderOwnerRes = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer1',
        },
        body: JSON.stringify({
          productId: 'makhana-sour-cream-onion',
          orderId: 'BJ-1002',
          rating: 5,
        }),
      });
      assert.equal(wrongOrderOwnerRes.status, 403);

      // 4. Buyer1 submits 5-star rating on Completed order -> immediately Approved & counted!
      const createRes1 = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer1',
        },
        body: JSON.stringify({
          productId: 'makhana-sour-cream-onion',
          orderId: 'BJ-1001',
          rating: 5,
        }),
      });
      assert.equal(createRes1.status, 201);
      const createBody1 = (await createRes1.json()) as {
        review: { id: string; status: string; rating: number; verifiedPurchase: boolean; comment?: string };
        productRating: { averageRating: number; reviewCount: number };
      };
      assert.equal(createBody1.review.status, 'Approved');
      assert.equal(createBody1.review.rating, 5);
      assert.equal(createBody1.review.verifiedPurchase, true);
      assert.equal(createBody1.review.comment, undefined);
      assert.deepEqual(createBody1.productRating, {
        productId: 'makhana-sour-cream-onion',
        averageRating: 5,
        reviewCount: 1,
      });

      // 5. Duplicate rating submission for same user + product is rejected (409)
      const dupRes = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer1',
        },
        body: JSON.stringify({
          productId: 'makhana-sour-cream-onion',
          orderId: 'BJ-1001',
          rating: 4,
        }),
      });
      assert.equal(dupRes.status, 409);

      // 6. Buyer2 submits 3-star rating -> average becomes (5+3)/2 = 4.0 across 2 ratings
      const createRes2 = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer2',
        },
        body: JSON.stringify({
          productId: 'makhana-sour-cream-onion',
          orderId: 'BJ-1002',
          rating: 3,
        }),
      });
      assert.equal(createRes2.status, 201);
      const createBody2 = (await createRes2.json()) as {
        review: { id: string };
        productRating: { averageRating: number; reviewCount: number };
      };
      assert.deepEqual(createBody2.productRating, {
        productId: 'makhana-sour-cream-onion',
        averageRating: 4,
        reviewCount: 2,
      });

      // 7. Buyer2 cannot edit Buyer1's rating
      const hijackRes = await fetch(`${baseUrl}/api/reviews/${createBody1.review.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer2',
        },
        body: JSON.stringify({ rating: 1 }),
      });
      assert.equal(hijackRes.status, 404);

      // 8. Buyer1 updates their own rating 5 -> 4, remaining Approved -> average becomes (4+3)/2 = 3.5
      const editRes = await fetch(`${baseUrl}/api/reviews/${createBody1.review.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer1',
        },
        body: JSON.stringify({ rating: 4 }),
      });
      assert.equal(editRes.status, 200);
      const editBody = (await editRes.json()) as {
        review: { status: string; rating: number };
        productRating: { averageRating: number; reviewCount: number };
      };
      assert.equal(editBody.review.status, 'Approved');
      assert.equal(editBody.review.rating, 4);
      assert.deepEqual(editBody.productRating, {
        productId: 'makhana-sour-cream-onion',
        averageRating: 3.5,
        reviewCount: 2,
      });

      // 9. Admin hides Buyer2's 3-star rating -> excluded from live average & count (becomes 4.0 from 1 rating)
      await fakeCols.reviews.findOneAndUpdate(
        { id: createBody2.review.id },
        { $set: { status: 'Rejected', moderationNote: 'Suspicious pattern' } }
      );
      const afterHide = await computeLiveProductRatingSummary(
        'makhana-sour-cream-onion',
        fakeCols as unknown as Pick<MongoCollections, 'reviews' | 'users'>
      );
      assert.deepEqual(afterHide.productRating, {
        productId: 'makhana-sour-cream-onion',
        averageRating: 4,
        reviewCount: 1,
      });
      assert.equal(afterHide.summary.distribution[3], 0);
      assert.equal(afterHide.summary.distribution[4], 1);

      // 10. Buyer2 cannot bypass admin hide by calling PATCH on a hidden rating
      const blockedSelfRestore = await fetch(
        `${baseUrl}/api/reviews/${createBody2.review.id}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'x-test-user': 'buyer2',
          },
          body: JSON.stringify({ rating: 5 }),
        }
      );
      assert.equal(blockedSelfRestore.status, 403);

      // 11. Admin restores Buyer2's rating -> included again in live average & count
      await fakeCols.reviews.findOneAndUpdate(
        { id: createBody2.review.id },
        { $set: { status: 'Approved' } }
      );
      const afterRestore = await computeLiveProductRatingSummary(
        'makhana-sour-cream-onion',
        fakeCols as unknown as Pick<MongoCollections, 'reviews' | 'users'>
      );
      assert.deepEqual(afterRestore.productRating, {
        productId: 'makhana-sour-cream-onion',
        averageRating: 3.5,
        reviewCount: 2,
      });

      // 12. Public aggregation helpers match zero-fake-default rules
      const emptyStats = aggregateApprovedReviewStatsByProduct([]);
      assert.equal(emptyStats['makhana-sour-cream-onion'], undefined);
      const emptySummary = calculateProductReviewSummary('unrated-product', []);
      assert.equal(emptySummary.averageRating, 0);
      assert.equal(emptySummary.totalReviews, 0);

      // 13. GET /api/reviews/my returns accurate eligibility & submitted ratings
      const myBuyer1Res = await fetch(`${baseUrl}/api/reviews/my`, {
        headers: { 'x-test-user': 'buyer1' },
      });
      assert.equal(myBuyer1Res.status, 200);
      const myBuyer1Body = (await myBuyer1Res.json()) as {
        reviews: Array<{ productId: string; rating: number }>;
        eligibleItems: Array<{ productId: string; existingReview?: { rating: number } }>;
      };
      assert.equal(myBuyer1Body.reviews.length, 1);
      assert.equal(myBuyer1Body.eligibleItems.length, 1);
      assert.equal(myBuyer1Body.eligibleItems[0].existingReview?.rating, 4);

      const myNonBuyerRes = await fetch(`${baseUrl}/api/reviews/my`, {
        headers: { 'x-test-user': 'nonbuyer' },
      });
      assert.equal(myNonBuyerRes.status, 200);
      const myNonBuyerBody = (await myNonBuyerRes.json()) as {
        reviews: unknown[];
        eligibleItems: unknown[];
      };
      assert.equal(myNonBuyerBody.reviews.length, 0);
      assert.equal(myNonBuyerBody.eligibleItems.length, 0);

      // 14. Security hardening: unknown products, NoSQL operator injection, oversized IDs, and snooze guards
      const noSqlRes = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer1',
        },
        body: JSON.stringify({
          productId: { $ne: '' },
          orderId: 'BJ-1001',
          rating: 5,
        }),
      });
      assert.equal(noSqlRes.status, 400);

      const unknownProductSnooze = await fetch(`${baseUrl}/api/reviews/snooze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer1',
        },
        body: JSON.stringify({ productId: 'non-existent-product' }),
      });
      assert.equal(unknownProductSnooze.status, 404);

      const validSnooze = await fetch(`${baseUrl}/api/reviews/snooze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer1',
        },
        body: JSON.stringify({ productId: 'makhana-sour-cream-onion' }),
      });
      assert.equal(validSnooze.status, 200);

      const oversizedPatch = await fetch(
        `${baseUrl}/api/reviews/${'a'.repeat(129)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'x-test-user': 'buyer1',
          },
          body: JSON.stringify({ rating: 5 }),
        }
      );
      assert.equal(oversizedPatch.status, 400);

      // 15. Editing a rating linked to a reverted/released order is blocked
      await fakeCols.orders.findOneAndUpdate(
        { id: 'BJ-1001' },
        { $set: { status: 'Processing' } }
      );
      const editAfterRevert = await fetch(`${baseUrl}/api/reviews/${createBody1.review.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user': 'buyer1',
        },
        body: JSON.stringify({ rating: 5 }),
      });
      assert.equal(editAfterRevert.status, 403);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

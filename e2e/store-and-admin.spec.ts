import { expect, test, type Page, type Route } from '@playwright/test';

const BASE_SETTINGS = {
  storeName: 'Barely Junk',
  supportEmail: 'Info.barelyjunk.co@gmail.com',
  supportPhone: '+91 8320462841',
  supportHours: 'Everyday · 9:00 AM – 9:00 PM',
  deliveryFeeRupees: 40,
  freeDeliveryThresholdRupees: 299,
  handlingFeeRupees: 2,
  minOrderValueRupees: 0,
  onlineReservationTtlMinutes: 15,
  lowStockThreshold: 10,
  estimatedDispatchHours: 24,
  enableOnlinePayment: true,
  isStoreOpen: true,
  closureNotice: 'We are temporarily paused for restocking.',
  legalEntityName: '',
  businessAddress: '',
  gstin: '',
  fssaiLicense: '',
  grievanceOfficerName: '',
  grievanceOfficerEmail: '',
  gstEnabled: false,
  gstRatePercent: 0,
  hsnCode: '',
  pricesIncludeGst: true,
  serviceabilityMode: 'all',
  serviceablePincodesText: '',
  updatedAt: '2026-12-16T12:00:00.000Z',
};

const SAMPLE_PRODUCTS = [
  {
    id: 'makhana-peri-peri',
    slug: 'roasted-makhana-peri-peri',
    name: 'Peri Peri Roasted Makhana',
    shortName: 'Peri Peri Makhana',
    category: 'Makhana',
    subcategory: 'Spicy',
    inStock: true,
    isActive: true,
    shortDescription: 'Crisp slow-roasted fox nuts dusted with zesty peri peri spice.',
    fullDescription: 'Clean-ingredient fox nuts roasted in cold-pressed oil with zero palm oil.',
    ingredients: 'Fox nuts, cold-pressed sunflower oil, peri peri spice mix, rock salt',
    image: '/assets/products/makhana-bowl.jpg',
    gallery: ['/assets/products/makhana-bowl.jpg'],
    prices: {
      '50g': { price: 85, mrp: 99, stockCount: 25, isAvailable: true },
      '100g': { price: 159, mrp: 185, stockCount: 30, isAvailable: true },
      '200g': { price: 295, mrp: 340, stockCount: 18, isAvailable: true },
    },
    availableSizes: ['50g', '100g', '200g'],
    defaultSize: '100g',
    isBestSeller: true,
    isNew: false,
    popularityScore: 95,
    dietary: ['Roasted', 'Zero Palm Oil'],
    nutrition: [{ label: 'Protein', value: '9.5g / 100g' }],
    averageRating: 4.8,
    reviewCount: 14,
  },
  {
    id: 'chips-classic-salted',
    slug: 'potato-chips-classic-salted',
    name: 'Himalayan Pink Salt Potato Chips',
    shortName: 'Classic Salted Chips',
    category: 'Chips',
    subcategory: 'Classic',
    inStock: true,
    isActive: true,
    shortDescription: 'Crisp small-batch potato chips lightly seasoned with pink salt.',
    fullDescription: 'Farm-grown potatoes kettle-cooked in small batches with zero palm oil.',
    ingredients: 'Potatoes, cold-pressed sunflower oil, Himalayan pink salt',
    image: '/assets/products/classic-salted.jpg',
    gallery: ['/assets/products/classic-salted.jpg'],
    prices: {
      '50g': { price: 45, mrp: 55, stockCount: 20, isAvailable: true },
      '100g': { price: 89, mrp: 105, stockCount: 25, isAvailable: true },
    },
    availableSizes: ['50g', '100g'],
    defaultSize: '100g',
    isBestSeller: false,
    isNew: true,
    popularityScore: 88,
    dietary: ['Zero Palm Oil'],
    nutrition: [{ label: 'Energy', value: '510 kcal / 100g' }],
    averageRating: 4.6,
    reviewCount: 8,
  },
];

async function jsonResponse(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

async function setupMockApi(
  page: Page,
  options: {
    admin?: boolean;
    products?: Array<Record<string, unknown>>;
    onPatchSettings?: (payload: Record<string, unknown>) => void;
    onGetSettings?: () => void;
    onCreateProduct?: (payload: Record<string, unknown>) => void;
    onUpdateProduct?: (productId: string, payload: Record<string, unknown>) => void;
    onDeleteProduct?: (productId: string) => void;
    failState?: {
      orders?: boolean;
      refunds?: boolean;
      customers?: boolean;
    };
  } = {}
) {
  let currentSettings = { ...BASE_SETTINGS };
  const catalogProducts = [...(options.products ?? SAMPLE_PRODUCTS)] as Array<Record<string, unknown>>;

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();

    if (pathname === '/api/status') {
      return jsonResponse(route, {
        ok: true,
        databaseConfigured: true,
        smtpConfigured: true,
        emailOtpReady: true,
      });
    }

    if (pathname === '/api/store/visit') {
      return jsonResponse(route, { ok: true });
    }

    if (pathname === '/api/store/settings') {
      options.onGetSettings?.();
      return jsonResponse(route, {
        settings: currentSettings,
        cashfreeConfigured: true,
        cashfreeEnvironment: 'production',
      });
    }

    if (pathname === '/api/products') {
      return jsonResponse(route, { products: catalogProducts });
    }

    if (pathname === '/api/auth/me') {
      if (options.admin) {
        return jsonResponse(route, {
          authenticated: true,
          user: {
            id: 'usr_admin_1',
            name: 'Anuj Admin',
            email: 'anujkumar19043@gmail.com',
            phone: '+91 8320462841',
            role: 'admin',
            providers: ['google'],
          },
        });
      }
      return jsonResponse(route, { authenticated: false, user: null });
    }

    if (pathname === '/api/orders/mine' || pathname === '/api/addresses' || pathname === '/api/reviews/mine') {
      return jsonResponse(route, { orders: [], addresses: [], reviews: [], eligibleItems: [] });
    }

    if (pathname.startsWith('/api/reviews/product/')) {
      return jsonResponse(route, {
        summary: {
          productId: 'makhana-peri-peri',
          averageRating: 4.8,
          totalReviews: 0,
          distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
          reviews: [],
        },
      });
    }

    if (pathname === '/api/admin/overview') {
      return jsonResponse(route, {
        metrics: {
          totalVisitorsCount: 120,
          totalVisitsCount: 340,
          totalSalesCount: 8,
          totalUnitsSold: 19,
          pendingOrdersCount: 1,
          totalRevenueRupees: 2800,
          netRevenueRupees: 2800,
          grossRevenueRupees: 2800,
          totalRefundedRupees: 0,
          paidOrdersCount: 8,
          totalOrdersCount: 8,
          ordersByStatus: {
            'Order Placed': 1,
            Processing: 2,
            Dispatched: 1,
            Completed: 4,
            Cancelled: 0,
          },
          monthlyRevenues: [],
          pendingReviewsCount: 0,
          approvedReviewsCount: 4,
          lowStockVariantsCount: 0,
          outOfStockVariantsCount: 0,
          outOfStockProductsCount: 0,
          shortageOrdersCount: 0,
          totalCustomersCount: 5,
          lowStockThreshold: 10,
          lowStockAlerts: [],
        },
      });
    }

    if (pathname === '/api/admin/orders') {
      const hasFilteredStatus = url.searchParams.get('status') === 'Processing';
      if (options.failState?.orders && hasFilteredStatus) {
        return jsonResponse(route, { code: 'DB_ERROR', message: 'Simulated orders fetch error' }, 500);
      }
      return jsonResponse(route, {
        orders: [],
        pagination: { page: 1, limit: 50, totalCount: 0, totalPages: 1 },
      });
    }

    if (pathname === '/api/admin/refunds') {
      const hasFilteredRefund = url.searchParams.get('filter') === 'Refundable';
      if (options.failState?.refunds && hasFilteredRefund) {
        return jsonResponse(route, { code: 'DB_ERROR', message: 'Simulated refunds fetch error' }, 500);
      }
      return jsonResponse(route, {
        refunds: [],
        pagination: { page: 1, limit: 50, totalCount: 0, totalPages: 1 },
      });
    }

    if (pathname === '/api/admin/customers') {
      const hasFilteredCustomer = url.searchParams.get('filter') === 'PaidOrders';
      if (options.failState?.customers && hasFilteredCustomer) {
        return jsonResponse(route, { code: 'DB_ERROR', message: 'Simulated customers fetch error' }, 500);
      }
      return jsonResponse(route, {
        customers: [],
        pagination: { page: 1, limit: 50, totalCount: 0, totalPages: 1 },
      });
    }

    if (pathname === '/api/admin/inventory') {
      return jsonResponse(route, {
        variants: [],
        lowStockThreshold: 10,
        stockHistory: [],
      });
    }

    if (pathname === '/api/admin/products' && method === 'GET') {
      return jsonResponse(route, { products: catalogProducts });
    }

    if (pathname === '/api/admin/products' && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      options.onCreateProduct?.(body);
      return jsonResponse(
        route,
        {
          product: {
            ...SAMPLE_PRODUCTS[0],
            id: 'created-product-1',
            slug: 'created-product-1',
            ...body,
          },
        },
        201
      );
    }

    if (pathname.startsWith('/api/admin/products/') && method === 'PATCH') {
      const productId = pathname.replace('/api/admin/products/', '');
      const body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      options.onUpdateProduct?.(productId, body);
      const targetIndex = catalogProducts.findIndex((p) => p.id === productId);
      const existing =
        (targetIndex >= 0 ? catalogProducts[targetIndex] : catalogProducts[0]) ?? SAMPLE_PRODUCTS[0];

      const existingPrices = ((existing.prices ?? {}) as Record<
        string,
        { price: number; mrp: number; stockCount?: number; isAvailable?: boolean }
      >);
      const nextPrices: Record<
        string,
        { price: number; mrp: number; stockCount?: number; isAvailable?: boolean }
      > = { ...existingPrices };

      const removeSizes = Array.isArray(body.removePackSizes)
        ? (body.removePackSizes as string[]).map((s) => s.trim().toLowerCase())
        : [];
      for (const existingKey of Object.keys(nextPrices)) {
        if (removeSizes.includes(existingKey.trim().toLowerCase())) {
          delete nextPrices[existingKey];
        }
      }

      if (body.prices && typeof body.prices === 'object') {
        for (const [size, val] of Object.entries(
          body.prices as Record<string, { price: number; mrp: number }>
        )) {
          nextPrices[size] = {
            price: val.price,
            mrp: val.mrp,
            stockCount: existingPrices[size]?.stockCount ?? 25,
            isAvailable: true,
          };
        }
      }

      const nextAvailableSizes = Object.keys(nextPrices);
      const requestedDefault =
        typeof body.defaultSize === 'string' ? body.defaultSize : String(existing.defaultSize ?? '');
      const nextDefaultSize = nextAvailableSizes.includes(requestedDefault)
        ? requestedDefault
        : (nextAvailableSizes[0] ?? requestedDefault);

      const updated = {
        ...existing,
        ...body,
        prices: nextPrices,
        availableSizes: nextAvailableSizes,
        defaultSize: nextDefaultSize,
        id: productId,
      };
      if (targetIndex >= 0) {
        catalogProducts[targetIndex] = updated;
      }
      return jsonResponse(route, { product: updated });
    }

    if (pathname.startsWith('/api/admin/products/') && method === 'DELETE') {
      const productId = pathname.replace('/api/admin/products/', '');
      options.onDeleteProduct?.(productId);
      const targetIndex = catalogProducts.findIndex((p) => p.id === productId);
      if (targetIndex >= 0) {
        catalogProducts.splice(targetIndex, 1);
      }
      return jsonResponse(route, { deleted: true, productId });
    }

    if (pathname === '/api/admin/categories') {
      return jsonResponse(route, { categories: [] });
    }

    if (pathname === '/api/admin/reviews') {
      return jsonResponse(route, { reviews: [] });
    }

    if (pathname === '/api/admin/audit-logs') {
      return jsonResponse(route, { auditLogs: [] });
    }

    if (pathname === '/api/admin/settings' && method === 'GET') {
      return jsonResponse(route, {
        settings: currentSettings,
        cashfreeConfigured: true,
        cashfreeEnvironment: 'production',
      });
    }

    if (pathname === '/api/admin/settings' && method === 'PATCH') {
      const body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      options.onPatchSettings?.(body);
      currentSettings = {
        ...currentSettings,
        ...body,
        updatedAt: '2026-12-17T12:30:00.000Z',
      } as typeof currentSettings;
      return jsonResponse(route, {
        settings: currentSettings,
        cashfreeConfigured: true,
        cashfreeEnvironment: 'production',
      });
    }

    return jsonResponse(route, { ok: true });
  });
}

test.describe('Barely Junk Storefront & Admin E2E (Mocked APIs)', () => {
  test('renders storefront, navigates to product/cart cleanly, and excludes bracketed Terms placeholders', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await setupMockApi(page);
    await page.goto('/');

    await expect(page.getByText('What We Sell').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Popcorns', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Namkeen', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Wafers', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Chocolate', exact: true })).toHaveCount(0);

    await page.goto('/terms');
    const termsContent = await page.locator('main').innerText();
    expect(termsContent).not.toContain('[Pending');
    expect(termsContent).not.toContain('Barely Junk And Company Private Limited');

    await page.goto('/shop');
    await expect(page.getByRole('heading', { name: 'Peri Peri Roasted Makhana' })).toBeVisible();
    await page.getByRole('heading', { name: 'Peri Peri Roasted Makhana' }).click();

    await expect(page.getByRole('button', { name: /add to/i }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Description', exact: true })).toHaveCount(0);
    await expect(page.getByText('Approximate values per 100g serving')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Nutritional Info', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /add to/i }).first().click();

    await page.goto('/cart');
    await expect(page.getByText('Peri Peri').first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('enforces GitHub-style Enable Editing workflow in Admin Settings with Cancel & Save sync', async ({
    page,
  }) => {
    let patchPayload: Record<string, unknown> | null = null;
    let storeSettingsFetchCount = 0;

    await setupMockApi(page, {
      admin: true,
      onPatchSettings: (payload) => {
        patchPayload = payload;
      },
      onGetSettings: () => {
        storeSettingsFetchCount += 1;
      },
    });

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Operations Console' })).toBeVisible();

    await page.locator('aside').getByRole('button', { name: /Store Settings/i }).click();

    await expect(page.getByText('View Mode (Read-Only)')).toBeVisible();
    const enableBtn = page.getByRole('button', { name: 'Enable Editing' }).first();
    await expect(enableBtn).toBeVisible();

    const fieldset = page.locator('form fieldset');
    const storeNameInput = fieldset.locator('input[type="text"]').first();
    const supportHoursInput = fieldset.locator('input[type="text"]').nth(2);
    await expect(fieldset).toHaveAttribute('disabled', '');
    await expect(storeNameInput).toBeDisabled();

    // Enable editing, modify store name, then Cancel -> restores original & returns to View Mode
    await enableBtn.click();
    await expect(page.getByText('Editing Mode')).toBeVisible();
    await expect(storeNameInput).toBeEnabled();

    await storeNameInput.fill('Barely Junk Modified Draft');
    await expect(page.getByText('Unsaved changes')).toBeVisible();

    await page.getByRole('button', { name: 'Cancel' }).first().click();
    await expect(page.getByText('View Mode (Read-Only)')).toBeVisible();
    await expect(storeNameInput).toBeDisabled();
    await expect(storeNameInput).toHaveValue('Barely Junk');

    // Re-enable editing, update Support Hours, Save Changes -> persists via PATCH & revalidates GET /api/store/settings
    const fetchesBeforeSave = storeSettingsFetchCount;
    await page.getByRole('button', { name: 'Enable Editing' }).first().click();
    await expect(supportHoursInput).toBeEnabled();
    await supportHoursInput.fill('Mon–Sun · 8:00 AM – 10:00 PM');

    await page.getByRole('button', { name: 'Save Changes' }).first().click();

    await expect(page.getByText('View Mode (Read-Only)')).toBeVisible();
    await expect(storeNameInput).toBeDisabled();
    expect(patchPayload).not.toBeNull();
    expect(patchPayload?.supportHours).toBe('Mon–Sun · 8:00 AM – 10:00 PM');
    expect(storeSettingsFetchCount).toBeGreaterThan(fetchesBeforeSave);
  });

  test('renders visible error banners with Retry recovery on Admin Orders, Refunds, and Customers tabs', async ({
    page,
  }) => {
    const failState = { orders: true, refunds: true, customers: true };
    await setupMockApi(page, {
      admin: true,
      failState,
    });

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Operations Console' })).toBeVisible();

    // Orders tab error + retry
    await page.locator('aside').getByRole('button', { name: /Orders/i }).click();
    await page.getByRole('button', { name: 'Processing', exact: true }).click();
    const ordersAlert = page.getByRole('alert').filter({ hasText: 'Simulated orders fetch error' });
    await expect(ordersAlert).toBeVisible({ timeout: 10000 });
    failState.orders = false;
    await ordersAlert.getByRole('button', { name: 'Retry' }).click();
    await expect(ordersAlert).toBeHidden();

    // Refunds tab error + retry
    await page.locator('aside').getByRole('button', { name: /Refunds/i }).click();
    await page.getByRole('button', { name: 'Refundable Balance' }).click();
    const refundsAlert = page.getByRole('alert').filter({ hasText: 'Simulated refunds fetch error' });
    await expect(refundsAlert).toBeVisible({ timeout: 10000 });
    failState.refunds = false;
    await refundsAlert.getByRole('button', { name: 'Retry' }).click();
    await expect(refundsAlert).toBeHidden();

    // Customers tab error + retry
    await page.locator('aside').getByRole('button', { name: /Customers/i }).click();
    await page.getByRole('button', { name: 'With Paid Orders' }).click();
    const customersAlert = page
      .getByRole('alert')
      .filter({ hasText: 'Simulated customers fetch error' });
    await expect(customersAlert).toBeVisible({ timeout: 10000 });
    failState.customers = false;
    await customersAlert.getByRole('button', { name: 'Retry' }).click();
    await expect(customersAlert).toBeHidden();
  });

  test('browsing multiple product pages does not stack redundant entries in browser history', async ({
    page,
  }) => {
    await setupMockApi(page);
    await page.goto('/');
    await expect(page.getByText('What We Sell').first()).toBeVisible();

    const initialLength = await page.evaluate(() => window.history.length);

    // Home -> Categories (/shop)
    await page.getByRole('button', { name: /Shop Now/i }).click();
    await expect(page).toHaveURL(/\/shop/);

    // Product cards should not show shortDescription on Categories grid
    await expect(
      page.getByText('Crisp slow-roasted fox nuts dusted with zesty peri peri spice.')
    ).toHaveCount(0);

    // Add Product 1 to cart on /shop so we can switch to it directly from the Cart Drawer later
    await page.getByRole('button', { name: /Add Peri Peri Makhana to cart/i }).click();

    // Visit Product 1 -> Back button -> Visit Product 2 -> Switch to Product 1 via Cart Drawer
    await page.getByRole('heading', { name: 'Peri Peri Roasted Makhana' }).click();
    await expect(page).toHaveURL(/\/product\/roasted-makhana-peri-peri/);
    await expect(page.getByRole('button', { name: /Back to Categories/i })).toHaveCount(0);

    await page.goBack();
    await expect(page).toHaveURL(/\/shop/);

    await page.getByRole('heading', { name: 'Himalayan Pink Salt Potato Chips' }).click();
    await expect(page).toHaveURL(/\/product\/potato-chips-classic-salted/);

    // Switch directly to Product 1 via Cart Drawer while on Product 2 (replaces entry in-place)
    await page.getByRole('button', { name: /Shopping cart with 1 item/i }).first().click();
    await page.getByRole('button', { name: 'Peri Peri Roasted Makhana' }).last().click();
    await expect(page).toHaveURL(/\/product\/roasted-makhana-peri-peri/);

    // At most 2 entries added beyond initial Home entry (/shop + current /product)
    const lengthAfterMultipleProducts = await page.evaluate(() => window.history.length);
    expect(lengthAfterMultipleProducts - initialLength).toBeLessThanOrEqual(2);

    // First browser Back returns directly to Categories (/shop), skipping Product 2
    await page.goBack();
    await expect(page).toHaveURL(/\/shop/);

    // Second browser Back returns directly to Home (/)
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });

  test('displays All category products in balanced mixed order while keeping category filters exact', async ({
    page,
  }) => {
    await setupMockApi(page);
    const groupedCatalog = [
      ...Array.from({ length: 4 }, (_, i) => ({
        ...SAMPLE_PRODUCTS[0],
        id: `makhana-${i + 1}`,
        slug: `makhana-${i + 1}`,
        name: `Makhana Flavour ${i + 1}`,
        shortName: `Makhana ${i + 1}`,
        category: 'Makhana',
        popularityScore: 95 - i,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        ...SAMPLE_PRODUCTS[1],
        id: `chips-${i + 1}`,
        slug: `chips-${i + 1}`,
        name: `Chips Flavour ${i + 1}`,
        shortName: `Chips ${i + 1}`,
        category: 'Chips',
        popularityScore: 90 - i,
      })),
      {
        ...SAMPLE_PRODUCTS[0],
        id: 'nuts-1',
        slug: 'nuts-1',
        name: 'Roasted Almonds',
        shortName: 'Almonds',
        category: 'Nuts',
        popularityScore: 88,
      },
      {
        ...SAMPLE_PRODUCTS[0],
        id: 'protein-bar-1',
        slug: 'protein-bar-1',
        name: 'Cacao Protein Crunch',
        shortName: 'Protein Crunch',
        category: 'Protein Bars',
        popularityScore: 80,
      },
    ];

    await page.route('**/api/products', async (route) => {
      await jsonResponse(route, { products: groupedCatalog });
    });

    await page.goto('/shop');
    const cardHeadings = page.locator('h3');
    await expect(cardHeadings).toHaveCount(9);

    const renderedTitles = await cardHeadings.allTextContents();
    // First 4 cards must represent all 4 distinct categories rather than 4 Makhana items in a row
    const firstFourCategories = renderedTitles.slice(0, 4).map((title) => {
      if (title.startsWith('Makhana')) return 'Makhana';
      if (title.startsWith('Chips')) return 'Chips';
      if (title.includes('Almonds')) return 'Nuts';
      return 'Protein Bars';
    });
    expect(new Set(firstFourCategories).size).toBe(4);

    // Individual category filter still shows only that category's products
    await page
      .getByRole('navigation', { name: 'Product categories' })
      .getByRole('button', { name: 'Makhana', exact: true })
      .click();
    await expect(cardHeadings).toHaveCount(4);
    const makhanaOnlyTitles = await cardHeadings.allTextContents();
    expect(makhanaOnlyTitles.every((title) => title.startsWith('Makhana'))).toBe(true);
  });

  test('supports multiline Enter in Admin Nutrition info without auto-submitting product form', async ({
    page,
  }) => {
    let createdPayload: Record<string, unknown> | null = null;
    await setupMockApi(page, {
      admin: true,
      onCreateProduct: (payload) => {
        createdPayload = payload;
      },
    });

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Operations Console' })).toBeVisible();

    await page.locator('aside').getByRole('button', { name: /Products/i }).click();
    await page.getByRole('button', { name: 'Add Product' }).click();

    await page.locator('#product-name-input').fill('Makhana Achaari');
    await page.locator('#product-subcategory-field').fill('Achaari');
    await page
      .locator('#product-short-desc-input')
      .fill('Tangy roasted lotus seeds dusted in traditional achaari spices.');

    const nutritionField = page.locator('#product-nutrition-input');
    await nutritionField.click();
    await nutritionField.type('Energy: 410 kcal');
    await nutritionField.press('Enter');
    await nutritionField.type('Protein: 9.5 g');

    // Pressing Enter inside Nutrition info must insert a newline and NOT submit the form
    expect(createdPayload).toBeNull();
    await expect(nutritionField).toHaveValue('Energy: 410 kcal\nProtein: 9.5 g');

    // Fill required pack prices and MRP, then submit explicitly via Save button
    const priceInputs = page.locator('input[placeholder="Selling Price"]');
    const mrpInputs = page.locator('input[placeholder="MRP"]');
    await priceInputs.nth(0).fill('59');
    await mrpInputs.nth(0).fill('75');
    await priceInputs.nth(1).fill('99');
    await mrpInputs.nth(1).fill('120');
    await page.getByRole('button', { name: 'Create Product', exact: true }).click();

    await expect.poll(() => createdPayload).not.toBeNull();
    expect(createdPayload?.nutrition).toEqual([
      { label: 'Energy', per100g: '410 kcal' },
      { label: 'Protein', per100g: '9.5 g' },
    ]);
  });

  test('opens Edit Product in a centered modal preserving scroll position and clearly separate from Add New Product', async ({
    page,
  }) => {
    const manyProducts = Array.from({ length: 16 }, (_, idx) => ({
      ...SAMPLE_PRODUCTS[idx % 2],
      id: `snack-item-${idx + 1}`,
      slug: `snack-item-${idx + 1}`,
      name: `Snack Item ${idx + 1}`,
      shortName: `Snack ${idx + 1}`,
      nutrition: [{ label: 'Energy', per100g: `${400 + idx} kcal` }],
    }));

    let updatedCall: { id: string; payload: Record<string, unknown> } | null = null;
    await setupMockApi(page, {
      admin: true,
      products: manyProducts,
      onUpdateProduct: (id, payload) => {
        updatedCall = { id, payload };
      },
    });

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Operations Console' })).toBeVisible();
    await page.locator('aside').getByRole('button', { name: /Products/i }).click();

    // 1. Add New Product opens in a large centered modal with Create Product action
    await page.getByRole('button', { name: 'Add Product' }).click();
    const addDialog = page.getByRole('dialog');
    await expect(addDialog).toBeVisible();
    await expect(addDialog.getByRole('heading', { name: 'Add New Product' })).toBeVisible();
    await expect(addDialog.getByRole('button', { name: 'Create Product' })).toBeVisible();
    await addDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(addDialog).toHaveCount(0);

    // 2. Scroll near bottom product card and click Edit
    const lastCard = page.locator('article').filter({ hasText: 'Snack Item 16' });
    await lastCard.scrollIntoViewIfNeeded();
    const scrollBeforeOpen = await page.evaluate(() => window.scrollY);
    expect(scrollBeforeOpen).toBeGreaterThan(300);

    await lastCard.getByRole('button', { name: 'Edit' }).click();

    // 3. Dedicated centered Edit Product modal opens in current viewport with exact title
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: 'Edit Product – Snack Item 16' })
    ).toBeVisible();
    await expect(dialog.locator('#product-name-input')).toHaveValue('Snack Item 16');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save Changes' })).toBeVisible();

    const viewport = page.viewportSize()!;
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
    expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(viewport.height + 2);

    const scrollWhileOpen = await page.evaluate(() => window.scrollY);
    expect(Math.abs(scrollWhileOpen - scrollBeforeOpen)).toBeLessThan(10);

    // 4. Escape closes modal without losing page scroll position
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    const scrollAfterEscape = await page.evaluate(() => window.scrollY);
    expect(Math.abs(scrollAfterEscape - scrollBeforeOpen)).toBeLessThan(10);

    // 5. Re-open, edit details & click Save Changes -> sends PATCH, updates card, preserves scroll
    await lastCard.getByRole('button', { name: 'Edit' }).click();
    await expect(dialog).toBeVisible();
    await dialog.locator('#product-name-input').fill('Snack Item 16 Updated');
    await dialog.getByRole('button', { name: 'Save Changes' }).click();

    await expect.poll(() => updatedCall).not.toBeNull();
    expect(updatedCall?.id).toBe('snack-item-16');
    expect(updatedCall?.payload.name).toBe('Snack Item 16 Updated');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Snack Item 16 Updated' })).toBeVisible();

    const scrollAfterSave = await page.evaluate(() => window.scrollY);
    expect(Math.abs(scrollAfterSave - scrollBeforeOpen)).toBeLessThan(20);
  });

  test('deletes product directly in Admin Products without OTP verification or historical-order error', async ({
    page,
  }) => {
    const deletedIds: string[] = [];
    await setupMockApi(page, {
      admin: true,
      onDeleteProduct: (productId) => {
        deletedIds.push(productId);
      },
    });

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Operations Console' })).toBeVisible();
    await page.locator('aside').getByRole('button', { name: /Products/i }).click();

    const targetCard = page.locator('article').filter({ hasText: 'Peri Peri Roasted Makhana' });
    await expect(targetCard).toBeVisible();

    await targetCard.getByRole('button', { name: 'Delete' }).click();
    await targetCard.getByRole('button', { name: 'Confirm Delete' }).click();

    await expect.poll(() => deletedIds.length).toBe(1);
    expect(deletedIds).toEqual(['makhana-peri-peri']);
    await expect(targetCard).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'Admin Verification Required' })
    ).toHaveCount(0);
  });

  test('updates product Pack size, pricing, pending quick-add input, and details reliably after Save Changes', async ({
    page,
  }) => {
    const makhanaAchaari = {
      ...SAMPLE_PRODUCTS[0],
      id: 'makhana-achaari',
      slug: 'makhana-achaari',
      name: 'Makhana Achaari',
      shortName: 'Makhana Achaari',
      category: 'Makhana',
      subcategory: 'Achaari',
      prices: {
        '100g': { price: 150, mrp: 180, stockCount: 20, isAvailable: true },
      },
      availableSizes: ['100g'],
      defaultSize: '100g',
      nutrition: [{ label: 'Energy', per100g: '410 kcal' }],
    };

    let updatedCall: { id: string; payload: Record<string, unknown> } | null = null;
    await setupMockApi(page, {
      admin: true,
      products: [makhanaAchaari],
      onUpdateProduct: (id, payload) => {
        updatedCall = { id, payload };
      },
    });

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Operations Console' })).toBeVisible();
    await page.locator('aside').getByRole('button', { name: /Products/i }).click();

    const card = page.locator('article').filter({ hasText: 'Makhana Achaari' });
    await expect(card).toContainText('100g');

    await card.getByRole('button', { name: 'Edit' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Verify inline validation shows inside modal rather than silently failing when Selling Price is invalid
    const packInput = dialog.locator('input[aria-label="Pack size"]').first();
    const priceInput = dialog.locator('input[placeholder="Selling Price"]').first();
    const mrpInput = dialog.locator('input[placeholder="MRP"]').first();
    await priceInput.fill('0');
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Enter a valid Selling Price');
    expect(updatedCall).toBeNull();

    // Edit Pack size 100g -> 50g (with extra spaces normalized), update price & leave MRP blank -> falls back to selling price,
    // and type a second pack size into "Size & Prices" without pressing Add Pack size
    await packInput.fill('50   g');
    await priceInput.fill('99');
    await mrpInput.fill('');
    await dialog
      .locator('input[placeholder*="Size & Prices"]')
      .fill('200g 240 280');
    await dialog.locator('#product-name-input').fill('Makhana Achaari Reserve');
    await dialog.getByRole('button', { name: 'Save Changes' }).click();

    await expect.poll(() => updatedCall).not.toBeNull();
    expect(updatedCall?.id).toBe('makhana-achaari');
    expect(updatedCall?.payload.prices).toEqual({
      '50 g': { price: 99, mrp: 99 },
      '200g': { price: 240, mrp: 280 },
    });
    expect(updatedCall?.payload.removePackSizes).toEqual(['100g']);
    expect(updatedCall?.payload.defaultSize).toBe('50 g');
    expect(updatedCall?.payload.shortName).toBe('Makhana Achaari Reserve');

    await expect(dialog).toHaveCount(0);
    const updatedCard = page.locator('article').filter({ hasText: 'Makhana Achaari Reserve' });
    await expect(updatedCard).toBeVisible();
    await expect(updatedCard).toContainText('50 g');
    await expect(updatedCard).toContainText('200g');
    await expect(updatedCard).not.toContainText('100g');
  });

  test('prevents description noise in Admin & Storefront search while supporting typo-tolerant fuzzy search', async ({
    page,
  }) => {
    const searchCatalog = [
      {
        ...SAMPLE_PRODUCTS[1],
        id: 'chips-caramel',
        slug: 'chips-caramel',
        name: 'Chips Caramel',
        shortName: 'Chips Caramel',
        category: 'Chips',
        subcategory: 'Flavour',
        shortDescription: 'Crisp potato chips drizzled with sweet, buttery amber caramel.',
      },
      {
        ...SAMPLE_PRODUCTS[0],
        id: 'makhana-tomato',
        slug: 'makhana-tomato',
        name: 'Makhana Tomato',
        shortName: 'Makhana Tomato',
        category: 'Makhana',
        subcategory: 'Tomato',
        shortDescription:
          'Brings your favorite classic tomato chips flavor to healthy makhana.',
      },
      {
        ...SAMPLE_PRODUCTS[0],
        id: 'makhana-achaari',
        slug: 'makhana-achaari',
        name: 'Makhana Achaari',
        shortName: 'Makhana Achaari',
        category: 'Makhana',
        subcategory: 'Achaari',
        shortDescription: 'Bursting with the bold flavor of traditional Indian spice pickles.',
      },
      {
        ...SAMPLE_PRODUCTS[0],
        id: 'namkeen-trail-mix',
        slug: 'namkeen-peri-peri-trail-mix',
        name: 'Namkeen Peri-Peri Trail Mix',
        shortName: 'Peri-Peri Trail Mix',
        category: 'Namkeen',
        subcategory: 'Flavours',
        shortDescription:
          'A fiery blend of roasted peanuts, makhana, and crunchy lentils with peri-peri spice.',
        ingredients: 'Peanuts, Makhana, Lentils',
      },
    ];

    await setupMockApi(page, {
      admin: true,
      products: searchCatalog,
    });

    // 1. Admin Products search: "Chips" and "Makhana" never match unrelated descriptions, while typos match cleanly
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Operations Console' })).toBeVisible();
    await page.locator('aside').getByRole('button', { name: /Products/i }).click();

    const adminSearch = page.getByRole('searchbox', {
      name: 'Search product by name, flavor, or category',
    });

    await adminSearch.fill('Chips');
    await expect(page.locator('article').filter({ hasText: 'Chips Caramel' })).toBeVisible();
    await expect(page.locator('article').filter({ hasText: 'Makhana Tomato' })).toHaveCount(0);

    await adminSearch.fill('Makhana');
    await expect(page.locator('article').filter({ hasText: 'Makhana Achaari' })).toBeVisible();
    await expect(page.locator('article').filter({ hasText: 'Makhana Tomato' })).toBeVisible();
    await expect(
      page.locator('article').filter({ hasText: 'Namkeen Peri-Peri Trail Mix' })
    ).toHaveCount(0);

    // Typo search in Admin ("makahna") -> fuzzy recovery notice + accurate results
    await adminSearch.fill('makahna');
    await expect(page.getByText('Showing closest matches for')).toBeVisible();
    await expect(page.locator('article').filter({ hasText: 'Makhana Achaari' })).toBeVisible();
    await expect(
      page.locator('article').filter({ hasText: 'Namkeen Peri-Peri Trail Mix' })
    ).toHaveCount(0);

    await page.getByRole('button', { name: 'Clear product search' }).click();
    await expect(adminSearch).toHaveValue('');
    await expect(page.locator('article')).toHaveCount(4);

    // 2. Storefront Navbar live suggestions + Categories page fuzzy search
    await page.goto('/shop');
    const navSearch = page
      .getByRole('combobox', { name: 'Search Barely Junk products' })
      .first();
    await navSearch.click();
    await navSearch.fill('makahna');

    const suggestions = page.locator('#desktop-search-suggestions');
    await expect(suggestions).toBeVisible();
    await expect(suggestions).toContainText('Closest matches for “makahna”');
    await expect(suggestions).toContainText('Makhana Achaari');
    await expect(suggestions).not.toContainText('Namkeen Peri-Peri Trail Mix');

    await navSearch.press('Enter');
    await expect(page.getByRole('heading', { name: 'Makhana Achaari' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Namkeen Peri-Peri Trail Mix' })).toHaveCount(
      0
    );
  });
});

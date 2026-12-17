import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildManagedHistoryState,
  planHistoryTransition,
  readManagedHistoryState,
} from '../../../frontend/src/utils/navigationHistory.ts';

describe('Storefront Navigation History Management', () => {
  it('initializes and preserves managed trail + scroll metadata', () => {
    const fallback = readManagedHistoryState(null, 'home');
    assert.deepEqual(fallback, { bjManaged: true, bjTrail: ['home'] });

    const withScroll = buildManagedHistoryState(
      { custom: 1 },
      ['home', 'shop'],
      420
    );
    assert.equal(withScroll.custom, 1);
    assert.deepEqual(withScroll.bjTrail, ['home', 'shop']);
    assert.equal(withScroll.bjScrollY, 420);

    const parsed = readManagedHistoryState(withScroll, 'home');
    assert.equal(parsed.bjScrollY, 420);
    assert.deepEqual(parsed.bjTrail, ['home', 'shop']);
  });

  it('replaces in-place when browsing across multiple product detail pages', () => {
    const state = buildManagedHistoryState(null, ['home', 'shop', 'product']);
    const plan = planHistoryTransition({
      currentPage: 'product',
      targetPage: 'product',
      currentPath: '/product/makhana-peri-peri',
      nextPath: '/product/chips-classic-salted',
      currentState: state,
    });

    assert.equal(plan.action, 'replace');
    assert.deepEqual(plan.nextTrail, ['home', 'shop', 'product']);
  });

  it('pops back via history.go(-1) when returning from product to preceding shop entry', () => {
    const state = buildManagedHistoryState(null, ['home', 'shop', 'product']);
    const plan = planHistoryTransition({
      currentPage: 'product',
      targetPage: 'shop',
      currentPath: '/product/makhana-peri-peri',
      nextPath: '/shop',
      currentState: state,
    });

    assert.equal(plan.action, 'go');
    assert.equal(plan.delta, -1);
    assert.deepEqual(plan.nextTrail, ['home', 'shop']);
  });

  it('replaces product entry when opening Categories after landing directly on a product page', () => {
    const state = buildManagedHistoryState(null, ['product']);
    const plan = planHistoryTransition({
      currentPage: 'product',
      targetPage: 'shop',
      currentPath: '/product/makhana-peri-peri',
      nextPath: '/shop',
      currentState: state,
    });

    assert.equal(plan.action, 'replace');
    assert.deepEqual(plan.nextTrail, ['shop']);
  });

  it('replaces shop entry in-place when switching filters or resetting categories', () => {
    const state = buildManagedHistoryState(null, ['home', 'shop']);
    const plan = planHistoryTransition({
      currentPage: 'shop',
      targetPage: 'shop',
      currentPath: '/shop?category=Makhana',
      nextPath: '/shop',
      currentState: state,
    });

    assert.equal(plan.action, 'replace');
    assert.deepEqual(plan.nextTrail, ['home', 'shop']);
  });

  it('unwinds back to root Home entry when navigating to Home from Shop or Product', () => {
    const fromProductState = buildManagedHistoryState(null, ['home', 'shop', 'product']);
    const fromProductPlan = planHistoryTransition({
      currentPage: 'product',
      targetPage: 'home',
      currentPath: '/product/makhana-peri-peri',
      nextPath: '/',
      currentState: fromProductState,
    });

    assert.equal(fromProductPlan.action, 'go');
    assert.equal(fromProductPlan.delta, -2);
    assert.deepEqual(fromProductPlan.nextTrail, ['home']);

    const fromShopState = buildManagedHistoryState(null, ['home', 'shop']);
    const fromShopPlan = planHistoryTransition({
      currentPage: 'shop',
      targetPage: 'home',
      currentPath: '/shop',
      nextPath: '/',
      currentState: fromShopState,
    });

    assert.equal(fromShopPlan.action, 'go');
    assert.equal(fromShopPlan.delta, -1);
    assert.deepEqual(fromShopPlan.nextTrail, ['home']);
  });

  it('preserves standard forward push for transactional checkout and order routes', () => {
    const state = buildManagedHistoryState(null, ['home', 'shop', 'product']);
    const plan = planHistoryTransition({
      currentPage: 'product',
      targetPage: 'checkout',
      currentPath: '/product/makhana-peri-peri',
      nextPath: '/checkout',
      currentState: state,
    });

    assert.equal(plan.action, 'push');
    assert.deepEqual(plan.nextTrail, ['home', 'shop', 'product', 'checkout']);
  });
});

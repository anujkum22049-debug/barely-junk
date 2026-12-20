import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getSessionSecret, isSecureSessionSecret } from '../services/config.ts';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_SESSION_SECRET = process.env.SESSION_SECRET;

afterEach(() => {
  if (ORIGINAL_NODE_ENV === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  }

  if (ORIGINAL_SESSION_SECRET === undefined) {
    delete process.env.SESSION_SECRET;
  } else {
    process.env.SESSION_SECRET = ORIGINAL_SESSION_SECRET;
  }
});

describe('SESSION_SECRET production validation', () => {
  it('throws immediately in production when SESSION_SECRET is missing', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SESSION_SECRET;

    assert.throws(
      () => getSessionSecret(),
      /SESSION_SECRET is missing or insecure in production/
    );
  });

  it('throws immediately in production when SESSION_SECRET is whitespace or under 32 chars', () => {
    process.env.NODE_ENV = 'production';

    process.env.SESSION_SECRET = '                                ';
    assert.throws(() => getSessionSecret(), /missing or insecure/);

    process.env.SESSION_SECRET = 'too-short-31-chars-123456789012';
    assert.throws(() => getSessionSecret(), /missing or insecure/);
  });

  it('throws immediately in production for known placeholder or low-entropy secrets', () => {
    process.env.NODE_ENV = 'production';

    process.env.SESSION_SECRET = 'changeme_in_production';
    assert.throws(() => getSessionSecret(), /missing or insecure/);

    process.env.SESSION_SECRET = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    assert.throws(() => getSessionSecret(), /missing or insecure/);
  });

  it('returns the trimmed secret in production when SESSION_SECRET is strong', () => {
    process.env.NODE_ENV = 'production';
    const strongSecret = '9f8e7d6c5b4a392817263544536271809abcdef0123456789abcdef012345678';
    process.env.SESSION_SECRET = `  ${strongSecret}  `;

    assert.equal(getSessionSecret(), strongSecret);
  });

  it('preserves ephemeral secret fallback in non-production dev/test mode', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.SESSION_SECRET;

    const secretA = getSessionSecret();
    const secretB = getSessionSecret();

    assert.ok(secretA.length >= 32);
    assert.equal(secretA, secretB);
  });

  it('validates secret strength consistently via isSecureSessionSecret', () => {
    assert.equal(isSecureSessionSecret('short'), false);
    assert.equal(isSecureSessionSecret('your-session-secret'), false);
    assert.equal(isSecureSessionSecret('1111111111111111111111111111111111'), false);
    assert.equal(isSecureSessionSecret('bj_prod_8492a71d9c3e5f02'), false);
    assert.equal(isSecureSessionSecret('bj_prod_8492a71d9c3e5f02a1b2c3d4e5f60718'), true);
  });
});

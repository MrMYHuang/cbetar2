import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const requireFromHere = createRequire(import.meta.url);
const { SlidingWindowRateLimiter, isCbetaApiUrl } = requireFromHere('./rateLimiter.ts') as typeof import('./rateLimiter');

describe('SlidingWindowRateLimiter', () => {
  it('resolves the first maxRequests acquire() calls immediately', async () => {
    const limiter = new SlidingWindowRateLimiter(5, 1000);
    const start = Date.now();

    await Promise.all([
      limiter.acquire(),
      limiter.acquire(),
      limiter.acquire(),
      limiter.acquire(),
      limiter.acquire(),
    ]);

    const elapsed = Date.now() - start;
    assert.ok(elapsed < 20, `Expected immediate resolution, took ${elapsed}ms`);
    limiter.reset();
  });

  it('waits until intervalMs has elapsed for 6th and 7th acquire() calls and resolves in FIFO order', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });

    const limiter = new SlidingWindowRateLimiter(5, 1000);
    for (let i = 0; i < 5; i++) {
      await limiter.acquire();
    }

    const resolvedOrder: number[] = [];
    const p6 = limiter.acquire().then(() => resolvedOrder.push(6));
    const p7 = limiter.acquire().then(() => resolvedOrder.push(7));

    // Before 1000ms elapses, neither 6th nor 7th should have resolved.
    t.mock.timers.tick(999);
    await Promise.resolve();
    assert.deepEqual(resolvedOrder, []);

    // At 1000ms, both slots free up and resolve in FIFO order.
    t.mock.timers.tick(1);
    await Promise.all([p6, p7]);
    assert.deepEqual(resolvedOrder, [6, 7]);
    limiter.reset();
  });

  it('resolves immediately with 0 delay after an idle period > intervalMs', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });

    const limiter = new SlidingWindowRateLimiter(5, 1000);
    for (let i = 0; i < 5; i++) {
      await limiter.acquire();
    }

    // Advance past the 1000ms window without any queued requests.
    t.mock.timers.tick(1001);

    let resolved = false;
    const p = limiter.acquire().then(() => {
      resolved = true;
    });

    // Should resolve on microtask flush without advancing any timer.
    await p;
    assert.equal(resolved, true);
    limiter.reset();
  });

  it('resets tracked timestamps and pending timers on reset()', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });

    const limiter = new SlidingWindowRateLimiter(5, 1000);
    for (let i = 0; i < 5; i++) {
      await limiter.acquire();
    }
    limiter.reset();

    for (let i = 0; i < 5; i++) {
      await limiter.acquire();
    }
    limiter.reset();
  });

  it('releases staggered sliding-window slots as individual oldest timestamps expire', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });

    const limiter = new SlidingWindowRateLimiter(5, 1000);
    // 3 requests at t = 10_000
    await Promise.all([limiter.acquire(), limiter.acquire(), limiter.acquire()]);

    t.mock.timers.tick(500);
    // 2 requests at t = 10_500 (window full: 3@10_000, 2@10_500)
    await Promise.all([limiter.acquire(), limiter.acquire()]);

    const resolved: number[] = [];
    const p6 = limiter.acquire().then(() => resolved.push(6));
    const p7 = limiter.acquire().then(() => resolved.push(7));
    const p8 = limiter.acquire().then(() => resolved.push(8));
    const p9 = limiter.acquire().then(() => resolved.push(9));

    // At t = 10_999 (499ms later), oldest 3 haven't expired yet.
    t.mock.timers.tick(499);
    await Promise.resolve();
    assert.deepEqual(resolved, []);

    // At t = 11_000 (500ms after t=10_500), the 3 timestamps from t=10_000 expire, freeing 3 slots (6, 7, 8).
    t.mock.timers.tick(1);
    await Promise.all([p6, p7, p8]);
    assert.deepEqual(resolved, [6, 7, 8]);

    // 9th still waits until t = 11_500 when the 2 timestamps from t=10_500 expire.
    t.mock.timers.tick(499);
    await Promise.resolve();
    assert.deepEqual(resolved, [6, 7, 8]);

    t.mock.timers.tick(1);
    await p9;
    assert.deepEqual(resolved, [6, 7, 8, 9]);
    limiter.reset();
  });

  it('rejects invalid constructor arguments', () => {
    assert.throws(() => new SlidingWindowRateLimiter(0, 1000), RangeError);
    assert.throws(() => new SlidingWindowRateLimiter(-1, 1000), RangeError);
    assert.throws(() => new SlidingWindowRateLimiter(5, -1), RangeError);
  });
});

describe('isCbetaApiUrl', () => {
  const cbetaApiUrl = 'https://cbeta-api.mrmyh.eu.org';

  it('returns true for relative CBETA API paths', () => {
    assert.equal(isCbetaApiUrl('/juans?edition=CBETA&work_info=1&work=T0001&juan=1', cbetaApiUrl), true);
    assert.equal(isCbetaApiUrl('/catalog_entry?q=T', cbetaApiUrl), true);
    assert.equal(isCbetaApiUrl('works?work=T0001', cbetaApiUrl), true);
  });

  it('returns true for absolute CBETA API URLs', () => {
    assert.equal(isCbetaApiUrl('https://cbeta-api.mrmyh.eu.org/juans?work=T0001', cbetaApiUrl), true);
    assert.equal(isCbetaApiUrl('https://cbeta-api.mrmyh.eu.org', cbetaApiUrl), true);
  });

  it('returns false for non-CBETA URLs', () => {
    assert.equal(isCbetaApiUrl('http://localhost:5173//assets.zip', cbetaApiUrl), false);
    assert.equal(isCbetaApiUrl('http://localhost:5173//assets/icon/icon.png', cbetaApiUrl), false);
    assert.equal(
      isCbetaApiUrl(
        'https://objectstorage.ap-osaka-1.oraclecloud.com/n/axq0jpnkikfn/b/myh/o/TW-Kai-98_1-1.woff2',
        cbetaApiUrl
      ),
      false
    );
    assert.equal(isCbetaApiUrl('https://glossaries.dila.edu.tw/search.json/?type=match&dicts=dila&term=a', cbetaApiUrl), false);
    assert.equal(isCbetaApiUrl('https://bug-report.mrmyh.eu.org/bugReportMailer', cbetaApiUrl), false);
    assert.equal(isCbetaApiUrl('https://cbeta-api.mrmyh.eu.org.evil.com/juans', cbetaApiUrl), false);
  });
});

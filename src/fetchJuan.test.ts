import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const requireFromHere = createRequire(import.meta.url);
const {
  JuanCache,
  JUAN_CACHE_LRU_INDEX_KEY,
  MAX_CACHED_JUANS,
  MAX_MEMORY_JUANS,
} = requireFromHere('./utils/juanCache.ts') as typeof import('./utils/juanCache');

interface TestWork {
  title: string;
  juan: number;
  juan_list: string;
  work: string;
  vol: string;
}

interface TestEntry {
  htmlStr: string;
  workInfo: TestWork;
  lastAccessed: number;
}

type TestStoreValue = TestEntry | Record<string, number>;

function makeWork(work: string, juan: number, title = `Title ${work}-${juan}`): TestWork {
  return { title, juan, juan_list: String(juan), work, vol: 'T01' };
}

function createFakePersistence() {
  const store = new Map<string, TestStoreValue>();
  let getCalls = 0;
  let payloadGetCalls = 0;
  let metaGetCalls = 0;
  let setCalls = 0;
  let payloadSetCalls = 0;
  let metaSetCalls = 0;
  let deleteCalls = 0;
  let payloadGetKeys: string[] = [];

  return {
    store,
    payloadKeys() {
      return Array.from(store.keys()).filter((k) => k !== JUAN_CACHE_LRU_INDEX_KEY);
    },
    getEntry(key: string): TestEntry | undefined {
      return store.get(key) as TestEntry | undefined;
    },
    getMeta(): Record<string, number> | undefined {
      return store.get(JUAN_CACHE_LRU_INDEX_KEY) as Record<string, number> | undefined;
    },
    resetCounts() {
      getCalls = 0;
      payloadGetCalls = 0;
      metaGetCalls = 0;
      setCalls = 0;
      payloadSetCalls = 0;
      metaSetCalls = 0;
      deleteCalls = 0;
      payloadGetKeys = [];
    },
    get stats() {
      return {
        getCalls,
        payloadGetCalls,
        metaGetCalls,
        setCalls,
        payloadSetCalls,
        metaSetCalls,
        deleteCalls,
        payloadGetKeys: [...payloadGetKeys],
      };
    },
    persistence: {
      async get(key: string) {
        getCalls += 1;
        if (key === JUAN_CACHE_LRU_INDEX_KEY) {
          metaGetCalls += 1;
        } else {
          payloadGetCalls += 1;
          payloadGetKeys.push(key);
        }
        return store.get(key) ?? null;
      },
      async set(key: string, entry: TestStoreValue) {
        setCalls += 1;
        if (key === JUAN_CACHE_LRU_INDEX_KEY) {
          metaSetCalls += 1;
        } else {
          payloadSetCalls += 1;
        }
        store.set(key, entry);
      },
      async delete(key: string) {
        deleteCalls += 1;
        store.delete(key);
      },
      async getAllKeys() {
        return Array.from(store.keys());
      },
    },
  };
}

describe('JuanCache', () => {
  it('hits network only once when fetching the same juan twice and returns identical result', async () => {
    const fake = createFakePersistence();
    const cache = new JuanCache<TestWork>({ persistence: fake.persistence });

    let networkCalls = 0;
    const fetcher = async () => {
      networkCalls += 1;
      return {
        htmlStr: '<div><p>如是我聞</p></div>',
        workInfo: makeWork('T0001', 1, '長阿含經'),
      };
    };

    const first = await cache.fetch('T0001_juan1.html', { update: false, fetcher });
    await cache.flush();
    const second = await cache.fetch('T0001_juan1.html', { update: false, fetcher });

    assert.equal(networkCalls, 1);
    assert.deepEqual(second, first);
    assert.equal(fake.stats.payloadGetCalls, 1);
    assert.equal(fake.payloadKeys().length, 1);
  });

  it('reads from persistent cache in a fresh instance without calling network and updates only the LRU metadata index', async () => {
    const fake = createFakePersistence();
    let clock = 1000;
    const cacheA = new JuanCache<TestWork>({ persistence: fake.persistence, now: () => clock });

    const expected = {
      htmlStr: '<div>cached</div>',
      workInfo: makeWork('T0001', 1),
    };
    await cacheA.fetch('T0001_juan1.html', { update: false, fetcher: async () => expected });
    await cacheA.flush();
    const initialAccessed = fake.getMeta()!['T0001_juan1.html'];
    const initialEntryAccessed = fake.getEntry('T0001_juan1.html')!.lastAccessed;

    fake.resetCounts();
    clock = 5000;
    const cacheB = new JuanCache<TestWork>({ persistence: fake.persistence, now: () => clock });
    let networkCalls = 0;
    const fromDb = await cacheB.fetch('T0001_juan1.html', {
      update: false,
      fetcher: async () => {
        networkCalls += 1;
        return { htmlStr: '<div>new</div>', workInfo: makeWork('T0001', 1) };
      },
    });
    await cacheB.flush();

    assert.equal(networkCalls, 0);
    assert.deepEqual(fromDb, expected);
    assert.equal(fake.stats.payloadSetCalls, 0);
    assert.equal(fake.stats.metaSetCalls, 1);
    assert.ok(fake.getMeta()!['T0001_juan1.html'] > initialAccessed);
    assert.equal(fake.getEntry('T0001_juan1.html')!.lastAccessed, initialEntryAccessed);
  });

  it('bypasses both memory and persistent caches when update=true and refreshes the cached entry', async () => {
    const fake = createFakePersistence();
    const cache = new JuanCache<TestWork>({ persistence: fake.persistence });

    let version = 0;
    const fetcher = async () => {
      version += 1;
      return {
        htmlStr: `<div>v${version}</div>`,
        workInfo: makeWork('T0001', 1, `Version ${version}`),
      };
    };

    const first = await cache.fetch('T0001_juan1.html', { update: false, fetcher });
    await cache.flush();
    assert.equal(first.htmlStr, '<div>v1</div>');

    const refreshed = await cache.fetch('T0001_juan1.html', { update: true, fetcher });
    await cache.flush();
    assert.equal(version, 2);
    assert.equal(refreshed.htmlStr, '<div>v2</div>');
    assert.equal(refreshed.workInfo.title, 'Version 2');

    // Subsequent non-update read returns refreshed v2 from memory without network.
    const fromMem = await cache.fetch('T0001_juan1.html', { update: false, fetcher });
    assert.equal(version, 2);
    assert.deepEqual(fromMem, refreshed);

    // Fresh instance reading persistent store also sees refreshed v2.
    const cacheB = new JuanCache<TestWork>({ persistence: fake.persistence });
    const fromDb = await cacheB.fetch('T0001_juan1.html', { update: false, fetcher });
    assert.equal(version, 2);
    assert.deepEqual(fromDb, refreshed);
  });

  it('evicts the oldest entry when inserting the 51st distinct juan so size stays capped at MAX_CACHED_JUANS = 50', async () => {
    assert.equal(MAX_CACHED_JUANS, 50);
    const fake = createFakePersistence();
    const cache = new JuanCache<TestWork>({ persistence: fake.persistence });

    for (let i = 1; i <= 51; i++) {
      const key = `T0001_juan${i}.html`;
      await cache.fetch(key, {
        update: false,
        fetcher: async () => ({
          htmlStr: `<div>juan ${i}</div>`,
          workInfo: makeWork('T0001', i),
        }),
      });
    }
    await cache.flush();

    assert.equal(fake.payloadKeys().length, MAX_CACHED_JUANS);
    assert.equal(Object.keys(fake.getMeta()!).length, MAX_CACHED_JUANS);
    assert.equal(fake.store.has('T0001_juan1.html'), false);
    assert.equal(fake.store.has('T0001_juan2.html'), true);
    assert.equal(fake.store.has('T0001_juan51.html'), true);
  });

  it('evicts the least-recently accessed persistent entry rather than oldest inserted', async () => {
    const fake = createFakePersistence();
    const cache = new JuanCache<TestWork>({ persistence: fake.persistence });

    for (let i = 1; i <= 50; i++) {
      const key = `T0001_juan${i}.html`;
      await cache.fetch(key, {
        update: false,
        fetcher: async () => ({
          htmlStr: `<div>juan ${i}</div>`,
          workInfo: makeWork('T0001', i),
        }),
      });
    }
    await cache.flush();

    // Touch juan 1 (now evicted from memory, loaded from persistence) so juan 2 becomes LRU.
    await cache.fetch('T0001_juan1.html', {
      update: false,
      fetcher: async () => {
        throw new Error('Should hit persistent cache for juan 1');
      },
    });
    await cache.flush();

    await cache.fetch('T0001_juan51.html', {
      update: false,
      fetcher: async () => ({
        htmlStr: '<div>juan 51</div>',
        workInfo: makeWork('T0001', 51),
      }),
    });
    await cache.flush();

    assert.equal(fake.payloadKeys().length, MAX_CACHED_JUANS);
    assert.equal(Object.keys(fake.getMeta()!).length, MAX_CACHED_JUANS);
    assert.equal(fake.store.has('T0001_juan1.html'), true);
    assert.equal(fake.store.has('T0001_juan2.html'), false);
    assert.equal(fake.store.has('T0001_juan51.html'), true);
  });

  it('performs 0 cached juan payload reads during eviction of the 51st entry (including legacy stores without index)', async () => {
    const fake = createFakePersistence();
    const cache = new JuanCache<TestWork>({ persistence: fake.persistence });

    for (let i = 1; i <= 50; i++) {
      await cache.fetch(`T0001_juan${i}.html`, {
        update: false,
        fetcher: async () => ({
          htmlStr: `<div>juan ${i}</div>`,
          workInfo: makeWork('T0001', i),
        }),
      });
    }
    await cache.flush();

    // Evicting on update=true performs literally 0 payload persistence.get() reads.
    fake.resetCounts();
    await cache.fetch('T0001_juan51.html', {
      update: true,
      fetcher: async () => ({
        htmlStr: '<div>juan 51</div>',
        workInfo: makeWork('T0001', 51),
      }),
    });
    await cache.flush();

    assert.deepEqual(fake.stats.payloadGetKeys, []);
    assert.equal(fake.stats.metaGetCalls, 1);
    assert.equal(fake.payloadKeys().length, MAX_CACHED_JUANS);
    assert.equal(fake.store.has('T0001_juan1.html'), false);
    assert.equal(fake.store.has('T0001_juan51.html'), true);

    // Non-update insert of #52 reads only the miss key itself, never any of the 50 cached payloads.
    fake.resetCounts();
    await cache.fetch('T0001_juan52.html', {
      update: false,
      fetcher: async () => ({
        htmlStr: '<div>juan 52</div>',
        workInfo: makeWork('T0001', 52),
      }),
    });
    await cache.flush();

    assert.deepEqual(fake.stats.payloadGetKeys, ['T0001_juan52.html']);
    assert.equal(fake.stats.metaGetCalls, 1);
    assert.equal(fake.payloadKeys().length, MAX_CACHED_JUANS);
    assert.equal(fake.store.has('T0001_juan2.html'), false);
    assert.equal(fake.store.has('T0001_juan52.html'), true);

    // Legacy store without metadata index also reconciles via getAllKeys() with 0 payload reads.
    fake.store.delete(JUAN_CACHE_LRU_INDEX_KEY);
    fake.resetCounts();
    await cache.fetch('T0001_juan53.html', {
      update: true,
      fetcher: async () => ({
        htmlStr: '<div>juan 53</div>',
        workInfo: makeWork('T0001', 53),
      }),
    });
    await cache.flush();

    assert.deepEqual(fake.stats.payloadGetKeys, []);
    assert.equal(fake.payloadKeys().length, MAX_CACHED_JUANS);
    assert.equal(Object.keys(fake.getMeta()!).length, MAX_CACHED_JUANS);
    assert.equal(fake.store.has('T0001_juan53.html'), true);
  });

  it('caps in-memory LRU map at MAX_MEMORY_JUANS = 10 and refreshes recency on hit', async () => {
    assert.equal(MAX_MEMORY_JUANS, 10);
    const fake = createFakePersistence();
    const cache = new JuanCache<TestWork>({ persistence: fake.persistence });

    for (let i = 1; i <= 10; i++) {
      await cache.fetch(`T0001_juan${i}.html`, {
        update: false,
        fetcher: async () => ({ htmlStr: `<div>${i}</div>`, workInfo: makeWork('T0001', i) }),
      });
    }
    await cache.flush();
    assert.equal(cache.memorySize, MAX_MEMORY_JUANS);

    // Hit juan 1 in memory to refresh recency so juan 2 is least recently used.
    await cache.fetch('T0001_juan1.html', {
      update: false,
      fetcher: async () => {
        throw new Error('Should hit memory cache');
      },
    });

    await cache.fetch('T0001_juan11.html', {
      update: false,
      fetcher: async () => ({ htmlStr: '<div>11</div>', workInfo: makeWork('T0001', 11) }),
    });
    await cache.flush();

    assert.equal(cache.memorySize, MAX_MEMORY_JUANS);
    assert.equal(cache.hasInMemory('T0001_juan1.html'), true);
    assert.equal(cache.hasInMemory('T0001_juan2.html'), false);
    assert.equal(cache.hasInMemory('T0001_juan11.html'), true);
  });

  it('checks bookmark cache before persistent juan cache and network', async () => {
    const fake = createFakePersistence();
    const cache = new JuanCache<TestWork>({ persistence: fake.persistence });
    const bookmarkData = {
      htmlStr: '<div>bookmark</div>',
      workInfo: makeWork('T0001', 1, 'Bookmarked'),
    };

    let networkCalls = 0;
    const result = await cache.fetch('T0001_juan1.html', {
      update: false,
      readBookmarkCache: async () => bookmarkData,
      fetcher: async () => {
        networkCalls += 1;
        return { htmlStr: '<div>net</div>', workInfo: makeWork('T0001', 1) };
      },
    });
    await cache.flush();

    assert.deepEqual(result, bookmarkData);
    assert.equal(fake.stats.getCalls, 0);
    assert.equal(fake.stats.setCalls, 0);
    assert.equal(networkCalls, 0);
  });

  it('deduplicates concurrent in-flight fetches and prevents stale fetch from clobbering update=true', async () => {
    const fake = createFakePersistence();
    const cache = new JuanCache<TestWork>({ persistence: fake.persistence });

    let resolveFirst!: (val: { htmlStr: string; workInfo: TestWork }) => void;
    let calls = 0;
    const staleFetcher = () => {
      calls += 1;
      return new Promise<{ htmlStr: string; workInfo: TestWork }>((resolve) => {
        resolveFirst = resolve;
      });
    };

    const p1 = cache.fetch('T0001_juan1.html', { update: false, fetcher: staleFetcher });
    const p2 = cache.fetch('T0001_juan1.html', { update: false, fetcher: staleFetcher });

    // Wait a microtask for read paths to enter fetcher.
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);

    // Trigger update=true while stale fetch is still in-flight.
    const freshData = { htmlStr: '<div>fresh</div>', workInfo: makeWork('T0001', 1, 'Fresh') };
    const refreshed = await cache.fetch('T0001_juan1.html', {
      update: true,
      fetcher: async () => {
        calls += 1;
        return freshData;
      },
    });
    await cache.flush();
    assert.equal(calls, 2);
    assert.deepEqual(refreshed, freshData);

    // Now resolve the stale in-flight fetch; cached value must remain freshData.
    resolveFirst({ htmlStr: '<div>stale</div>', workInfo: makeWork('T0001', 1, 'Stale') });
    await Promise.all([p1, p2]);
    await cache.flush();

    const after = await cache.fetch('T0001_juan1.html', {
      update: false,
      fetcher: async () => {
        throw new Error('Should return cached freshData');
      },
    });
    assert.deepEqual(after, freshData);
    assert.equal(fake.getEntry('T0001_juan1.html')!.htmlStr, '<div>fresh</div>');
  });
});

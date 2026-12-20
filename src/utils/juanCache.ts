export const MAX_MEMORY_JUANS = 10;
export const MAX_CACHED_JUANS = 50;
export const JUAN_CACHE_LRU_INDEX_KEY = '__juan_cache_lru_index__';

export type JuanCacheLruIndex = Record<string, number>;

export interface JuanFetchResult<TWork> {
  htmlStr: string;
  workInfo: TWork;
}

export interface JuanCacheEntry<TWork> {
  htmlStr: string;
  workInfo: TWork;
  lastAccessed: number;
}

export interface JuanCachePersistence<TWork> {
  get: (key: string) => Promise<JuanCacheEntry<TWork> | JuanCacheLruIndex | null>;
  set: (key: string, entry: JuanCacheEntry<TWork> | JuanCacheLruIndex) => Promise<void>;
  delete: (key: string) => Promise<void>;
  getAllKeys: () => Promise<string[]>;
}

function isCacheEntry<TWork>(value: unknown): value is JuanCacheEntry<TWork> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'htmlStr' in value &&
    (value as JuanCacheEntry<TWork>).htmlStr !== undefined &&
    (value as JuanCacheEntry<TWork>).htmlStr !== null
  );
}

function isLruIndex(value: unknown): value is JuanCacheLruIndex {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !('htmlStr' in value)
  );
}

export interface JuanCacheOptions<TWork> {
  persistence: JuanCachePersistence<TWork>;
  maxMemoryEntries?: number;
  maxPersistentEntries?: number;
  now?: () => number;
}

export interface JuanCacheFetchOptions<TWork> {
  update: boolean;
  readBookmarkCache?: () => Promise<JuanFetchResult<TWork> | null>;
  fetcher: () => Promise<JuanFetchResult<TWork>>;
}

/**
 * Two-tier bounded LRU cache for CBETA juans:
 * - Tier 1: in-memory Map (default max 10 entries, delete+set on hit).
 * - Tier 2: persistent store (IndexedDB juanCache, default max 50 entries, oldest lastAccessed evicted).
 *
 * Also deduplicates concurrent non-update fetches for the same key and prevents stale
 * in-flight fetches from overwriting newer `update=true` refreshes.
 */
export class JuanCache<TWork> {
  private readonly persistence: JuanCachePersistence<TWork>;
  private readonly maxMemoryEntries: number;
  private readonly maxPersistentEntries: number;
  private readonly now: () => number;
  private readonly memoryCache = new Map<string, JuanFetchResult<TWork>>();
  private readonly inFlight = new Map<string, Promise<JuanFetchResult<TWork>>>();
  private readonly versions = new Map<string, number>();
  private lastTimestamp = 0;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(options: JuanCacheOptions<TWork>) {
    this.persistence = options.persistence;
    this.maxMemoryEntries = options.maxMemoryEntries ?? MAX_MEMORY_JUANS;
    this.maxPersistentEntries = options.maxPersistentEntries ?? MAX_CACHED_JUANS;
    this.now = options.now ?? (() => Date.now());
  }

  get memorySize(): number {
    return this.memoryCache.size;
  }

  hasInMemory(key: string): boolean {
    return this.memoryCache.has(key);
  }

  /**
   * Awaits any pending asynchronous persistence writes, recency touches, and evictions.
   */
  flush(): Promise<void> {
    return this.persistChain;
  }

  async fetch(key: string, options: JuanCacheFetchOptions<TWork>): Promise<JuanFetchResult<TWork>> {
    const { update, readBookmarkCache, fetcher } = options;

    if (update) {
      const writeVersion = this.bumpVersion(key);
      const result = await fetcher();
      if (this.getVersion(key) === writeVersion) {
        this.setMemory(key, result);
        this.enqueuePersistAndEvict(key, result, writeVersion);
      }
      return result;
    }

    const memHit = this.getMemory(key);
    if (memHit !== undefined) {
      return memHit;
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }

    const readVersion = this.getVersion(key);
    const task = (async () => {
      if (readBookmarkCache) {
        try {
          const bookmarkHit = await readBookmarkCache();
          if (bookmarkHit) {
            if (this.getVersion(key) === readVersion) {
              this.setMemory(key, bookmarkHit);
            }
            return bookmarkHit;
          }
        } catch {
          // Treat bookmark cache errors as a miss.
        }
      }

      try {
        const persisted = await this.persistence.get(key);
        if (isCacheEntry<TWork>(persisted)) {
          if (typeof persisted.lastAccessed === 'number' && persisted.lastAccessed > this.lastTimestamp) {
            this.lastTimestamp = persisted.lastAccessed;
          }
          const result: JuanFetchResult<TWork> = {
            htmlStr: persisted.htmlStr,
            workInfo: persisted.workInfo,
          };
          if (this.getVersion(key) === readVersion) {
            this.setMemory(key, result);
            this.enqueueTouch(key, readVersion);
          }
          return result;
        }
      } catch {
        // Treat persistent cache errors as a miss.
      }

      const result = await fetcher();
      if (this.getVersion(key) === readVersion) {
        this.setMemory(key, result);
        this.enqueuePersistAndEvict(key, result, readVersion);
      }
      return result;
    })();

    this.inFlight.set(key, task);
    try {
      return await task;
    } finally {
      if (this.inFlight.get(key) === task) {
        this.inFlight.delete(key);
      }
    }
  }

  private getVersion(key: string): number {
    return this.versions.get(key) ?? 0;
  }

  private bumpVersion(key: string): number {
    const next = this.getVersion(key) + 1;
    this.versions.set(key, next);
    return next;
  }

  private nextTimestamp(): number {
    const current = this.now();
    this.lastTimestamp = current > this.lastTimestamp ? current : this.lastTimestamp + 1;
    return this.lastTimestamp;
  }

  private getMemory(key: string): JuanFetchResult<TWork> | undefined {
    const value = this.memoryCache.get(key);
    if (value === undefined) {
      return undefined;
    }
    this.memoryCache.delete(key);
    this.memoryCache.set(key, value);
    return value;
  }

  private setMemory(key: string, value: JuanFetchResult<TWork>): void {
    if (this.maxMemoryEntries <= 0) {
      return;
    }
    if (this.memoryCache.has(key)) {
      this.memoryCache.delete(key);
    }
    this.memoryCache.set(key, value);
    while (this.memoryCache.size > this.maxMemoryEntries) {
      const oldestKey = this.memoryCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.memoryCache.delete(oldestKey);
    }
  }

  private async loadLruIndex(): Promise<JuanCacheLruIndex> {
    const index: JuanCacheLruIndex = {};
    try {
      const raw = await this.persistence.get(JUAN_CACHE_LRU_INDEX_KEY);
      if (isLruIndex(raw)) {
        for (const [k, v] of Object.entries(raw)) {
          if (k !== JUAN_CACHE_LRU_INDEX_KEY && typeof v === 'number' && Number.isFinite(v)) {
            index[k] = v;
            if (v > this.lastTimestamp) {
              this.lastTimestamp = v;
            }
          }
        }
      }
    } catch {
      // Treat missing or unreadable metadata index as empty.
    }
    return index;
  }

  private async saveLruIndex(index: JuanCacheLruIndex): Promise<void> {
    try {
      await this.persistence.set(JUAN_CACHE_LRU_INDEX_KEY, index);
    } catch {
      // Ignore metadata index persistence failures.
    }
  }

  private enqueueTouch(key: string, expectedVersion: number): void {
    this.persistChain = this.persistChain.then(async () => {
      if (this.getVersion(key) !== expectedVersion) {
        return;
      }
      const index = await this.loadLruIndex();
      index[key] = this.nextTimestamp();
      await this.saveLruIndex(index);
    });
  }

  private enqueuePersistAndEvict(key: string, result: JuanFetchResult<TWork>, expectedVersion: number): void {
    this.persistChain = this.persistChain.then(async () => {
      if (this.getVersion(key) !== expectedVersion) {
        return;
      }
      const index = await this.loadLruIndex();
      const timestamp = this.nextTimestamp();
      try {
        await this.persistence.set(key, {
          htmlStr: result.htmlStr,
          workInfo: result.workInfo,
          lastAccessed: timestamp,
        });
      } catch {
        return;
      }

      index[key] = timestamp;
      await this.evictPersistentIfNeeded(key, index);
      await this.saveLruIndex(index);
    });
  }

  private async evictPersistentIfNeeded(protectedKey: string, index: JuanCacheLruIndex): Promise<void> {
    let keys: string[];
    try {
      const rawKeys = await this.persistence.getAllKeys();
      keys = rawKeys.filter((k) => k !== JUAN_CACHE_LRU_INDEX_KEY);
      const liveKeySet = new Set(keys);
      for (const indexedKey of Object.keys(index)) {
        if (!liveKeySet.has(indexedKey)) {
          delete index[indexedKey];
        }
      }
      // Reconcile any legacy or externally written keys without reading their payloads.
      for (const liveKey of keys) {
        if (!Object.prototype.hasOwnProperty.call(index, liveKey)) {
          index[liveKey] = 0;
        }
      }
    } catch {
      keys = Object.keys(index);
    }

    if (keys.length <= this.maxPersistentEntries) {
      return;
    }

    keys.sort((a, b) => {
      if (a === b) {
        return 0;
      }
      if (a === protectedKey) {
        return 1;
      }
      if (b === protectedKey) {
        return -1;
      }
      return (index[a] ?? 0) - (index[b] ?? 0);
    });

    const deleteCount = keys.length - this.maxPersistentEntries;
    for (let i = 0; i < deleteCount; i++) {
      const keyToDelete = keys[i];
      try {
        await this.persistence.delete(keyToDelete);
        delete index[keyToDelete];
      } catch {
        // Ignore individual eviction failures.
      }
    }
  }
}

const DEFAULT_CBETA_API_URL = 'https://cbeta-api.mrmyh.eu.org';

/**
 * Determines whether a request URL targets the CBETA API (relative path or matching origin).
 */
export function isCbetaApiUrl(url: string, cbetaApiUrl: string = DEFAULT_CBETA_API_URL): boolean {
  const isRelative = !/^([a-z][a-z\d+\-.]*:)?\/\//i.test(url);
  if (isRelative) {
    return true;
  }

  const normalizedBase = cbetaApiUrl.replace(/\/+$/, '');
  return (
    url === normalizedBase ||
    url.startsWith(`${normalizedBase}/`) ||
    url.startsWith(`${normalizedBase}?`) ||
    url.startsWith(`${normalizedBase}#`)
  );
}

/**
 * Sliding-window rate limiter that allows up to `maxRequests` within any `intervalMs` window
 * with zero cold-start or idle polling delay and FIFO queuing when the limit is reached.
 */
export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly intervalMs: number;
  private timestamps: number[] = [];
  private waiters: Array<() => void> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(maxRequests: number, intervalMs: number) {
    if (!Number.isFinite(maxRequests) || maxRequests <= 0) {
      throw new RangeError('maxRequests must be a positive finite number.');
    }
    if (!Number.isFinite(intervalMs) || intervalMs < 0) {
      throw new RangeError('intervalMs must be a non-negative finite number.');
    }
    this.maxRequests = maxRequests;
    this.intervalMs = intervalMs;
  }

  acquire(): Promise<void> {
    const now = Date.now();
    this.prune(now);

    if (this.waiters.length === 0 && this.timestamps.length < this.maxRequests) {
      this.timestamps.push(now);
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
      if (this.timestamps.length < this.maxRequests) {
        if (this.timer !== null) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        this.flush();
      } else {
        this.scheduleFlush(now);
      }
    });
  }

  reset(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timestamps = [];
    this.waiters = [];
  }

  private prune(now: number): void {
    while (this.timestamps.length > 0 && now - this.timestamps[0] >= this.intervalMs) {
      this.timestamps.shift();
    }
  }

  private scheduleFlush(now: number): void {
    if (this.timer !== null || this.waiters.length === 0) {
      return;
    }
    const oldest = this.timestamps[0];
    const delay = oldest === undefined ? 0 : Math.max(0, this.intervalMs - (now - oldest));
    this.timer = setTimeout(() => this.flush(), delay);
  }

  private flush(): void {
    this.timer = null;
    const now = Date.now();
    this.prune(now);

    while (this.waiters.length > 0 && this.timestamps.length < this.maxRequests) {
      this.timestamps.push(now);
      const resolve = this.waiters.shift()!;
      resolve();
    }

    if (this.waiters.length > 0) {
      this.scheduleFlush(now);
    }
  }
}

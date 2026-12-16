/**
 * Per-key serial task queue with optional "latest value wins" coalescing.
 *
 * - `run(key, fn)`: tasks with the same key run strictly one after another (FIFO); different keys
 *   run independently. A failing task never blocks later ones.
 *   Never `await run(sameKey, …)` from inside a task of that key — it would deadlock.
 * - `coalesce(key, value, handler)`: while a coalesced task is queued for the key, newer values
 *   replace the pending one, so slow handlers never accumulate a backlog of stale inputs.
 */
export interface SerialQueue<K, V> {
  run<T>(key: K, fn: () => Promise<T>): Promise<T>;
  coalesce(key: K, value: V, handler: (latest: V) => Promise<void>): Promise<void>;
  /** Drop any pending coalesced value for the key (e.g. tab closed). */
  forget(key: K): void;
  /** Number of keys with in-flight or queued work (for diagnostics/tests). */
  size(): number;
}

export function createSerialQueue<K, V = unknown>(): SerialQueue<K, V> {
  const tails = new Map<K, Promise<void>>();
  const latest = new Map<K, V>();
  const queued = new Set<K>();

  function run<T>(key: K, fn: () => Promise<T>): Promise<T> {
    const prev = tails.get(key) ?? Promise.resolve();
    const result = prev.then(fn);
    const tail = result.then(
      () => undefined,
      () => undefined
    );
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return result;
  }

  function coalesce(key: K, value: V, handler: (latest: V) => Promise<void>): Promise<void> {
    latest.set(key, value);
    if (queued.has(key)) return Promise.resolve();
    queued.add(key);
    return run(key, async () => {
      // Clear the flag first so values arriving while the handler runs schedule one more pass
      queued.delete(key);
      if (!latest.has(key)) return;
      const v = latest.get(key) as V;
      latest.delete(key);
      await handler(v);
    }).catch(() => {});
  }

  function forget(key: K) {
    latest.delete(key);
  }

  return { run, coalesce, forget, size: () => tails.size };
}

/** Seconds left (rounded up, never negative) until a wall-clock deadline. */
export function secondsUntil(deadlineMs: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((deadlineMs - now) / 1000));
}

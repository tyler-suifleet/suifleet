// Short-lived sharing of identical chain checks within one browser tab. Every
// page component verifies the network and deployment before it reads; without
// sharing, one page load repeats the same proof dozens of times and the tab's
// public-RPC budget (rpc-budget.ts) makes the page wait for each repeat.
// Only successful results are kept, concurrent callers share one request, and
// entries expire quickly, so a network reset is still noticed within seconds.

type Entry = { at: number; value: Promise<unknown> };
const caches = new WeakMap<object, Map<string, Entry>>();

/** Seconds a successful network/deployment proof is reused in the browser. */
export const PROOF_REUSE_MS = 30_000;
/** Shared fleet configuration objects change rarely; reuse briefly. */
export const CONFIG_REUSE_MS = 10_000;

export function cachedRead<T>(owner: object, key: string, ttlMs: number, read: () => Promise<T>, now: () => number = Date.now): Promise<T> {
  let cache = caches.get(owner);
  if (!cache) { cache = new Map(); caches.set(owner, cache); }
  const hit = cache.get(key);
  if (hit && now() - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = read();
  const entry = { at: now(), value };
  cache.set(key, entry);
  value.catch(() => { if (cache!.get(key) === entry) cache!.delete(key); });
  return value;
}

/** Share proofs only in a browser tab; scripts and tests always read fresh. */
export const shareReads = () => typeof window !== "undefined";

// One shared request budget per browser tab, including proof/receipt reads and
// SDK-internal calls: at most RPC_WINDOW_STARTS starts in any trailing 30 seconds
// (the public fullnode allows about 100). A fresh page may start its reads at once,
// a short gap apart; only a tab that has used its window waits for it to slide.
export const RPC_WINDOW_MS = 30_000;
export const RPC_WINDOW_STARTS = 86;
/** Minimum gap between starts, so a page load never opens dozens of streams in the same instant. */
export const RPC_MIN_GAP_MS = 40;
/** Where recent starts are remembered so reloads and other tabs of this site share the window. */
export interface StartLog { load(): number[]; save(starts: number[]): void }
const STORAGE_KEY = 'suifleet.rpc-starts';
export const browserStartLog: StartLog | undefined = typeof window === 'undefined' ? undefined : {
  load() { try { const v = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((t): t is number => typeof t === 'number') : []; } catch { return []; } },
  save(starts) { try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(starts)); } catch { /* private mode: this tab still keeps its own window */ } },
};
export function budgetedFetch(fetcher: typeof fetch = (...args) => fetch(...args), now = () => Date.now(),
  delay: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)), log?: StartLog): typeof fetch {
  let tail = Promise.resolve(), queued = 0;
  let starts: number[] = [];
  return async (input, init) => {
    if (queued >= 500) throw Error('Fleet request queue full; wait for current reads to finish');
    queued++;
    const turn = tail.then(async () => {
      init?.signal?.throwIfAborted();
      for (;;) {
        const t = now();
        // Merge starts made by earlier page loads or other tabs (clock values only; nothing sensitive).
        if (log) starts = [...new Set([...starts, ...log.load()])].filter(x => x > t - RPC_WINDOW_MS && x <= t + 1000).sort((a, b) => a - b);
        while (starts.length && starts[0] <= t - RPC_WINDOW_MS) starts.shift();
        const last = starts[starts.length - 1];
        const wait = Math.max(starts.length >= RPC_WINDOW_STARTS ? starts[0] + RPC_WINDOW_MS - t : 0, last === undefined ? 0 : last + RPC_MIN_GAP_MS - t);
        if (wait <= 0) break;
        await delay(wait);
        init?.signal?.throwIfAborted();
      }
      starts.push(now());
      log?.save(starts);
    });
    tail = turn.catch(() => {});
    try { await turn; return await fetcher(input, init); }
    finally { queued--; }
  };
}
export const fleetFetch = budgetedFetch(undefined, undefined, undefined, browserStartLog);

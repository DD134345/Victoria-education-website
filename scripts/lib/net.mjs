// Small network helpers for build-time scripts.
// Fetching from WordPress is I/O-bound (the build waits on the network, not the CPU), so we
// retry brief outages instead of failing the whole build, and download files several at a time.

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * fetch() with a per-attempt timeout and exponential backoff on network errors and 5xx/429.
 * A 4xx such as 401 (wrong token) or 404 is returned at once: retrying cannot fix it.
 * @param {string} url
 * @param {RequestInit} init
 * @param {{ tries?: number, baseMs?: number, timeoutMs?: number, onRetry?: (attempt: number, reason: string, waitMs: number) => void }} opts
 */
export async function fetchWithRetry(url, init = {}, { tries = 3, baseMs = 1000, timeoutMs = 30_000, onRetry } = {}) {
  for (let attempt = 1; ; attempt++) {
    let reason;
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok || !RETRYABLE.has(res.status) || attempt >= tries) return res;
      reason = `HTTP ${res.status}`;
      await res.body?.cancel().catch(() => {});
    } catch (e) {
      if (attempt >= tries) throw e;
      reason = e?.name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : (e?.cause?.code || e?.message || String(e));
    }
    // 1x, 2x, 4x the base delay, with jitter so parallel downloads do not retry in lockstep.
    const wait = Math.round(baseMs * 2 ** (attempt - 1) * (0.75 + Math.random() * 0.5));
    onRetry?.(attempt, reason, wait);
    await sleep(wait);
  }
}

/** Run fn over items with at most `limit` running at once; results keep the input order. */
export async function pool(items, limit, fn) {
  const list = [...items];
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, worker));
  return out;
}

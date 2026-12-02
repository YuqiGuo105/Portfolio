// Fetch loop for the Platform Monitoring card, kept out of the component so it can be tested.
//
// It differs from a plain "fetch now, then every 30 seconds" in three ways:
//   - a page that loads while its tab is not visible fetches as soon as the tab is shown, instead
//     of showing placeholders until the next 30-second tick;
//   - a failed load is retried after about 2 and then 5 seconds (or as the server asks), with a
//     random extra so many visitors do not retry in the same instant, before falling back to the
//     normal rhythm;
//   - when the CDN hands over its previous copy, the new one is picked up a few seconds later.
const browserTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id),
  setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: id => clearInterval(id),
};

export function createMetricsPoller({
  onData, onSettled = () => {}, onError = error => console.error('Failed to load platform metrics', error),
  url = '/api/metrics', intervalMs = 30000, quickRetriesMs = [2000, 5000], followUpMs = 3000, oldAfterMs = 45000,
  fetchImpl = (...args) => fetch(...args), doc = typeof document === 'undefined' ? null : document,
  timers = browserTimers, now = Date.now, random = Math.random,
} = {}) {
  let stopped = false, loading = false, failures = 0, followUps = 0, lastLoadedAt = 0, timer = null, interval = null;
  const soon = ms => { timers.clearTimeout(timer); timer = timers.setTimeout(load, ms); };

  async function load() {
    if (stopped || loading || doc?.hidden) return;
    loading = true;
    try {
      const response = await fetchImpl(url);
      if (!response.ok) {
        throw Object.assign(new Error(`HTTP ${response.status}`), { retryAfter: Number(response.headers?.get?.('Retry-After')) });
      }
      const json = await response.json();
      if (stopped) return;
      if (!json?.services) throw new Error('Unexpected monitoring response');
      failures = 0;
      lastLoadedAt = now();
      onData(json);
      onSettled();
      const old = now() - Date.parse(json.updatedAt) > oldAfterMs;
      if (!old) followUps = 0;
      else if (followUps < 2) { followUps += 1; soon(followUpMs); }
    } catch (error) {
      if (stopped) return;
      failures += 1;
      const wait = quickRetriesMs[failures - 1];
      if (wait == null) { onSettled(); onError(error); return; }
      soon((error?.retryAfter > 0 ? Math.min(error.retryAfter * 1000, 10000) : wait) + Math.floor(random() * 1000));
    } finally { loading = false; }
  }

  const onVisible = () => { if (!doc.hidden && now() - lastLoadedAt >= intervalMs) load(); };

  return {
    start() {
      load();
      interval = timers.setInterval(load, intervalMs);
      doc?.addEventListener('visibilitychange', onVisible);
    },
    stop() {
      stopped = true;
      timers.clearTimeout(timer);
      timers.clearInterval(interval);
      doc?.removeEventListener('visibilitychange', onVisible);
    },
  };
}

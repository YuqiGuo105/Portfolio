export const pendingForward = receipt => ['queued', 'sending'].includes(receipt?.state);

// Short, sequential, read-only checks. Closing the request cancels the timer and fetch.
export function watchForwardReceipt({ id, read, onReceipt, onError, onStop,
  visible = () => document.visibilityState !== 'hidden',
  schedule = setTimeout, cancel = clearTimeout, durationMs = 60000, intervalMs = 3000, timeoutMs = 8000 }) {
  let stopped = false, timer, timeout, controller;
  const stop = () => {
    stopped = true; cancel(timer); cancel(timeout); cancel(deadline); controller?.abort();
  };
  const deadline = schedule(() => { stop(); onStop(); }, durationMs);
  async function check() {
    if (stopped) return;
    if (!visible()) { timer = schedule(check, intervalMs); return; }
    controller = new AbortController();
    try {
      const receipt = await Promise.race([
        read(id, { signal: controller.signal }),
        new Promise((_, reject) => { timeout = schedule(() => { controller.abort(); reject(new Error('Status check timed out.')); }, timeoutMs); }),
      ]);
      cancel(timeout);
      if (stopped) return;
      if (receipt?.id !== id || !['queued', 'sending', 'accepted', 'failed'].includes(receipt.state)) throw new Error('Invalid sending receipt.');
      onReceipt(receipt);
      if (!pendingForward(receipt)) { stop(); return; }
      timer = schedule(check, intervalMs);
    } catch {
      if (stopped) return;
      stop(); onError();
    }
  }
  timer = schedule(check, 1200);
  return stop;
}

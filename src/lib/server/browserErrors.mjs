import { validBrowserError } from '../browserErrors.mjs';
import { clientIp, sameOriginJson } from '../requestGeo.mjs';
import { redisStore } from '../discovery/store.mjs';

const ttl = 7 * 86400;
const key = 'events';
let shared;
function storage() {
  return shared ||= redisStore(
    process.env.DISCOVERY_REDIS_URL || process.env.VALKEY_URL || process.env.REDIS_URL,
    'portfolio:browser-errors:v1:' + (process.env.VERCEL_ENV || 'local') + ':',
  );
}

function recent(rows, time) {
  return (rows || []).filter(row => row.at > time - ttl * 1000).slice(0, 200);
}

export function browserErrorIngest({ limited, getStore = storage, now = Date.now, log = console.warn }) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).end();
    }
    const issue = sameOriginJson(req);
    if (issue === 'json_required') return res.status(415).end();
    if (issue || !/^https?:\/\//.test(req.headers.origin || '')) return res.status(403).end();
    if (req.headers['sec-gpc'] === '1' || req.headers.dnt === '1') return res.status(204).end();
    if (!validBrowserError(req.body)) return res.status(400).end();
    if (await limited(clientIp(req), 'browser-error', { limit: 12, windowMs: 60000 })) return res.status(429).end();

    const at = now();
    const row = { ...req.body, at, release: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 10) || 'local' };
    let cached = false;
    try {
      const store = getStore();
      const count = await store.update('minute:' + Math.floor(at / 60000), value => (value || 0) + 1, 65);
      if (count > 60) return res.status(429).end();
      await store.update(key, rows => recent([row, ...(rows || [])], at), ttl);
      cached = true;
    } catch { /* Keep the runtime log available during cache outages. */ }
    log('[browser-error]', JSON.stringify({ ...row, cached }));
    return res.status(204).end();
  };
}

export function browserErrorHistory({ authorize, getStore = storage, now = Date.now }) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).end();
    }
    if (!await authorize(req, res)) return;
    try {
      return res.status(200).json({ events: recent(await getStore().get(key), now()) });
    } catch {
      return res.status(503).json({ error: 'history_unavailable' });
    }
  };
}

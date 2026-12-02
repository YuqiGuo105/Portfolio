import { redisStore } from './discovery/store.mjs';

let shared;
const sharedStore = () => shared ||= redisStore(
  process.env.CONTENT_ENGAGEMENT_REDIS_URL || process.env.DISCOVERY_REDIS_URL || process.env.VALKEY_URL || process.env.REDIS_URL,
  'portfolio:content-engagement:v1:',
);

export function createEngagementLimiter({ getStore = sharedStore, readFallback, now = Date.now } = {}) {
  return async (ip, scope) => {
    try {
      const store = getStore(), bucket = Math.floor(now() / 60_000);
      const count = key => store.update(`${key}:${bucket}`, value => Math.min((value || 0) + 1, 10000), 65);
      if (await count(`${scope}:${ip}`) > (scope === 'read' ? 90 : scope === 'comment' ? 3 : 30)) return true;
      return scope !== 'read' && await count('write:all') > 600;
    } catch (error) {
      // Reads can degrade locally; writes must not bypass the shared abuse budget.
      if (scope === 'read' && readFallback) return readFallback(ip);
      throw error;
    }
  };
}

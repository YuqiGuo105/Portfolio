import { createEngagementHandler, engagementStore } from '../../src/lib/contentEngagement.mjs';
import { createEngagementLimiter } from '../../src/lib/contentEngagementLimiter.mjs';
import { isRateLimited } from '../../src/lib/rateLimiter';
import { supabaseServer } from '../../src/supabase/supabaseServer';

export const config = { api: { bodyParser: { sizeLimit: '12kb' } } };
export default createEngagementHandler({
  store: engagementStore((name, args) => supabaseServer.rpc(name, args)),
  limited: createEngagementLimiter({ readFallback: ip => isRateLimited(ip, 'content-read', { limit: 90, windowMs: 60_000 }) }),
});

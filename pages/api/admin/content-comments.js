import { requireAdmin } from '../../../src/lib/adminRouteAuth';
import { supabaseServer } from '../../../src/supabase/supabaseServer';
import { createCommentsAdminHandler, engagementStore } from '../../../src/lib/contentEngagement.mjs';
export const config = { api: { bodyParser: { sizeLimit: '2kb' } } };
export default createCommentsAdminHandler({ authorize: requireAdmin, store: engagementStore((name, args) => supabaseServer.rpc(name, args)) });

import { requireAdmin } from '../../../src/lib/adminRouteAuth';
import { browserErrorHistory } from '../../../src/lib/server/browserErrors.mjs';

export default browserErrorHistory({ authorize: requireAdmin });

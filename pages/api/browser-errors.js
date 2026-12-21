import { browserErrorIngest } from '../../src/lib/server/browserErrors.mjs';
import { isRateLimited } from '../../src/lib/rateLimiter';

export const config = { api: { bodyParser: { sizeLimit: '1kb' } } };
export default browserErrorIngest({ limited: isRateLimited });

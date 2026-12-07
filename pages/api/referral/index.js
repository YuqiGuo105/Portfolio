import { localHost, talkPreviewEnabled } from '../../../src/lib/talkPreview.mjs';
import { referralRuntime } from '../../../src/lib/referral/runtime.mjs';

// Form answers only. The résumé goes from the browser straight to storage, never through here.
export const config = { api: { bodyParser: { sizeLimit: '48kb' } } };

export default function handler(req, res) {
  if (!talkPreviewEnabled() || !localHost(req)) return res.status(404).json({ error: 'not_found' });
  return referralRuntime().submit(req, res);
}

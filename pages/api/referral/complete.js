import { localHost, talkPreviewEnabled } from '../../../src/lib/talkPreview.mjs';
import { referralRuntime } from '../../../src/lib/referral/runtime.mjs';

export const config = { api: { bodyParser: { sizeLimit: '1kb' } } };

export default function handler(req, res) {
  if (!talkPreviewEnabled() || !localHost(req)) return res.status(404).json({ error: 'not_found' });
  return referralRuntime().complete(req, res);
}

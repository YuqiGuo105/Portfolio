import { localHost, talkPreviewEnabled } from '../../../src/lib/talkPreview.mjs';
import { referralRuntime } from '../../../src/lib/referral/runtime.mjs';

// Where a request stands, for the person holding its status link. Never the score or the note.
export const config = { api: { bodyParser: { sizeLimit: '1kb' } } };

export default function handler(req, res) {
  if (!talkPreviewEnabled() || !localHost(req)) return res.status(404).json({ error: 'not_found' });
  return referralRuntime().status(req, res);
}

import { library } from '../../src/lib/media/videoLibrary.mjs';
import { videoMatches } from '../../src/lib/media/videoSearch.mjs';

export const config = { api: { bodyParser: { sizeLimit: '4kb' } } };
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST'].includes(req.method)) return res.status(405).end();
  const query = req.method === 'POST' ? req.body?.query : '';
  if (typeof query !== 'string' || query.length > 300) return res.status(400).end();
  try {
    const videos = await library();
    if (req.method === 'GET') return res.json({ videos });
    const items = videoMatches(videos, query).map(({ video, matches }) => {
      const { id, title, durationMs, summary, href, moments, captionsUnavailable } = video;
      return { id, title, durationMs, summary, href, captionsUnavailable, moments: query ? matches.slice(0, 5) : moments };
    });
    return res.json({ schemaVersion: 1, items, partial: videos.some(v => v.captionsUnavailable) });
  } catch { return res.status(503).json({ error: 'Video library unavailable' }); }
}

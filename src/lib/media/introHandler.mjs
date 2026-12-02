export function createIntroHandler(load) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ error: 'Method not allowed' });
    }
    try {
      const result = await load();
      if (result.introStatus === 'ready' && result.intro) {
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60');
        return res.status(200).json(result);
      }
      if (result.introStatus === 'absent') return res.status(200).json(result);
    } catch { /* Transient errors must not be cached as an unpublished intro. */ }
    res.setHeader('Retry-After', '5');
    return res.status(503).json({ intro: null, introStatus: 'unavailable' });
  };
}

import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { LOCAL_INTRO } from '../src/lib/media/demoCatalog.mjs';
import { createIntroHandler } from '../src/lib/media/introHandler.mjs';

if (process.env.NODE_ENV === 'production' || process.env.VERCEL || process.env.K_SERVICE) throw Error('Local preview only');
process.env.NODE_ENV = 'development';
process.env.DISCOVERY_ENABLED = '1';
delete process.env.MEDIA_LOCAL_REVIEW;
delete process.env.NEXT_PUBLIC_MEDIA_BASE_URL;
const port = Number(process.env.PORT || 3178);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid port');
const require = createRequire(import.meta.url);
const next = require('next')({ dev: true, hostname: '127.0.0.1', port,
  conf: { ...require('../next.config.js'), distDir: '.next-talk-intro' } });
await next.prepare();
const handler = next.getRequestHandler();
const server = createServer(async (req, res) => {
  if (req.url.split('?')[0] !== '/api/media/intro') return handler(req, res);
  const scenario = new URL(req.headers.referer || '/', `http://127.0.0.1:${port}`).searchParams.get('introPreview');
  res.status = code => { res.statusCode = code; return res; };
  res.json = data => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); return res; };
  await createIntroHandler(async () => {
    await new Promise(resolve => setTimeout(resolve, 800));
    return scenario === 'offline' ? { intro: null, introStatus: 'unavailable' }
      : scenario === 'removed' ? { intro: null, introStatus: 'absent' }
        : { intro: LOCAL_INTRO, introStatus: 'ready' };
  })(req, res);
});
server.listen(port, '127.0.0.1', () => console.log(`Intro recovery preview: http://127.0.0.1:${port}/ (no database or model calls)`));
async function stop() { server.close(); await next.close(); process.exit(0); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);

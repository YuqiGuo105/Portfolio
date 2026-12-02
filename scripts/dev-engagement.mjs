import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { createEngagementDatabase } from '../tests/helpers/engagementDatabase.mjs';
import { createEngagementHandler, createCommentsAdminHandler } from '../src/lib/contentEngagement.mjs';

if (process.env.NODE_ENV === 'production' || process.env.VERCEL || process.env.K_SERVICE) throw Error('Local preview only');
process.env.NODE_ENV = 'development';
const port = Number(process.env.PORT || 3176);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid port');
const { db, store } = await createEngagementDatabase({ seed: true });
const secret = randomBytes(32).toString('hex');
const publicHandler = createEngagementHandler({ store, secret: () => secret, limited: async () => false });
const adminHandler = createCommentsAdminHandler({ store, authorize: async () => ({ userId: 'local-preview-owner' }) });
const require = createRequire(import.meta.url);
const next = require('next')({ dev: true, hostname: '127.0.0.1', port, conf: { ...require('../next.config.js'), distDir: '.next-engagement' } });
await next.prepare();
const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  if (!['/api/content-engagement', '/api/admin/content-comments'].includes(url.pathname)) return next.getRequestHandler()(req, res);
  req.query = Object.fromEntries(url.searchParams);
  res.status = status => { res.statusCode = status; return res; };
  res.json = data => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); return res; };
  try {
    let body = '';
    for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 12288) { res.status(413).json({ error: 'too_large' }); return; } }
    req.body = body ? JSON.parse(body) : undefined;
    await (url.pathname.includes('/admin/') ? adminHandler : publicHandler)(req, res);
  } catch { res.status(400).json({ error: 'invalid_body' }); }
});
server.listen(port, '127.0.0.1', () => console.log(`Local PostgreSQL preview: http://127.0.0.1:${port}/admin/engagement-preview`));
async function stop() { server.close(); await next.close(); await db.close(); process.exit(0); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);

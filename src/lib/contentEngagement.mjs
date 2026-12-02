import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { sameOriginJson, clientIp } from './requestGeo.mjs';

export const REACTIONS = ['like', 'love', 'insightful', 'smile'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COOKIE = 'content_visitor';
const MAX_AGE = 365 * 86400;
export class EngagementError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
export function targetOf(query = {}) {
  if (!['PROJECT', 'BLOG'].includes(query.type) || typeof query.id !== 'string' || !UUID.test(query.id)) throw new EngagementError('invalid_content');
  return { type: query.type, id: query.id.toLowerCase() };
}
const sign = (key, text) => createHmac('sha256', key).update(text).digest('hex');
export function visitorIdentity(req, res, secret, now = Date.now()) {
  if (!secret || secret.length < 24) throw new EngagementError('unavailable', 503);
  const raw = String(req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || '';
  const [id, issued, mac] = raw.split('.');
  const payload = `${id}.${issued}`;
  const expected = sign(secret, `cookie:${payload}`);
  const valid = UUID.test(id || '') && /^\d{10,13}$/.test(issued || '') && Number(issued) <= now
    && now - Number(issued) < MAX_AGE * 1000 && /^[a-f0-9]{64}$/.test(mac || '')
    && timingSafeEqual(Buffer.from(expected), Buffer.from(mac));
  const visitor = valid ? id : randomUUID();
  if (!valid) {
    const value = `${visitor}.${now}`;
    res.setHeader('Set-Cookie', `${COOKIE}=${value}.${sign(secret, `cookie:${value}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
  }
  return sign(secret, `visitor:${visitor}`);
}
const text = (value, max) => {
  if (typeof value !== 'string') throw new EngagementError('invalid_comment');
  const clean = value.normalize('NFKC').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  if (!clean || clean.length > max) throw new EngagementError('invalid_comment');
  return clean;
};
export function commentOf(body) {
  if (!body || Array.isArray(body) || Object.keys(body).some(k => !['name', 'body', 'requestId', 'website'].includes(k)) || body.website || !UUID.test(body.requestId || '')) throw new EngagementError('invalid_comment');
  const name = text(body.name, 80).replace(/\s+/g, ' ');
  const content = text(body.body, 4000);
  if (/(.)\1{30}/u.test(content) || (content.match(/https?:\/\//g) || []).length > 5) throw new EngagementError('comment_rejected', 422);
  return { name, body: content, requestId: body.requestId };
}
export function cursorOf(value) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 200) throw new EngagementError('invalid_cursor');
  try {
    const [time, id] = JSON.parse(Buffer.from(value, 'base64url').toString());
    if (!UUID.test(id) || !/^\d{4}-\d{2}-\d{2}T/.test(time) || !Number.isFinite(Date.parse(time))) throw Error();
    return { time, id };
  } catch { throw new EngagementError('invalid_cursor'); }
}
export const cursorFor = row => row ? Buffer.from(JSON.stringify([row.created_at, row.id])).toString('base64url') : null;

// Both production and local PostgreSQL checks call the same database functions.
export function engagementStore(rpc) {
  const call = async (name, args) => {
    const { data, error } = await rpc(`content_engagement_${name}`, args);
    if (error) { if (error.code === '23505') throw new EngagementError('request_conflict', 409); throw new EngagementError('unavailable', 503); }
    return data;
  };
  const params = target => ({ p_type: target.type, p_id: target.id });
  return {
    exists: target => call('exists', params(target)),
    summary: (target, visitor) => call('summary', { ...params(target), p_visitor: visitor }),
    comments: async (target, cursor) => {
      const rows = await call('comments', { ...params(target), p_before_time: cursor?.time || null, p_before_id: cursor?.id || null });
      return { comments: rows.slice(0, 20), nextCursor: rows.length > 20 ? cursorFor(rows[19]) : null };
    },
    react: (target, visitor, reaction, active) => call('react', { ...params(target), p_visitor: visitor, p_reaction: reaction, p_active: active }),
    comment: (target, visitor, comment) => call('comment', { ...params(target), p_visitor: visitor, p_name: comment.name, p_body: comment.body, p_request: comment.requestId }),
    reviewList: async (status, cursor) => {
      const rows = await call('review_list', { p_status: status, p_after_time: cursor?.time || null, p_after_id: cursor?.id || null });
      return { comments: rows.slice(0, 50), nextCursor: rows.length > 50 ? cursorFor(rows[49]) : null };
    },
    review: (id, status, expected, actor) => call('review', { p_comment: id, p_status: status, p_expected: expected, p_actor: actor }),
  };
}
export function createEngagementHandler({ store, limited, secret = () => process.env.CONTENT_ENGAGEMENT_SECRET || process.env.ANALYTICS_INGEST_HMAC_KEY || process.env.ANALYTICS_HMAC_SALT }) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!['GET', 'PUT', 'POST'].includes(req.method)) { res.setHeader('Allow', 'GET, PUT, POST'); throw new EngagementError('method_not_allowed', 405); }
      if (req.method !== 'GET') {
        const issue = sameOriginJson(req);
        if (issue) throw new EngagementError(issue, issue === 'json_required' ? 415 : 403);
      }
      const target = targetOf(req.query);
      const cursor = cursorOf(req.query.cursor);
      const ip = sign(secret() || 'unconfigured-local', `ip:${clientIp(req)}`);
      const scope = req.method === 'GET' ? 'read' : req.method === 'POST' ? 'comment' : 'reaction';
      if (await limited(ip, scope)) { res.setHeader('Retry-After', '60'); throw new EngagementError('rate_limited', 429); }
      if (!await store.exists(target)) throw new EngagementError('not_found', 404);
      const visitor = visitorIdentity(req, res, secret());
      if (req.method === 'GET') return res.status(200).json({ ...await store.summary(target, visitor), ...await store.comments(target, cursor) });
      if (req.method === 'PUT') {
        const body = req.body;
        if (!body || Object.keys(body).some(k => !['reaction', 'active'].includes(k)) || !REACTIONS.includes(body.reaction) || typeof body.active !== 'boolean') throw new EngagementError('invalid_reaction');
        await store.react(target, visitor, body.reaction, body.active);
        return res.status(200).json(await store.summary(target, visitor));
      }
      const saved = await store.comment(target, visitor, commentOf(req.body));
      return res.status(201).json(saved);
    } catch (error) {
      return res.status(error instanceof EngagementError ? error.status : 503).json({ error: error instanceof EngagementError ? error.code : 'unavailable' });
    }
  };
}
export function createCommentsAdminHandler({ store, authorize }) {
  return async (req, res) => {
    const user = await authorize(req, res); if (!user) return;
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (req.method === 'GET') {
        if (!['pending', 'approved', 'rejected'].includes(req.query.status || 'pending')) throw new EngagementError('invalid_status');
        return res.status(200).json(await store.reviewList(req.query.status || 'pending', cursorOf(req.query.cursor)));
      }
      if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); throw new EngagementError('method_not_allowed', 405); }
      const issue = sameOriginJson(req); if (issue) throw new EngagementError(issue, issue === 'json_required' ? 415 : 403);
      const { id, status, expected } = req.body || {};
      if (!UUID.test(id || '') || !['approved', 'rejected'].includes(status) || !['pending', 'approved', 'rejected'].includes(expected)) throw new EngagementError('invalid_review');
      if (!user.userId) throw new EngagementError('authorization_unavailable', 503);
      const result = await store.review(id, status, expected, user.userId);
      if (!result) throw new EngagementError('review_conflict', 409);
      return res.status(200).json(result);
    } catch (error) {
      return res.status(error instanceof EngagementError ? error.status : 503).json({ error: error instanceof EngagementError ? error.code : 'unavailable' });
    }
  };
}

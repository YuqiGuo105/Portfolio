import { localDemos, localIntro } from './demoCatalog.mjs';

const publicPath = (value, base) => {
  if (typeof value !== 'string' || !/^media\/[a-zA-Z0-9/_ .-]+$/.test(value)
      || value.split('/').some(part => !part || part === '..' || part === '.')) return null;
  return `${base}/${value.split('/').map(encodeURIComponent).join('/')}`;
};

export function publishedDemo(row, baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!/^https:\/\//.test(base) || !row?.manifest || !row?.presentation) return null;
  let p = row.presentation;
  let hls;
  if (p.version === 2 && p.playback === 'asset') {
    if (row.placement_key !== 'yuqi-intro' || p.id !== row.placement_key) return null;
    const m = row.manifest;
    const path = value => typeof value === 'string' ? `${m.basePath}/${value}` : null;
    hls = publicPath(path(m.hls), base);
    if (!hls || !hls.endsWith('.m3u8') || !Number.isFinite(m.durationSeconds) || m.durationSeconds <= 0) return null;
    const qualities = (Array.isArray(m.renditions) ? m.renditions : []).map(r => ({
      height: Math.min(Number(r.width), Number(r.height)), src: path(r.playlist),
    })).filter(r => r.height > 0 && publicPath(r.src, base)?.endsWith('.m3u8'));
    if (!qualities.length) return null;
    // The MP4 in a processed manifest is only a short hover loop. Full playback uses HLS.
    p = { ...p, src: path(m.hls), poster: path(m.poster?.path), seconds: m.durationSeconds,
      width: m.width, height: m.height, qualities };
  }
  const src = publicPath(p.src, base);
  const poster = publicPath(p.poster, base);
  if (!src || !poster || !p.id || !(Number(p.seconds) > 0)) return null;
  const qualities = (p.qualities || []).filter(q => hls
    ? Number.isInteger(q.height) && q.height > 0
    : [144, 360, 480, 720, 1080].includes(q.height))
    .map(q => ({ height: q.height, src: publicPath(q.src, base), bytes: Number(q.bytes) || 0 })).filter(q => q.src);
  const href = /^\/(?:work-single|blog-single)\/[a-f0-9-]+$/.test(p.href || '') ? p.href : null;
  if (p.id !== 'yuqi-intro' && (!href || !/^(?:project|blog):[a-f0-9-]+$/.test(p.contentId || ''))) return null;
  return { id: String(p.id), assetId: row.asset_id || null, title: String(p.title || ''), summary: String(p.summary || ''),
    contentId: p.contentId || null, href, src, poster, seconds: Number(p.seconds), ...(hls ? { hls } : {}),
    width: Number(p.width) || 0, height: Number(p.height) || 0, bytes: Number(p.bytes) || 0,
    preview: publicPath(p.preview, base), captions: publicPath(p.captions, base), qualities,
    chapters: (p.chapters || []).slice(0, 30).filter(c => Number.isFinite(c.seconds) && c.seconds >= 0 && c.seconds < p.seconds)
      .map(c => ({ seconds: c.seconds, title: String(c.title || '').slice(0, 120),
        ...(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(c.href || '') ? { href: c.href } : {}) })),
  };
}

const catalogColumns = 'placement_key,asset_id,presentation,manifest';
const unavailableIntro = () => ({ intro: null, introStatus: 'unavailable' });

// Anonymous, processed media only. No session or consent is needed to watch the intro.
export async function loadIntroPresentation(client, env = process.env, timeoutMs = 4500) {
  const local = localIntro(env);
  if (local) return { intro: local, introStatus: 'ready' };
  if (!client || !env.NEXT_PUBLIC_MEDIA_BASE_URL) return unavailableIntro();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { data, error } = await client.from('media_demo_catalog').select(catalogColumns)
      .eq('placement_key', 'yuqi-intro').abortSignal(controller.signal).maybeSingle();
    if (error) return unavailableIntro();
    if (!data) return { intro: null, introStatus: 'absent' };
    const intro = publishedDemo(data, env.NEXT_PUBLIC_MEDIA_BASE_URL);
    return intro?.id === 'yuqi-intro' ? { intro, introStatus: 'ready' } : unavailableIntro();
  } catch { return unavailableIntro(); }
  finally { clearTimeout(timeout); }
}

// How long one read of the catalog may take, per try.
// A background rebuild has nobody waiting, so it gets the same 8 seconds as the page's other reads.
export const REBUILD_READ_TIMEOUTS_MS = [3000, 5000];
// A visitor is waiting for a server-rendered page: the earlier 1.5-second limit, tried twice.
export const REQUEST_READ_TIMEOUTS_MS = [1500, 1500];
// A page built without its videos is rebuilt this soon instead of after the usual five minutes.
export const MEDIA_RETRY_SECONDS = 15;

// No answer (timeout, network) or a busy database can succeed on the next try; other errors cannot.
const temporaryFailure = status => !status || status === 408 || status === 429 || status >= 500;

async function readOnce(query, timeoutMs) {
  const controller = new AbortController();
  // Settle at the deadline even if the client ignores the abort.
  const deadline = new Promise(resolve => controller.signal.addEventListener('abort',
    () => resolve({ error: { message: `no answer within ${timeoutMs} ms` }, status: 0 }), { once: true }));
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { data, error, status } = await Promise.race([
      query().abortSignal(controller.signal),
      deadline,
    ]);
    if (!error && Array.isArray(data)) return { rows: data };
    return { temporary: temporaryFailure(status), reason: error?.message || 'unexpected response' };
  } catch (error) { return { temporary: true, reason: error?.message || 'request failed' }; }
  finally { clearTimeout(timeout); }
}

// Each attempt needs a fresh query and abort signal, including publication checks.
export async function readMediaRows(query, timeouts = REQUEST_READ_TIMEOUTS_MS) {
  let result;
  for (const timeoutMs of timeouts) {
    result = await readOnce(query, timeoutMs);
    if (result.rows || !result.temporary) break;
  }
  return result;
}

// A failed lookup is recoverable, not evidence that the videos were removed: the result is marked
// `degraded` so a caller can tell "could not read" from "there are none" (see keepPublishedPage).
export async function loadMediaCatalog(client, env = process.env, { timeouts = REBUILD_READ_TIMEOUTS_MS, warn = console.warn } = {}) {
  const local = localDemos(env);
  if (local.length) return { demos: local, intro: localIntro(env), introStatus: 'ready' };
  if (!client || !env.NEXT_PUBLIC_MEDIA_BASE_URL) return { demos: [], ...unavailableIntro() };
  const read = await readMediaRows(() =>
    client.from('media_demo_catalog').select(catalogColumns).order('placement_key').limit(50), timeouts);
  if (!read.rows) {
    warn(`[media] catalog could not be read (${read.temporary ? 'temporary, retried' : 'not retried'}): ${read.reason}`);
    return { demos: [], ...unavailableIntro(), ...(read.temporary ? { degraded: true } : {}) };
  }
  const data = read.rows;
  const all = data.map(row => publishedDemo(row, env.NEXT_PUBLIC_MEDIA_BASE_URL)).filter(Boolean);
  const intro = all.find(demo => demo.id === 'yuqi-intro') || null;
  // A full page may omit the alphabetically last placement; recover with a targeted read.
  const unknown = data.length === 50 || data.some(row => row.placement_key === 'yuqi-intro');
  return { demos: all.filter(demo => demo.id !== 'yuqi-intro'), intro,
    introStatus: intro ? 'ready' : unknown ? 'unavailable' : 'absent' };
}

// For pages generated at build time and regenerated in the background (home, /works-list, /blogs).
// Publishing a rebuild that could not read the catalog would replace a page that has its videos
// with one that has none, for at least five minutes and until the next visitor comes by. Abandoning
// that rebuild keeps the page already being served; Next.js tries again on the next visit.
// The build itself never fails over this: it publishes without videos and asks for an early rebuild.
export function keepPublishedPage(media, env = process.env) {
  if (media.degraded && env.NODE_ENV === 'production' && env.NEXT_PHASE !== 'phase-production-build') {
    throw new Error('Media catalog could not be read; keeping the page that is already published');
  }
  return media;
}

export const mediaRevalidate = (media, seconds) => (media.degraded ? Math.min(MEDIA_RETRY_SECONDS, seconds) : seconds);

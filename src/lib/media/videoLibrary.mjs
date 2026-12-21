import { publicServerClient } from '../publicContent.mjs';
import { loadMediaCatalog, readMediaRows, REQUEST_READ_TIMEOUTS_MS } from './publishedCatalog.mjs';
import { videoMatches, watchPath, videoTime } from './videoSearch.mjs';

const millis = value => Math.round(value * 1000);
function timestamp(value) {
  if (!/^(?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3}$/.test(value)) return NaN;
  return millis(value.split(':').reduce((sum, n) => sum * 60 + Number(n), 0));
}
export function parseCaptions(vtt, durationMs) {
  const blocks = vtt.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n[ \t]*\n/);
  if (!/^WEBVTT\b/.test(blocks.shift())) return [];
  return blocks.flatMap(block => {
    const lines = block.trim().split('\n');
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) return [];
    if (!lines[0].includes('-->')) lines.shift();
    const [a, arrow, b] = (lines.shift() || '').split(/\s+/);
    const startMs = timestamp(a), endMs = Math.min(durationMs, timestamp(b));
    const text = lines.join(' ').replace(/<[^>]*>/g, '').trim().slice(0, 400);
    return arrow === '-->' && text && startMs >= 0 && endMs > startMs ? [{ startMs, endMs, text, source: 'caption' }] : [];
  }).slice(0, 300);
}

async function captions(demo) {
  if (!demo.captions) return [];
  // publishedDemo constructs this URL exclusively from the configured media origin.
  const response = await fetch(demo.captions, { signal: AbortSignal.timeout(2200), redirect: 'error' });
  if (!response.ok) throw new Error('Caption read failed');
  const parts = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > 160000) throw new Error('Caption file too large');
    parts.push(bytes);
  }
  return parseCaptions(Buffer.concat(parts).toString(), millis(demo.seconds));
}

export function indexDemo(demo, cues) {
  const durationMs = millis(demo.seconds);
  const chapters = [...demo.chapters].sort((a, b) => a.seconds - b.seconds);
  const moments = chapters.map((c, i) => ({
    source: 'chapter', text: c.title, startMs: millis(c.seconds), endMs: millis(chapters[i + 1]?.seconds ?? demo.seconds),
    ...(c.href ? { href: c.href } : {}),
  })).filter(m => m.startMs < m.endMs).concat(cues).sort((a, b) => a.startMs - b.startMs);
  return { ...demo, chapters, durationMs, moments, captionsUnavailable: Boolean(demo.captions && !cues.length) };
}

async function visible(client, table) {
  const { rows } = await readMediaRows(() => {
    const query = client.from(table).select('id');
    return table === 'Projects' ? query.eq('publication_status', 'PUBLISHED') : query;
  });
  if (!rows) throw new Error('Publication lookup unavailable');
  return new Set(rows.map(item => String(item.id)));
}
export function visibleDemo(demo, projects, blogs) {
  if (!/^[a-z0-9-]{1,80}$/.test(demo.id) || !demo.qualities.length) return false;
  if (demo.id === 'yuqi-intro') return true;
  const [kind, id] = demo.contentId.split(':');
  return (kind === 'project' ? projects : blogs).has(id)
    && demo.href === '/' + (kind === 'project' ? 'work' : 'blog') + '-single/' + id;
}
export async function readLibrary(client = publicServerClient(), env = process.env) {
  if (!client || !env.NEXT_PUBLIC_MEDIA_BASE_URL) throw new Error('No media configuration');
  const [media, projects, blogs] = await Promise.all([
    loadMediaCatalog(client, env, { timeouts: REQUEST_READ_TIMEOUTS_MS }), visible(client, 'Projects'), visible(client, 'Blogs'),
  ]);
  if (media.introStatus === 'unavailable') throw new Error('Media unavailable');
  const demos = [media.intro, ...media.demos].filter(d => d && visibleDemo(d, projects, blogs));
  return Promise.all(demos.map(async d => indexDemo(d, await captions(d).catch(() => []))));
}

// Coalesce concurrent reads. Never serve stale entries on refresh failure.
let pending, snapshot, expires = 0;
export async function library() {
  if (Date.now() < expires) return snapshot;
  if (!pending) pending = readLibrary().then(rows => {
    snapshot = rows;
    expires = Date.now() + (rows.some(v => v.captionsUnavailable) ? 5000 : 45000);
    return rows;
  }).finally(() => { pending = null; });
  return pending;
}

export function videoRows(videos, q) {
  return videoMatches(videos, q).map(({ video: v, matches }, i) => {
    const cue = matches[0];
    return { id: 'VIDEO:' + v.id, source: 'Video', sourceTable: 'videos', sourceId: v.id,
      title: v.title, description: cue ? videoTime(cue.startMs) + ' · ' + cue.text : v.summary,
      url: watchPath(v.id, cue?.startMs), tags: videoTime(v.durationMs), rank: i + 1 };
  });
}

// Overlap the optional video lookup with ranked search. A media outage
// must not take the text results down or hold them for the full media deadline.
export async function withVideos(search, q, read = library) {
  const available = read().catch(() => null);
  const payload = await search;
  if (!Array.isArray(payload.results)) return payload;
  let timer;
  try {
    const videos = await Promise.race([available, new Promise(resolve => { timer = setTimeout(() => resolve(null), 900); })]);
    if (!videos) return payload;
    const count = Math.min(3, Math.max(0, (payload.limit ?? 20) - payload.results.length));
    const rows = videoRows(videos, q).slice(0, count);
    if (!rows.length) return payload;
    const results = [...payload.results];
    results.splice(Math.min(results.length, 2), 0, ...rows);
    return { ...payload, results, total: (payload.total ?? payload.results.length) + rows.length };
  } catch { return payload; }
  finally { clearTimeout(timer); }
}

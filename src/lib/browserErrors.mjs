import { isPrivateAnalyticsPage } from './analyticsPagePolicy.mjs';

const pages = ['home', 'analytics', 'videos', 'blogs', 'blog-single', 'work-single', 'works-list',
  'life-blog', 'cv', 'architecture', 'engineering-lab', 'site-history', 'other'];
const names = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError',
  'ChunkLoadError', 'InvalidStateError', 'SecurityError', 'NotFoundError', 'QuotaExceededError'];
const hints = ['randomUUID', 'showModal', 'scrollTop', 'removeChild', 'insertBefore', 'documentElement',
  'getRandomValues', 'matchMedia', 'structuredClone', 'requestSubmit', 'localStorage', 'sessionStorage'];
const allowed = {
  kind: ['exception', 'rejection', 'render', 'script', 'workspace-load', 'workspace-render'],
  scope: ['page', 'chat', 'workspace', 'new-task'],
  page: pages,
  browser: ['Chrome', 'Safari', 'Firefox', 'Edge', 'Other'],
  device: ['mobile', 'desktop'],
  name: names,
  reason: [...hints, 'chunk', 'network', 'null-reference', 'missing-function', 'react', 'other'],
};

// Validate again on the server. No arbitrary messages, stack strings, URLs or component props.
export function validBrowserError(row) {
  return !!row && Object.keys(row).length === Object.keys(allowed).length + 1 &&
    Object.entries(allowed).every(([key, values]) => values.includes(row[key])) &&
    Array.isArray(row.frames) && row.frames.length <= 4 && row.frames.every(frame =>
      typeof frame === 'string' && /^[a-f0-9]{8,32}:\d{1,8}:\d{1,8}$/.test(frame));
}

function reason(error) {
  const message = typeof error?.message === 'string' ? error.message.slice(0, 400) : '';
  if (error?.name === 'ChunkLoadError' || /loading (css )?chunk/i.test(message)) return 'chunk';
  if (/failed to fetch|load failed|networkerror/i.test(message)) return 'network';
  const hint = hints.find(key => message.includes(key));
  if (hint) return hint;
  if (/null|undefined/i.test(message)) return 'null-reference';
  if (/not a function/i.test(message)) return 'missing-function';
  return /Minified React error/.test(message) ? 'react' : 'other';
}

function frameLocations(error, origin) {
  // Read just the generated asset hash and position from same-origin Chrome/Safari stack frames.
  const locations = new Set();
  if (typeof error?.stack !== 'string') return [];
  for (const line of error.stack.slice(0, 6000).split('\n')) {
    if (!line.trimStart().startsWith('at ') && !line.includes('@')) continue;
    const match = line.match(/(https?:\/\/[^/\s]+)\/_next\/static\/chunks\/[^\s?#]*?([a-f0-9]{8,32})\.js:(\d{1,8}):(\d{1,8})\)?$/);
    if (match?.[1] === origin) locations.add(match.slice(2).join(':'));
    if (locations.size === 4) break;
  }
  return [...locations];
}

function browserFamily(ua) {
  if (/Edg(?:A|iOS)?\//.test(ua)) return 'Edge';
  if (/Firefox|FxiOS/.test(ua)) return 'Firefox';
  if (/Chrome|CriOS/.test(ua)) return 'Chrome';
  return /Safari/.test(ua) ? 'Safari' : 'Other';
}

export function createBrowserReporter(win, consent, now = Date.now) {
  const recent = new Map();
  function report(kind, error, scope) {
    try {
      const { pathname, origin } = win.location;
      if (consent() !== 'granted' || isPrivateAnalyticsPage(pathname) || error?.name === 'AbortError' || error?.cancelled) return;
      const route = pathname.replace(/^\/en\//, '/').split('/')[1] || 'home';
      const panel = win.document.querySelector('dialog[open][data-workspace]');
      const opening = win.document.querySelector('#__chat_widget_root [data-opening-workspace]');
      const row = {
        kind, scope: scope || panel?.dataset.workspace || opening?.dataset.openingWorkspace ||
          (win.document.querySelector('#__chat_widget_root .bot-messages') ? 'chat' : 'page'),
        page: pages.includes(route) ? route : 'other',
        browser: browserFamily(win.navigator.userAgent), device: win.innerWidth < 821 ? 'mobile' : 'desktop',
        name: names.includes(error?.name) ? error.name : 'Error',
        reason: kind === 'script' || kind === 'workspace-load' ? 'chunk' : reason(error),
        frames: frameLocations(error, origin),
      };
      if (!validBrowserError(row)) return;
      const body = JSON.stringify(row);
      const time = now();
      for (const [key, at] of recent) if (time - at >= 60000) recent.delete(key);
      if (recent.has(body) || recent.size >= 5) return;
      recent.set(body, time);
      win.fetch('/api/browser-errors', {
        method: 'POST', mode: 'same-origin', credentials: 'omit', referrerPolicy: 'origin',
        keepalive: true, headers: { 'Content-Type': 'application/json' }, body,
      }).catch(() => {});
    } catch { /* A diagnostic must never become another application error. */ }
  }
  function caught(event) {
    if (event.target?.tagName === 'SCRIPT') {
      if (typeof event.target.src === 'string' && event.target.src.startsWith(win.location.origin + '/_next/static/')) report('script');
    } else if (event.error && (!event.filename || event.filename.startsWith(win.location.origin + '/'))) {
      report('exception', event.error);
    }
  }
  const rejected = event => report('rejection', event.reason);
  function listen() {
    win.addEventListener('error', caught, true);
    win.addEventListener('unhandledrejection', rejected);
    return () => {
      win.removeEventListener('error', caught, true);
      win.removeEventListener('unhandledrejection', rejected);
    };
  }
  return { report, listen };
}

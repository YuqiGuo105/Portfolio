import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserReporter, validBrowserError } from '../src/lib/browserErrors.mjs';
import { browserErrorHistory, browserErrorIngest } from '../src/lib/server/browserErrors.mjs';
import { memoryStore } from '../src/lib/discovery/store.mjs';

const origin = 'https://www.yuqi.site';
const headers = { origin, host: 'www.yuqi.site', 'content-type': 'application/json' };
const body = {
  kind: 'workspace-render', scope: 'new-task', page: 'work-single', device: 'mobile',
  name: 'TypeError', reason: 'scrollTop', browser: 'Safari', frames: ['abcdef1234:1:300'],
};

function browser() {
  const sent = [], handlers = {};
  const win = {
    location: { origin, pathname: '/work-single/private-id', search: '?secret=token' },
    innerWidth: 390, navigator: { userAgent: 'Version/16.4 Safari/602.1' },
    document: { querySelector: selector => selector.startsWith('dialog') ? { dataset: { workspace: 'new-task' } } : null },
    addEventListener(name, fn) { handlers[name] = fn; },
    removeEventListener(name, fn) { if (handlers[name] === fn) delete handlers[name]; },
    fetch(url, options) { sent.push({ url, ...options }); return Promise.reject(new Error('offline')); },
  };
  return { win, sent, handlers };
}

function response() {
  return {
    headers:{}, setHeader(k,v) { this.headers[k] = v; },
    status(code) { this.code = code; return this; },
    end() {}, json(data) { this.data = data; },
  };
}

test('Chrome and WebKit send only approved categories and first-party asset locations', () => {
  for (const prefix of ['at read (', 'read@']) {
    const { win, sent } = browser();
    const err = new TypeError('private draft: name@example.test scrollTop');
    err.stack = prefix + origin + '/_next/static/chunks/771-abcdef1234.js:1:300)\n' +
      ' at ' + origin + '/work-single/private-id?secret=token:2:1\n at https://external.test/_next/static/chunks/11223344.js:1:2';
    const reporter = createBrowserReporter(win, () => 'granted');
    reporter.report('workspace-render', err);
    assert.deepEqual(JSON.parse(sent[0].body), body);
    assert.equal(sent[0].credentials, 'omit');
    assert.equal(sent[0].referrerPolicy, 'origin');
    assert.doesNotMatch(JSON.stringify(sent), /private|@|external|secret|token/);
    reporter.report('exception', { get stack() { throw Error('hostile getter'); } });
    assert.equal(sent.length, 1);
  }
});

test('unhandled events respect opt-outs, private routes, cleanup, deduplication and a per-minute budget', () => {
  const { win, sent, handlers } = browser();
  let consent = 'denied', time = 0;
  const reporter = createBrowserReporter(win, () => consent, () => time);
  const stop = reporter.listen();
  const event = { error:new Error('not stored'), filename:origin + '/app.js' };
  handlers.error(event);
  consent = 'granted';
  win.location.pathname = '/en/admin/operations';
  handlers.error(event);
  win.location.pathname = '/';
  handlers.error({ ...event, filename:'chrome-extension://private/content.js' });
  handlers.unhandledrejection({reason:{name:'AbortError'}});
  assert.equal(sent.length, 0);
  handlers.error(event);
  handlers.error(event);
  handlers.unhandledrejection({reason:'private string'});
  handlers.error({target:{tagName:'SCRIPT',src:origin + '/_next/static/chunks/2048.js'}});
  assert.deepEqual(sent.map(x => JSON.parse(x.body).kind), ['exception','rejection','script']);
  for (const msg of ['scrollTop','randomUUID','removeChild','showModal']) reporter.report('render',new Error(msg));
  assert.equal(sent.length, 5);
  time += 60000;
  handlers.error(event);
  assert.equal(sent.length, 6);
  stop();
  assert.deepEqual(handlers, {});
});

test('ingestion rejects cross-site, oversized fields, forged context, opt-outs and abuse before logging', async () => {
  const logs = [];
  const ingest = browserErrorIngest({limited:async()=>true,log:(...args)=>logs.push(args)});
  for (const [patch, code] of [
    [{method:'GET'},405], [{headers:{...headers,origin:'https://other.test'}},403],
    [{headers:{...headers,origin:''}},403], [{headers:{...headers,'content-type':'text/plain'}},415],
    [{headers:{...headers,dnt:'1'}},204], [{body:{...body, message:'private draft'}},400],
    [{body:{...body, page:'/admin'}},400], [{body:{...body, frames:['https://private']}},400],
    [{body:{...body, frames:Array(5).fill(body.frames[0])}},400], [{body:{...body, release:'spoof'}},400],
    [{},429],
  ]) {
    const res = response();
    await ingest({method:'POST',headers,body,...patch},res);
    assert.equal(res.code, code);
  }
  assert.equal(validBrowserError(null),false);
  assert.deepEqual(logs, []);
});

test('admin-only history is newest first, bounded by time and size, with runtime fallback on outage', async () => {
  let time = 1000;
  const store = memoryStore(()=>time);
  const logs = [];
  const options = { limited:async()=>false, now:()=>time, getStore:()=>store, log:(...args)=>logs.push(args) };
  const ingest = browserErrorIngest(options);
  const read = async (authorize, getStore=options.getStore) => {
    const res = response();
    await browserErrorHistory({...options,authorize,getStore})({method:'GET'},res);
    return res;
  };
  const allow = async()=>true;
  const down = () => { throw Error('not available'); };
  const req = {method:'POST',headers,body};
  for (let i=0; i<201; i++) {
    time += 61000;
    await ingest(req,response());
  }
  const blocked = await read((req,res)=>{ res.status(401).end(); return null; });
  assert.equal(blocked.code,401);
  assert.equal(blocked.data,undefined);
  const ok = await read(allow);
  assert.equal(ok.headers['Cache-Control'],'private, no-store');
  assert.equal(ok.data.events.length,200);
  assert.equal(ok.data.events[0].at,time);
  time += 7*86400000 - 1;
  await ingest(req,response());
  time += 2;
  assert.equal((await read(allow)).data.events.length,1);
  assert.equal((await read(allow,down)).code,503);
  const res = response();
  await browserErrorIngest({...options,getStore:down})(req,res);
  assert.equal(res.code,204);
  assert.equal(logs.at(-1)[0],'[browser-error]');
  assert.equal(JSON.parse(logs.at(-1)[1]).cached,false);
});

// Explicit content release; credentials stay in memory and writes are opt-in.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { applyWorkflowDraft } from '../src/lib/articleWorkflowDraft.mjs';

const project = 'portfolio-notify-prod';
const admin = 'https://portfolio-admin-service-y45c2mnbja-uc.a.run.app';
const write = process.argv.includes('--write');
if (write) assert.equal(process.env.WORKFLOW_RELEASE_CONFIRM, project, 'Explicit release confirmation required');
const platform = process.argv.includes('--platform');
const drafts = JSON.parse(await readFile(new URL(platform ? '../docs/content-drafts/platform-workflows.json' : '../docs/content-drafts/article-workflows.json', import.meta.url)));
const overviews = JSON.parse(await readFile(new URL('../docs/content-drafts/article-overviews.json', import.meta.url)));
const credential = execFileSync('gcloud', ['secrets', 'versions', 'access', 'latest', '--secret', 'ADMIN_SECRET', '--project', project],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const call = async (suffix, method = 'GET', body) => {
  const response = await fetch(`${admin}/api/admin/content${suffix}`, {
    method, headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': credential },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120000),
  });
  assert.ok(response.ok, `Content API ${method} returned ${response.status}`);
  return response.json();
};
const hash = body => createHash('sha256').update(body).digest('hex');
const note = 'Add article-authored interactive workflow overview and playback';
const metadata = content => {
  const { content: body, raw, ...rest } = content;
  const { updated_at, ...stableRaw } = raw || {};
  return { ...rest, raw: stableRaw };
};
const plans = [];
// Validate every article before writing any. No draft file is read by public pages.
for (const draft of drafts) {
  const overview = overviews.find(item => item.sourceId === draft.sourceId);
  assert.ok(draft.diagrams || overview, 'Missing reviewed overview');
  const next = applyWorkflowDraft(draft.originalContent, draft.diagrams ? draft : {
    ...draft, workflow: { ...overview.workflow, paths: draft.workflow.paths },
  });
  const suffix = `/${draft.sourceType}/${draft.sourceId}`;
  const before = await call(suffix);
  assert.equal(before.content.raw.publication_status, 'PUBLISHED');
  assert.ok([draft.originalContent, next].includes(before.content.content), `Article changed: ${draft.sourceId}`);
  plans.push({ suffix, before, next, sourceId: draft.sourceId });
}
const report = [];
for (const plan of plans) {
  const { suffix, before, next, sourceId } = plan;
  const entry = { sourceId, title: before.content.title, previousVersion: before.latestVersion?.version,
    previousHash: hash(before.content.content), nextHash: hash(next), notifySubscribers: false };
  report.push(entry);
  if (!write) continue;
  // The existing API has no conditional write header. Re-read immediately and fail
  // if content or version moved; never blindly retry an uncertain write response.
  const fresh = await call(suffix);
  assert.equal(fresh.content.content, before.content.content, 'Article changed before write');
  assert.equal(fresh.latestVersion?.version, before.latestVersion?.version, 'Version changed before write');
  assert.deepEqual(metadata(fresh.content), metadata(before.content));
  if (fresh.content.content !== next) {
    await call(suffix, 'PUT', { data: { content: next }, publish: false, changeNote: note });
  }
  const updated = await call(suffix);
  assert.equal(updated.content.content, next, 'Stored article differs from approved workflow');
  assert.deepEqual(metadata(updated.content), metadata(before.content), 'Unrelated article metadata changed');
  // Resume safely if an earlier run already published this exact snapshot.
  if (updated.latestVersion?.content !== next || updated.latestVersion?.changeNote !== note) {
    const result = await call(`${suffix}/publish`, 'POST', {
      changeNote: note, notifySubscribers: false, audience: 'NONE',
    });
    assert.equal(result.outboxEvent.payload.notifySubscribers, false);
    assert.equal(result.outboxEvent.payload.audience, 'NONE');
    entry.outboxId = result.outboxEvent.id;
  }
  const after = await call(suffix);
  assert.equal(after.content.content, next);
  assert.equal(after.latestVersion.content, next);
  assert.deepEqual(metadata(after.content), metadata(before.content));
  entry.version = after.latestVersion.version;
  entry.jobs = after.recentIndexingJobs.map(job => ({ id: job.id, type: job.jobType, version: job.sourceVersion, status: job.status }));
  console.log(JSON.stringify({ ...entry, status: 'published' }));
}
if (process.env.WORKFLOW_RELEASE_REPORT) {
  await writeFile(process.env.WORKFLOW_RELEASE_REPORT, JSON.stringify(report, null, 2));
}
if (!write) console.log(JSON.stringify({ mode: 'read-only', articles: report }, null, 2));

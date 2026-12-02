import { readFile } from 'node:fs/promises';
import { engagementStore } from '../../src/lib/contentEngagement.mjs';

export const PROJECT = '8edf9020-39b6-4db4-83b3-43c459bef1cf';
export const BLOG = 'df9bed8e-163b-41bb-82be-7f970eb7875d';
export async function createEngagementDatabase({ seed = false, path, legacy = true } = {}) {
  if (!process.env.PGLITE_MODULE) throw Error('Set PGLITE_MODULE to the installed PGlite entrypoint.');
  const { PGlite } = await import(process.env.PGLITE_MODULE);
  const db = new PGlite(path);
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public."Projects" (id uuid primary key, publication_status text);
    create table public."Blogs" (id uuid primary key);
    create table public.blog_comments (id integer primary key, blog_id text, blog_type text, author_name text, author_email text, content text, is_approved boolean, created_at timestamptz);
    insert into public."Projects" values ('${PROJECT}', 'PUBLISHED');
    insert into public."Blogs" values ('${BLOG}');
    insert into public.blog_comments values (1, '${BLOG}', 'technical', 'Previous reader', 'private@example.invalid', 'A comment from before the redesign.', true, '2026-11-01T10:00:00Z');
    grant select on public."Projects", public."Blogs" to service_role;
  `);
  if (!legacy) await db.exec('drop table public.blog_comments');
  const migration = await readFile(new URL('../../supabase/migrations/20261201224614_content_engagement.sql', import.meta.url), 'utf8');
  await db.exec(migration);
  if (seed) await db.query(`insert into public.content_comments(content_type, content_id, visitor_hash, request_id, author_name, body, status)
    values ('PROJECT', $1, repeat('0',64), gen_random_uuid(), 'Alex', 'The separation between publishing and indexing makes the recovery path really clear.', 'approved')`, [PROJECT]);
  await db.exec('set role service_role');
  const rpc = async (name, args) => {
    if (!/^content_engagement_[a-z_]+$/.test(name) || Object.keys(args).some(key => !/^p_[a-z_]+$/.test(key))) throw Error('Invalid SQL function');
    const params = Object.keys(args).map((key, index) => `${key} := $${index + 1}`).join(', ');
    const rows = ['content_engagement_comments', 'content_engagement_review_list'].includes(name);
    try {
      const result = await db.query(rows ? `select * from public.${name}(${params})` : `select public.${name}(${params}) as value`, Object.values(args));
      return { data: JSON.parse(JSON.stringify(rows ? result.rows : result.rows[0].value)) };
    } catch (error) { return { error }; }
  };
  return { db, store: engagementStore(rpc), rpc };
}

-- Server-only storage. No browser role can insert votes, approve comments or read identities.
create table public.content_reactions (
  content_type text not null check (content_type in ('PROJECT', 'BLOG')),
  content_id uuid not null,
  visitor_hash char(64) not null,
  reaction text not null check (reaction in ('like', 'love', 'insightful', 'smile')),
  created_at timestamptz not null default now(),
  primary key (content_type, content_id, visitor_hash, reaction)
);
create table public.content_comments (
  id uuid primary key default gen_random_uuid(),
  content_type text not null check (content_type in ('PROJECT', 'BLOG')),
  content_id uuid not null,
  visitor_hash char(64) not null,
  request_id uuid not null,
  author_name text not null check (length(btrim(author_name)) > 0),
  body text not null check (length(btrim(body)) > 0),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by text,
  unique (visitor_hash, request_id)
);
create index content_comments_public on public.content_comments(content_type, content_id, created_at desc, id desc) where status = 'approved';
create index content_comments_review on public.content_comments(status, created_at, id);
alter table public.content_reactions enable row level security;
alter table public.content_comments enable row level security;
revoke all on public.content_reactions, public.content_comments from public, anon, authenticated;
grant select, insert, update, delete on public.content_reactions, public.content_comments to service_role;

create function public.content_engagement_legacy_comment_guard() returns trigger
language plpgsql security invoker set search_path = '' as $$ begin
  if new.blog_type = 'technical' then
    raise exception 'Reload this article to use the moderated comments form' using errcode = '23514';
  end if;
  return new;
end $$;

-- Copy technical-blog comments without emails; leave the legacy table and Life behavior intact.
do $$ begin
  if to_regclass('public.blog_comments') is not null then
    lock table public.blog_comments in share row exclusive mode;
    insert into public.content_comments(id, content_type, content_id, visitor_hash, request_id, author_name, body, status, created_at)
    select md5('legacy-blog-comment:' || c.id::text)::uuid, 'BLOG', b.id,
      md5('legacy:' || c.id::text) || md5('comment:' || c.id::text),
      md5('legacy-blog-comment:' || c.id::text)::uuid,
      coalesce(nullif(btrim(c.author_name), ''), 'Anonymous'), c.content,
      case when c.is_approved then 'approved' else 'pending' end, coalesce(c.created_at, now())
    from public.blog_comments c join public."Blogs" b on b.id::text = c.blog_id::text
    where c.blog_type = 'technical' and length(btrim(c.content)) > 0
    on conflict do nothing;
    -- Stale technical-blog tabs must not keep writing to the retired path after backfill.
    -- A trigger also protects installations where legacy RLS has not been enabled.
    create trigger content_engagement_legacy_comment_guard before insert on public.blog_comments
      for each row execute function public.content_engagement_legacy_comment_guard();
  end if;
end $$;

create function public.content_engagement_exists(p_type text, p_id text) returns boolean
language sql stable security invoker set search_path = '' as $$
  select case when p_type = 'PROJECT' then exists (
    select 1 from public."Projects" where id = p_id::uuid and publication_status = 'PUBLISHED'
  ) when p_type = 'BLOG' then exists (
    select 1 from public."Blogs" b where id = p_id::uuid
      and coalesce(to_jsonb(b)->>'publication_status', 'PUBLISHED') = 'PUBLISHED'
  ) else false end
$$;
create function public.content_engagement_summary(p_type text, p_id text, p_visitor text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('counts', jsonb_build_object(
    'like', count(*) filter(where reaction = 'like'), 'love', count(*) filter(where reaction = 'love'),
    'insightful', count(*) filter(where reaction = 'insightful'), 'smile', count(*) filter(where reaction = 'smile')),
    'mine', coalesce(jsonb_agg(reaction) filter(where visitor_hash = p_visitor), '[]'::jsonb),
    'commentCount', (select count(*) from public.content_comments where content_type = p_type and content_id = p_id::uuid and status = 'approved'))
  from public.content_reactions where content_type = p_type and content_id = p_id::uuid
$$;
create function public.content_engagement_comments(p_type text, p_id text, p_before_time timestamptz, p_before_id uuid)
returns table(id uuid, author_name text, body text, created_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select id, author_name, body, created_at from public.content_comments
  where content_type = p_type and content_id = p_id::uuid and status = 'approved'
    and (p_before_time is null or (created_at, id) < (p_before_time, p_before_id))
  order by created_at desc, id desc limit 21
$$;
create function public.content_engagement_react(p_type text, p_id text, p_visitor text, p_reaction text, p_active boolean) returns void
language plpgsql security invoker set search_path = '' as $$ begin
  if not public.content_engagement_exists(p_type, p_id) then raise exception 'Content unavailable'; end if;
  if p_active then
    insert into public.content_reactions(content_type, content_id, visitor_hash, reaction)
    values(p_type, p_id::uuid, p_visitor, p_reaction) on conflict do nothing;
  else
    delete from public.content_reactions where content_type = p_type and content_id = p_id::uuid and visitor_hash = p_visitor and reaction = p_reaction;
  end if;
end $$;
create function public.content_engagement_comment(p_type text, p_id text, p_visitor text, p_name text, p_body text, p_request uuid) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare saved public.content_comments;
begin
  if not public.content_engagement_exists(p_type, p_id) then raise exception 'Content unavailable'; end if;
  if length(p_name) > 80 or length(p_body) > 4000 then raise exception 'Comment too long'; end if;
  insert into public.content_comments(content_type, content_id, visitor_hash, request_id, author_name, body)
    values(p_type, p_id::uuid, p_visitor, p_request, p_name, p_body) on conflict (visitor_hash, request_id) do nothing;
  select * into saved from public.content_comments where visitor_hash = p_visitor and request_id = p_request;
  if saved.content_type <> p_type or saved.content_id <> p_id::uuid or saved.author_name <> p_name or saved.body <> p_body then
    raise exception 'Request id reused' using errcode = '23505';
  end if;
  return jsonb_build_object('id', saved.id, 'status', saved.status);
end $$;
create function public.content_engagement_review_list(p_status text, p_after_time timestamptz default null, p_after_id uuid default null)
returns table(id uuid, content_type text, content_id uuid, author_name text, body text, status text, created_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select id, content_type, content_id, author_name, body, status, created_at
    from public.content_comments where status = p_status
      and (p_after_time is null or (created_at, id) > (p_after_time, p_after_id))
    order by created_at, id limit 51
$$;
create function public.content_engagement_review(p_comment uuid, p_status text, p_expected text, p_actor text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare saved public.content_comments;
begin
  if p_status not in ('approved', 'rejected') or p_actor is null or p_actor = '' then raise exception 'Invalid review'; end if;
  update public.content_comments set status = p_status, reviewed_at = now(), reviewed_by = p_actor
    where id = p_comment and status = p_expected returning * into saved;
  if not found then return null; end if;
  return jsonb_build_object('id', saved.id, 'status', saved.status);
end $$;

-- PostgreSQL grants EXECUTE to PUBLIC by default; explicitly close each endpoint.
do $$ declare fn regprocedure; begin
  for fn in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'content_engagement_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;

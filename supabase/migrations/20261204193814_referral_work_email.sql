-- Explicit admin forwards only. No status triggers and no historical emails.
create table public.referral_forward_mail (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.referral_requests(id) on delete cascade,
  actor_id text not null check (char_length(actor_id) between 1 and 200),
  fingerprint char(64) not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 98304),
  state text not null default 'queued' check (state in ('queued', 'sending', 'accepted', 'failed')),
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  first_attempt_at timestamptz,
  attempts integer not null default 0,
  lease_token uuid,
  lease_until timestamptz,
  sent_at timestamptz,
  error_code text check (error_code in ('provider_error', 'attachment_unavailable', 'delivery_unknown')),
  unique (request_id, actor_id, fingerprint)
);
create index referral_forward_mail_due_idx on public.referral_forward_mail(next_attempt_at) where state in ('queued', 'sending');
create index referral_forward_mail_request_idx on public.referral_forward_mail(request_id, created_at desc);
alter table public.referral_forward_mail enable row level security;
revoke all on public.referral_forward_mail from public, anon, authenticated;
grant select, insert, update, delete on public.referral_forward_mail to service_role;

create function public.claim_referral_forward_mail(retry_ambiguous boolean)
returns setof public.referral_forward_mail language plpgsql security invoker set search_path = '' as $$
begin
  -- Resend idempotency keys last 24h. Stop before that window, even after a worker crash.
  update public.referral_forward_mail q set state = 'failed', error_code = 'delivery_unknown', lease_token = null, lease_until = null
    where q.state in ('queued', 'sending') and (q.lease_until is null or q.lease_until < now())
      and (q.attempts >= 5 or q.first_attempt_at < now() - interval '23 hours'
        or (not retry_ambiguous and q.state = 'sending'));
  return query
    update public.referral_forward_mail q set state = 'sending', attempts = q.attempts + 1,
      lease_token = gen_random_uuid(), lease_until = now() + interval '90 seconds', first_attempt_at = coalesce(q.first_attempt_at, now())
    where q.id in (
      select m.id from public.referral_forward_mail m where m.state in ('queued', 'sending')
        and m.next_attempt_at <= now() and (m.lease_until is null or m.lease_until < now())
      order by m.created_at limit 1 for update skip locked)
    returning q.*;
end;
$$;

create function public.finish_referral_forward_mail(mail_id uuid, token uuid, accepted boolean, retryable boolean, failure_code text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update public.referral_forward_mail q set
    state = case when accepted then 'accepted' when retryable and q.attempts < 5 then 'queued' else 'failed' end,
    sent_at = case when accepted then now() else null end,
    error_code = case when accepted then null else failure_code end,
    next_attempt_at = now() + make_interval(secs => least(3600, 60 * q.attempts * q.attempts)),
    lease_token = null, lease_until = null
  where q.id = mail_id and q.lease_token = token and q.state = 'sending' and q.lease_until > now();
  return found;
end;
$$;

create function public.latest_referral_forward_mail(request_ids uuid[])
returns table(id uuid, "requestId" uuid, "to" text, state text, at timestamptz, error text)
language sql security invoker set search_path = '' as $$
  select distinct on (m.request_id) m.id, m.request_id, m.payload->>'to', m.state, coalesce(m.sent_at, m.created_at), m.error_code
  from public.referral_forward_mail m where m.request_id = any(request_ids)
  order by m.request_id, m.created_at desc, m.id desc;
$$;

revoke all on function public.claim_referral_forward_mail(boolean) from public, anon, authenticated;
revoke all on function public.finish_referral_forward_mail(uuid, uuid, boolean, boolean, text) from public, anon, authenticated;
revoke all on function public.latest_referral_forward_mail(uuid[]) from public, anon, authenticated;
grant execute on function public.claim_referral_forward_mail(boolean) to service_role;
grant execute on function public.finish_referral_forward_mail(uuid, uuid, boolean, boolean, text) to service_role;
grant execute on function public.latest_referral_forward_mail(uuid[]) to service_role;

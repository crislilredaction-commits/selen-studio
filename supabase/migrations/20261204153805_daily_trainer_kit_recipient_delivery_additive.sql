-- Multi-trainer consent is explicit and is never inferred from old single-recipient consent.
create table public.daily_trainer_kit_recipient_approvals (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.daily_trainer_kit_drafts(session_id) on delete cascade,
  trainer_id uuid not null, user_id uuid not null,
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  approval_key text not null check (approval_key ~ '^[0-9a-f]{64}$'),
  revision bigint not null check (revision > 0),
  archive_sha text not null check (archive_sha ~ '^[0-9a-f]{64}$'),
  approved_by uuid not null, approved_at timestamptz not null default now(),
  earliest_at timestamptz not null, cutoff_at timestamptz not null,
  next_check_at timestamptz not null default now(),
  active boolean not null default true,
  deactivated_at timestamptz,
  check (active = (deactivated_at is null)),
  check (earliest_at < cutoff_at and approved_at < cutoff_at)
);
create unique index trainer_kit_active_approval_profile on public.daily_trainer_kit_recipient_approvals(session_id,trainer_id) where active;
create unique index trainer_kit_active_approval_user on public.daily_trainer_kit_recipient_approvals(session_id,user_id) where active;
create unique index trainer_kit_active_approval_email on public.daily_trainer_kit_recipient_approvals(session_id,email_hash) where active;
create index daily_trainer_recipient_due_idx on public.daily_trainer_kit_recipient_approvals(next_check_at,cutoff_at,session_id) where active;
create table public.daily_trainer_kit_recipient_attempts (
  token uuid primary key default gen_random_uuid(),
  -- No FK: the opaque deduplication marker must not block or disappear on deletion.
  session_id uuid not null, trainer_id uuid not null, user_id uuid not null,
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  approval_key text not null check (approval_key ~ '^[0-9a-f]{64}$'),
  state text not null check(state in ('reserved','accepted','uncertain','skipped')),
  provider_id text check(provider_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  updated_at timestamptz not null default now()
);
create unique index trainer_kit_attempt_profile_once on public.daily_trainer_kit_recipient_attempts(session_id,trainer_id) where state <> 'skipped';
create unique index trainer_kit_attempt_user_once on public.daily_trainer_kit_recipient_attempts(session_id,user_id) where state <> 'skipped';
create unique index trainer_kit_attempt_contact_once on public.daily_trainer_kit_recipient_attempts(session_id,email_hash) where state <> 'skipped';
alter table public.daily_trainer_kit_recipient_approvals enable row level security;
alter table public.daily_trainer_kit_recipient_attempts enable row level security;
revoke all on public.daily_trainer_kit_recipient_approvals,public.daily_trainer_kit_recipient_attempts from public,anon,authenticated,service_role;
grant select on public.daily_trainer_kit_recipient_approvals,public.daily_trainer_kit_recipient_attempts to service_role;

create function public.approve_daily_trainer_kit_recipients(
  p_session_id uuid, p_organisation_id uuid,p_revision bigint,p_archive_sha text,
  p_actor uuid,p_earliest timestamptz,p_cutoff timestamptz,p_updated_at timestamptz,p_entries jsonb
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_cutoff <= now() or p_earliest >= p_cutoff or jsonb_typeof(p_entries) is distinct from 'array' then return false; end if;
  if jsonb_array_length(p_entries)=0 then return false; end if;
  -- Exclusive lock serializes list replacement; no cross-recipient partial consent.
  perform 1 from public.daily_trainer_kit_drafts q
    join public.daily_session_dossiers d on d.session_id=q.session_id
    join public.daily_sessions s on s.id=d.session_id and s.organisation_id=d.organisation_id
    where q.session_id=p_session_id and d.organisation_id=p_organisation_id and q.revision=p_revision
      and q.fingerprint=p_archive_sha and s.updated_at=p_updated_at and s.status in ('draft','ready')
    for update of q;
  if not found then return false; end if;
  update public.daily_trainer_kit_recipient_approvals set active=false,deactivated_at=now()
    where session_id=p_session_id and active
    and not exists(select 1 from jsonb_to_recordset(p_entries) as j(trainer_id uuid,approval_key text)
      where j.trainer_id=daily_trainer_kit_recipient_approvals.trainer_id
        and j.approval_key=daily_trainer_kit_recipient_approvals.approval_key);
  insert into public.daily_trainer_kit_recipient_approvals
    (session_id,trainer_id,user_id,email_hash,approval_key,revision,archive_sha,approved_by,earliest_at,cutoff_at)
  select p_session_id,j.trainer_id,j.user_id,j.email_hash,j.approval_key,p_revision,p_archive_sha,p_actor,p_earliest,p_cutoff
  from jsonb_to_recordset(p_entries) as j(trainer_id uuid,user_id uuid,email_hash text,approval_key text)
  on conflict (session_id,trainer_id) where active do nothing;
  return true;
end;
$$;

create function public.reserve_daily_trainer_kit_recipient(
  p_session_id uuid, p_organisation_id uuid, p_trainer_id uuid,
  p_approval_key text, p_updated_at timestamptz, p_archive_sha text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare reserved uuid;
begin
  -- Legacy receipts do not identify their recipient. Never risk a second send.
  if exists(select 1 from public.daily_trainer_kit_send_attempts t where t.session_id=p_session_id
    and t.state in ('reserved','accepted','uncertain')) then return null; end if;
  insert into public.daily_trainer_kit_recipient_attempts(session_id,trainer_id,user_id,email_hash,approval_key,state)
  select a.session_id,a.trainer_id,a.user_id,a.email_hash,a.approval_key,'reserved'
  from public.daily_trainer_kit_recipient_approvals a
    join public.daily_trainer_kit_drafts q on q.session_id=a.session_id and q.fingerprint=p_archive_sha
    join public.daily_session_dossiers d on d.session_id=a.session_id
    join public.daily_sessions s on s.id=d.session_id and s.organisation_id=d.organisation_id
    join public.organisations o on o.id=d.organisation_id
  where a.active and a.session_id=p_session_id and a.trainer_id=p_trainer_id and a.approval_key=p_approval_key
    and d.organisation_id=p_organisation_id and s.updated_at=p_updated_at and s.status in ('draft','ready')
    and o.status <> 'archived' and not coalesce(o.client_notifications_paused,false)
    and a.earliest_at <= clock_timestamp() and clock_timestamp() < a.cutoff_at
  on conflict do nothing returning token into reserved;
  return reserved;
end;
$$;

create function public.finish_daily_trainer_kit_recipient(p_session_id uuid,p_token uuid,p_state text,p_provider_id text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_state not in ('accepted','uncertain','skipped') or
    (p_provider_id is not null and (p_state <> 'accepted' or p_provider_id !~ '^[A-Za-z0-9_-]{1,128}$')) then return false; end if;
  update public.daily_trainer_kit_recipient_attempts set state=p_state,provider_id=p_provider_id,updated_at=now()
    where token=p_token and session_id=p_session_id and state='reserved';
  return found;
end;
$$;

create function public.list_due_daily_trainer_kit_recipient_jobs(p_organisation_ids uuid[])
returns table(session_id uuid, organisation_id uuid, trainer_id uuid)
language sql security definer set search_path = '' as $$
with due as (
  select a.session_id,a.trainer_id,d.organisation_id
  from public.daily_trainer_kit_recipient_approvals a
    join public.daily_session_dossiers d on d.session_id=a.session_id
    join public.daily_sessions s on s.id=d.session_id and s.organisation_id=d.organisation_id
    join public.organisations o on o.id=d.organisation_id
  where a.active and a.next_check_at <= now() and a.earliest_at <= now() and now() < a.cutoff_at
    and d.organisation_id=any(p_organisation_ids) and s.status in ('draft','ready')
    and o.status <> 'archived' and not coalesce(o.client_notifications_paused,false)
    and not exists(select 1 from public.daily_trainer_kit_recipient_attempts t where t.session_id=a.session_id
      and t.state <> 'skipped' and (t.trainer_id=a.trainer_id or t.user_id=a.user_id or t.email_hash=a.email_hash))
    and not exists(select 1 from public.daily_trainer_kit_send_attempts t where t.session_id=a.session_id
      and t.state in ('reserved','accepted','uncertain'))
  order by a.next_check_at,a.cutoff_at,a.session_id,a.trainer_id limit 6
  for update of a skip locked
)
update public.daily_trainer_kit_recipient_approvals a set next_check_at=now()+ interval '30 minutes'
from due where a.active and a.session_id=due.session_id and a.trainer_id=due.trainer_id
returning a.session_id,due.organisation_id,a.trainer_id;
$$;

revoke all on function public.approve_daily_trainer_kit_recipients(uuid,uuid,bigint,text,uuid,timestamptz,timestamptz,timestamptz,jsonb),
  public.reserve_daily_trainer_kit_recipient(uuid,uuid,uuid,text,timestamptz,text),
  public.finish_daily_trainer_kit_recipient(uuid,uuid,text,text),public.list_due_daily_trainer_kit_recipient_jobs(uuid[])
from public,anon,authenticated;
grant execute on function public.approve_daily_trainer_kit_recipients(uuid,uuid,bigint,text,uuid,timestamptz,timestamptz,timestamptz,jsonb),
  public.reserve_daily_trainer_kit_recipient(uuid,uuid,uuid,text,timestamptz,text),
  public.finish_daily_trainer_kit_recipient(uuid,uuid,text,text),public.list_due_daily_trainer_kit_recipient_jobs(uuid[])
to service_role;

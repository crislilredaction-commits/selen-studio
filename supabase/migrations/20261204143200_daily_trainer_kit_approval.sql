-- Owner approval of the current private draft. This is not a mail outbox or sender.
create table public.daily_trainer_kit_approvals (
  session_id uuid primary key references public.daily_trainer_kit_drafts(session_id) on delete cascade,
  revision bigint not null check (revision > 0),
  approval_key text not null check (approval_key ~ '^[0-9a-f]{64}$'),
  archive_sha256 text not null check (archive_sha256 ~ '^[0-9a-f]{64}$'),
  draft_sha256 text not null check (draft_sha256 ~ '^[0-9a-f]{64}$'),
  approved_by uuid not null,
  approved_at timestamptz not null default now(),
  earliest_at timestamptz not null,
  cutoff_at timestamptz not null,
  check (earliest_at < cutoff_at and approved_at < cutoff_at)
);
alter table public.daily_trainer_kit_approvals enable row level security;
revoke all on public.daily_trainer_kit_approvals from public, anon, authenticated, service_role;
grant select on public.daily_trainer_kit_approvals to service_role;

create function public.approve_daily_trainer_kit(
  p_session_id uuid, p_organisation_id uuid, p_revision bigint,
  p_approval_key text, p_archive_sha256 text, p_draft_sha256 text, p_actor uuid,
  p_earliest timestamptz, p_cutoff timestamptz, p_session_updated_at timestamptz
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_cutoff <= now() or p_earliest >= p_cutoff then return false; end if;
  perform 1 from public.daily_trainer_kit_drafts q
    join public.daily_session_dossiers d on d.session_id = q.session_id
    join public.daily_sessions s on s.id = d.session_id and s.organisation_id = d.organisation_id
    where q.session_id = p_session_id and d.organisation_id = p_organisation_id
      and q.revision = p_revision and q.fingerprint = p_archive_sha256
      and s.status in ('draft','ready') and s.updated_at = p_session_updated_at
    for share of s, q;
  if not found then return false; end if;
  insert into public.daily_trainer_kit_approvals (session_id,revision,approval_key,archive_sha256,draft_sha256,approved_by,earliest_at,cutoff_at)
  values (p_session_id,p_revision,p_approval_key,p_archive_sha256,p_draft_sha256,p_actor,p_earliest,p_cutoff)
  on conflict (session_id) do update set
    revision = excluded.revision, approval_key = excluded.approval_key,
    archive_sha256 = excluded.archive_sha256, draft_sha256 = excluded.draft_sha256,
    approved_by = excluded.approved_by, approved_at = now(),
    earliest_at = excluded.earliest_at, cutoff_at = excluded.cutoff_at
  where daily_trainer_kit_approvals.approval_key <> excluded.approval_key;
  return true;
end;
$$;
revoke all on function public.approve_daily_trainer_kit(uuid,uuid,bigint,text,text,text,uuid,timestamptz,timestamptz,timestamptz)
  from public, anon, authenticated;
grant execute on function public.approve_daily_trainer_kit(uuid,uuid,bigint,text,text,text,uuid,timestamptz,timestamptz,timestamptz)
  to service_role;

-- Exclusive dispatch reservation for the future sender. Uncertain/reserved rows
-- are intentionally not retried. Never install an automatic resend around them.
create table public.daily_trainer_kit_send_attempts (
  session_id uuid primary key, -- opaque deduplication marker; does not block session deletion
  approval_key text not null,
  token uuid not null default gen_random_uuid(),
  state text not null check (state in ('reserved','accepted','uncertain','skipped')),
  reserved_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.daily_trainer_kit_send_attempts enable row level security;
revoke all on public.daily_trainer_kit_send_attempts from public, anon, authenticated, service_role;
grant select on public.daily_trainer_kit_send_attempts to service_role;

create function public.reserve_daily_trainer_kit(
  p_session_id uuid, p_organisation_id uuid, p_approval_key text, p_session_updated_at timestamptz
) returns uuid language plpgsql security definer set search_path = '' as $$
declare reservation uuid;
begin
  perform 1 from public.daily_trainer_kit_approvals a
    join public.daily_trainer_kit_drafts q on q.session_id = a.session_id and q.revision = a.revision and q.fingerprint = a.archive_sha256
    join public.daily_session_dossiers d on d.session_id = a.session_id
    join public.daily_sessions s on s.id = d.session_id and s.organisation_id = d.organisation_id
    where a.session_id = p_session_id and d.organisation_id = p_organisation_id
      and a.approval_key = p_approval_key and a.earliest_at <= clock_timestamp() and clock_timestamp() < a.cutoff_at
      and s.status in ('draft','ready') and s.updated_at = p_session_updated_at
    for share of s, q, a;
  if not found then return null; end if;
  insert into public.daily_trainer_kit_send_attempts (session_id,approval_key,state)
  values (p_session_id,p_approval_key,'reserved')
  on conflict (session_id) do update set token = gen_random_uuid(), approval_key = excluded.approval_key,
      state = excluded.state, reserved_at = now(), updated_at = now()
  where daily_trainer_kit_send_attempts.state = 'skipped'
  returning token into reservation;
  return reservation;
end;
$$;
create function public.finish_daily_trainer_kit(p_session_id uuid, p_token uuid, p_state text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_state not in ('accepted','uncertain','skipped') then return false; end if;
  update public.daily_trainer_kit_send_attempts set state = p_state, updated_at = now()
    where session_id = p_session_id and token = p_token and state = 'reserved';
  return found;
end;
$$;
revoke all on function public.reserve_daily_trainer_kit(uuid,uuid,text,timestamptz) from public, anon, authenticated;
revoke all on function public.finish_daily_trainer_kit(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.reserve_daily_trainer_kit(uuid,uuid,text,timestamptz) to service_role;
grant execute on function public.finish_daily_trainer_kit(uuid,uuid,text) to service_role;

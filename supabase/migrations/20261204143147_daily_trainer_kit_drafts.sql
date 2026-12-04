-- Private preparation only: no notification, publishing, sending, or backfill.
create table public.daily_trainer_kit_drafts (
  session_id uuid primary key references public.daily_session_dossiers(session_id) on delete cascade,
  queued_at timestamptz not null default now(),
  revision bigint not null default 0,
  fingerprint text check(fingerprint ~ '^[0-9a-f]{64}$'),
  archive_base64 text check(length(archive_base64) between 4 and 5600000),
  check ((fingerprint is null) = (archive_base64 is null))
);
alter table public.daily_trainer_kit_drafts enable row level security;
revoke all on public.daily_trainer_kit_drafts from public, anon, authenticated, service_role;
grant select on public.daily_trainer_kit_drafts to service_role;

create function public.seed_daily_trainer_kit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.daily_trainer_kit_drafts(session_id) values(new.session_id)
  on conflict(session_id) do nothing;
  return new;
end;
$$;
revoke all on function public.seed_daily_trainer_kit() from public, anon, authenticated;
create trigger daily_dossier_seed_trainer_kit after insert on public.daily_session_dossiers
for each row execute function public.seed_daily_trainer_kit();

-- Compare-and-swap. Identical retries keep the version, replacement drops the previous bytes.
create function public.freeze_daily_trainer_kit(
  p_session_id uuid, p_organisation_id uuid, p_revision bigint,
  p_fingerprint text, p_archive_base64 text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  current_draft public.daily_trainer_kit_drafts%rowtype;
begin
  if not exists (
    select 1 from public.daily_session_dossiers d
    join public.daily_sessions s on s.id = d.session_id and s.organisation_id = d.organisation_id
    where d.session_id = p_session_id and d.organisation_id = p_organisation_id
    and s.status not in ('archived','cancelled','canceled')
  ) then return false; end if;
  select * into current_draft from public.daily_trainer_kit_drafts
    where session_id = p_session_id for update;
  if not found then return false; end if;
  if current_draft.fingerprint is not distinct from p_fingerprint then return true; end if;
  if current_draft.revision is distinct from p_revision then return false; end if;
  update public.daily_trainer_kit_drafts set revision = revision + 1,
    fingerprint = p_fingerprint, archive_base64 = p_archive_base64
    where session_id = p_session_id;
  return true;
end;
$$;
revoke all on function public.freeze_daily_trainer_kit(uuid,uuid,bigint,text,text) from public, anon, authenticated;
grant execute on function public.freeze_daily_trainer_kit(uuid,uuid,bigint,text,text) to service_role;

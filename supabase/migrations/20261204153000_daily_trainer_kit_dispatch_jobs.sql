alter table public.daily_trainer_kit_approvals add column next_check_at timestamptz not null default now();

-- A changed approval replaces the old retry delay. A same-key retry changes nothing.
create function public.reset_daily_trainer_kit_delivery_check() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.approval_key is distinct from old.approval_key then new.next_check_at = now(); end if;
  return new;
end;
$$;
create trigger daily_trainer_kit_approval_recheck before update of approval_key
  on public.daily_trainer_kit_approvals for each row
  execute function public.reset_daily_trainer_kit_delivery_check();
create index daily_trainer_kit_approval_due_idx
  on public.daily_trainer_kit_approvals(next_check_at,earliest_at,session_id);

create function public.list_due_daily_trainer_kit_deliveries(p_organisation_ids uuid[])
returns table(session_id uuid, organisation_id uuid)
language sql security definer set search_path = '' as $$
  with due as (
    select a.session_id, d.organisation_id
    from public.daily_trainer_kit_approvals a
    join public.daily_trainer_kit_drafts q on q.session_id=a.session_id and q.revision=a.revision and q.fingerprint=a.archive_sha256
    join public.daily_session_dossiers d on d.session_id=a.session_id
    join public.daily_sessions s on s.id=d.session_id and s.organisation_id=d.organisation_id
    join public.organisations o on o.id=d.organisation_id
    left join public.daily_trainer_kit_send_attempts t on t.session_id=a.session_id
    where a.next_check_at <= now() and a.earliest_at <= now() and now() < a.cutoff_at
      and d.organisation_id = any(p_organisation_ids)
      and s.status in ('draft','ready') and o.status <> 'archived' and not coalesce(o.client_notifications_paused,false)
      and (t.session_id is null or t.state='skipped')
    order by a.next_check_at,a.cutoff_at,a.session_id limit 3
    for update of a skip locked
  )
  update public.daily_trainer_kit_approvals a
  set next_check_at=now()+ interval '30 minutes'
  from due where a.session_id=due.session_id
  returning a.session_id,due.organisation_id;
$$;
revoke all on function public.list_due_daily_trainer_kit_deliveries(uuid[]) from public,anon,authenticated;
grant execute on function public.list_due_daily_trainer_kit_deliveries(uuid[]) to service_role;

-- Opaque acknowledgement only. "Accepted" is not proof of inbox delivery.
alter table public.daily_trainer_kit_send_attempts
  add column provider_id text check(provider_id ~ '^[A-Za-z0-9_-]{1,128}$');
drop function public.finish_daily_trainer_kit(uuid,uuid,text);
create function public.finish_daily_trainer_kit(p_session_id uuid, p_token uuid, p_state text, p_provider_id text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_state not in ('accepted','uncertain','skipped') or
    (p_provider_id is not null and (p_state <> 'accepted' or p_provider_id !~ '^[A-Za-z0-9_-]{1,128}$'))
    then return false; end if;
  update public.daily_trainer_kit_send_attempts set state = p_state, provider_id = p_provider_id, updated_at = now()
    where session_id = p_session_id and token = p_token and state = 'reserved';
  return found;
end;
$$;
revoke all on function public.finish_daily_trainer_kit(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.finish_daily_trainer_kit(uuid,uuid,text,text) to service_role;

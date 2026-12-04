-- No outbound work. The queue contains only private preparation jobs.
alter table public.daily_trainer_kit_drafts
  add column next_attempt_at timestamptz not null default now(),
  add column attempts integer not null default 0 check (attempts >= 0);
create index daily_trainer_kit_due_idx on public.daily_trainer_kit_drafts (next_attempt_at, queued_at, session_id)
  where fingerprint is null;

create function public.claim_daily_trainer_kit_jobs(p_organisation_ids uuid[])
returns table(session_id uuid, organisation_id uuid)
language sql security definer set search_path = '' as $$
  with due as (
    select q.session_id, d.organisation_id
    from public.daily_trainer_kit_drafts q
    join public.daily_session_dossiers d on d.session_id = q.session_id
    join public.daily_sessions s on s.id = d.session_id and s.organisation_id = d.organisation_id
    where q.fingerprint is null and q.next_attempt_at <= now()
      and d.organisation_id = any(p_organisation_ids)
      and s.status in ('draft', 'ready')
      and (s.end_date is null or s.end_date >= (now() at time zone 'Europe/Paris')::date)
    order by q.next_attempt_at, q.queued_at, q.session_id
    limit 3
    for update of q skip locked
  )
  update public.daily_trainer_kit_drafts q
     set attempts = q.attempts + 1,
         next_attempt_at = now() + case when q.attempts < 3 then interval '1 hour' else interval '1 day' end
  from due where q.session_id = due.session_id
  returning q.session_id, due.organisation_id;
$$;
revoke all on function public.claim_daily_trainer_kit_jobs(uuid[]) from public, anon, authenticated;
grant execute on function public.claim_daily_trainer_kit_jobs(uuid[]) to service_role;

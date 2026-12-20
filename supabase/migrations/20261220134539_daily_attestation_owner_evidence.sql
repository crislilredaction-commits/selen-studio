-- Owner-verified alternative attendance evidence for one exact staged PDF.
-- The ledger survives replacement of an unsigned draft, has no public grants,
-- and does not create or alter any Daily attendance record.
create table public.daily_attestation_owner_evidence (
 id uuid primary key default gen_random_uuid(),
 batch_id uuid not null,
 item_id uuid not null,
 organisation_id uuid not null,
 session_id uuid not null,
 enrolment_id uuid not null,
 owner_user_id uuid not null references auth.users(id),
 recorded_at timestamptz not null default clock_timestamp(),
 actual_minutes integer not null check(actual_minutes between 1 and 6000),
 source_kind text not null check(source_kind in ('external_record','provider_confirmation','owner_confirmation')),
 source_reference text not null check(length(trim(source_reference)) between 4 and 240),
 draft_sha text not null check(draft_sha ~ '^[0-9a-f]{64}$'),
 source_version text not null check(source_version ~ '^[0-9a-f]{64}$'),
 foreign key(batch_id,organisation_id) references public.daily_attestation_signing_batches(id,organisation_id),
 unique(batch_id,enrolment_id)
);
alter table public.daily_attestation_owner_evidence enable row level security;
revoke all on public.daily_attestation_owner_evidence from public,anon,authenticated,service_role;

-- Sole write entry point: only the service server, acting for the verified
-- Studio owner, may insert evidence, and only as part of staging the exact PDF.
create function public.stage_daily_attestation_batch_with_owner_evidence(
 p_org uuid,p_signer uuid,p_email text,p_items jsonb,p_owner uuid,p_old uuid default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare b uuid; x record; item uuid;
begin
 perform 1 from auth.users u where u.id=p_owner and u.email_confirmed_at is not null
   and lower(trim(u.email))='hello@selen-editions.fr' for share of u;
 if not found then raise exception using errcode='22023',message='Compte propriétaire non confirmé'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' or octet_length(p_items::text)>4000000 then
   raise exception using errcode='22023',message='Lot invalide';
 end if;
 if jsonb_array_length(p_items) not between 1 and 20 or not exists(
   select from jsonb_array_elements(p_items) v where jsonb_typeof(v->'owner_evidence')='object'
 ) then raise exception using errcode='22023',message='Preuve explicite absente'; end if;

 for x in select * from jsonb_to_recordset(p_items)
   as i(enrolment_id uuid,session_id uuid,draft jsonb,draft_sha text,owner_evidence jsonb)
   where i.owner_evidence is not null
 loop
   if x.owner_evidence->'confirmed' is distinct from 'true'::jsonb
     or x.owner_evidence->>'kind' is null or x.owner_evidence->>'kind' not in ('external_record','provider_confirmation','owner_confirmation')
     or length(trim(coalesce(x.owner_evidence->>'reference',''))) not between 4 and 240
     or x.owner_evidence->>'reference' ~ '[[:cntrl:]]'
     or (x.draft->>'minutes') is null or (x.draft->>'minutes') !~ '^[0-9]{1,4}$'
     or (x.draft->>'minutes')::int not between 1 and 6000
     or x.owner_evidence->>'minutes' is distinct from x.draft->>'minutes'
     or x.draft->>'source_version' is null
     or x.draft->>'source_version' is distinct from public.daily_attestation_source_version(p_org,x.session_id,x.enrolment_id)
   then raise exception using errcode='22023',message='Preuve incohérente'; end if;
   perform 1 from public.daily_session_enrolments e join public.daily_sessions s
     on s.id=e.session_id and s.organisation_id=e.organisation_id join public.daily_formations f
     on f.id=s.formation_id and f.organisation_id=s.organisation_id
    where e.id=x.enrolment_id and s.id=x.session_id and e.organisation_id=p_org
      and e.status::text not in ('declined','abandoned','cancelled','canceled')
      and s.status::text not in ('cancelled','canceled','archived') and s.modality::text='presentiel'
      and s.start_date is not null and s.end_date<(clock_timestamp() at time zone 'Europe/Paris')::date
      and f.duration_hours>0 and (x.draft->>'minutes')::int<=f.duration_hours*60
    for share of e,s,f;
   if not found then raise exception using errcode='22023',message='Présence ou durée hors périmètre'; end if;
 end loop;
 if p_old is null then
   b:=public.stage_daily_attestation_batch(p_org,p_signer,p_email,p_items);
 else
   b:=public.replace_unsigned_daily_attestation_batch(p_old,p_org,p_signer,p_email,p_items);
 end if;
 for x in select * from jsonb_to_recordset(p_items)
   as i(enrolment_id uuid,session_id uuid,draft jsonb,draft_sha text,owner_evidence jsonb)
   where i.owner_evidence is not null
 loop
   select d.id into strict item from public.daily_attestation_signing_items d
    where d.batch_id=b and d.organisation_id=p_org and d.session_id=x.session_id and d.enrolment_id=x.enrolment_id and d.draft_sha=x.draft_sha;
   insert into public.daily_attestation_owner_evidence(batch_id,item_id,organisation_id,session_id,enrolment_id,owner_user_id,actual_minutes,
      source_kind,source_reference,draft_sha,source_version)
   values(b,item,p_org,x.session_id,x.enrolment_id,p_owner,(x.draft->>'minutes')::int,
      x.owner_evidence->>'kind',trim(x.owner_evidence->>'reference'),x.draft_sha,x.draft->>'source_version');
 end loop;
 return b;
end $$;
revoke all on function public.stage_daily_attestation_batch_with_owner_evidence(uuid,uuid,text,jsonb,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.stage_daily_attestation_batch_with_owner_evidence(uuid,uuid,text,jsonb,uuid,uuid) to service_role;

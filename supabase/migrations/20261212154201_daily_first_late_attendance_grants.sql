-- Candidate only. This table is separate from ordinary portal and signature
-- links, so a first regularization grant is never a general portal credential.
create table public.daily_first_late_attendance_grants (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  session_id uuid not null,
  slot_id uuid not null,
  enrolment_id uuid not null,
  learner_id uuid not null,
  learner_email_hash text not null check (learner_email_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  used_at timestamptz,
  used_by uuid,
  check (expires_at > created_at and expires_at <= created_at + interval '72 hours'),
  check (revoked_at is null or revoked_at >= created_at),
  check (used_at is null or (used_at >= created_at and used_at < expires_at)),
  check ((used_at is null) = (used_by is null)),
  check (used_at is null or revoked_at is null)
);

alter table public.daily_first_late_attendance_grants enable row level security;
revoke all on table public.daily_first_late_attendance_grants from public, anon, authenticated, service_role;
grant select, insert, update on table public.daily_first_late_attendance_grants to service_role;
-- Candidate index rule: serialize issue/reissue by locking the attendance row
-- and revoking the previous unused grant in the same transaction. Expired
-- rows are revoked on reissue, not deleted.
create unique index daily_first_late_one_open_idx
on public.daily_first_late_attendance_grants (organisation_id, session_id, slot_id, enrolment_id)
where revoked_at is null and used_at is null;

-- Invoked only by the Studio server AFTER its authenticated agent and
-- organisation checks and a canonical enrolment lookup. The recently
-- confirmed mailbox is checked again by the learner application when used.
create function public.issue_first_late_attendance_grant(
  p_organisation uuid, p_session uuid, p_slot uuid, p_enrolment uuid,
  p_learner uuid, p_contact_email text, p_agent uuid, p_token_hash text
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $issue$
declare
  v_now timestamptz;
  v_grant uuid;
begin
  perform r.id
    from public.daily_attendance_records r
    join public.daily_sessions s
      on s.id = r.session_id and s.organisation_id = r.organisation_id
    join public.daily_attendance_slots sl
      on sl.id = r.slot_id and sl.session_id = s.id and sl.organisation_id = s.organisation_id
    join public.daily_session_enrolments e
      on e.id = r.enrolment_id and e.session_id = s.id and e.organisation_id = s.organisation_id
    join public.daily_learners l on l.id = e.learner_id and l.organisation_id = s.organisation_id
   where r.organisation_id=p_organisation and s.id=p_session and sl.id=p_slot
     and e.id=p_enrolment and l.id=p_learner
     and nullif(lower(btrim(l.email)),'') = nullif(lower(btrim(p_contact_email)),'')
     and not exists (
       select 1 from public.daily_session_enrolments e_other
       join public.daily_learners l_other
         on l_other.id=e_other.learner_id and l_other.organisation_id=e_other.organisation_id
       where e_other.id<>e.id and e_other.session_id=e.session_id and e_other.organisation_id=e.organisation_id
         and lower(btrim(l_other.email))=lower(btrim(l.email))
     )
     and s.status in ('ready','in_progress','completed','closed')
     and e.status in ('pending','accepted','confirmed','registered','enrolled','completed','active')
     and sl.status='closed'
     and (sl.slot_date + sl.ends_at) at time zone 'Europe/Paris' < clock_timestamp()
     and r.status='pending' and r.signed_at is null and r.signature_storage_path is null
     and r.signature_sha256 is null and r.proof_sha256 is null
     and coalesce(r.evidence_metadata -> 'late_review', 'null'::jsonb)='null'::jsonb
   for update of r;
  if not found then return null; end if;
  v_now := clock_timestamp();
  update public.daily_first_late_attendance_grants
     set revoked_at=v_now
   where organisation_id=p_organisation and session_id=p_session and slot_id=p_slot
     and enrolment_id=p_enrolment and revoked_at is null and used_at is null;
  insert into public.daily_first_late_attendance_grants
    (organisation_id,session_id,slot_id,enrolment_id,learner_id,learner_email_hash,
     created_by,token_hash,created_at,expires_at)
  values (p_organisation,p_session,p_slot,p_enrolment,p_learner,
     encode(sha256(convert_to(lower(btrim(p_contact_email)),'UTF8')),'hex'),p_agent,p_token_hash,v_now,v_now+interval '48 hours')
  returning id into v_grant;
  return v_grant;
end
$issue$;
revoke all on function public.issue_first_late_attendance_grant(uuid,uuid,uuid,uuid,uuid,text,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.issue_first_late_attendance_grant(uuid,uuid,uuid,uuid,uuid,text,uuid,text) to service_role;

-- Auth API GET/POST validates confirmed identity; POST uploads a private proof
-- then calls this service-only function. If it returns null, remove that staged
-- object. An uncertain RPC result must be reconciled, not retried or erased.
create function public.submit_first_late_attendance_grant(
  p_token_hash text, p_actor uuid, p_confirmed_email text,
  p_signed_at timestamptz, p_storage_path text, p_signature_hash text, p_proof_hash text,
  p_consent_text text, p_ip inet, p_user_agent text
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $proof$
declare
  g public.daily_first_late_attendance_grants%rowtype;
  v_record uuid;
  v_date date;
  v_start time;
  v_end time;
  v_now timestamptz;
  v_email_hash text;
begin
  if p_actor is null or nullif(btrim(p_confirmed_email),'') is null then return null; end if;
  v_email_hash := encode(sha256(convert_to(lower(btrim(p_confirmed_email)),'UTF8')),'hex');
  select * into g from public.daily_first_late_attendance_grants
   where token_hash=p_token_hash and learner_email_hash=v_email_hash and revoked_at is null
     and used_at is null and expires_at>clock_timestamp();
  if not found then return null; end if;

  select r.id, sl.slot_date, sl.starts_at, sl.ends_at into v_record, v_date, v_start, v_end
    from public.daily_attendance_records r
    join public.daily_sessions s
      on s.id=r.session_id and s.organisation_id=r.organisation_id
    join public.daily_attendance_slots sl
      on sl.id=r.slot_id and sl.session_id=s.id and sl.organisation_id=s.organisation_id
    join public.daily_session_enrolments e
      on e.id=r.enrolment_id and e.session_id=s.id and e.organisation_id=s.organisation_id
    join public.daily_learners l on l.id=e.learner_id and l.organisation_id=s.organisation_id
   where r.organisation_id=g.organisation_id and s.id=g.session_id and sl.id=g.slot_id
     and e.id=g.enrolment_id and l.id=g.learner_id
     and lower(btrim(l.email))=lower(btrim(p_confirmed_email))
     and not exists (
       select 1 from public.daily_session_enrolments eo
       join public.daily_learners lo on lo.id=eo.learner_id and lo.organisation_id=eo.organisation_id
       where eo.id<>e.id and eo.session_id=e.session_id and eo.organisation_id=e.organisation_id
         and lower(btrim(lo.email))=lower(btrim(l.email))
     )
     and s.status in ('ready','in_progress','completed','closed')
     and e.status in ('pending','accepted','confirmed','registered','enrolled','completed','active')
     and sl.status='closed'
     and (sl.slot_date + sl.ends_at) at time zone 'Europe/Paris' < clock_timestamp()
     and r.status='pending' and r.signed_at is null and r.signature_storage_path is null
     and r.signature_sha256 is null and r.proof_sha256 is null
     and coalesce(r.evidence_metadata -> 'late_review', 'null'::jsonb)='null'::jsonb
   for update of r;
  if not found then return null; end if;

  -- Same lock order as issue/reissue: record first, then grant.
  v_now := clock_timestamp();
  update public.daily_first_late_attendance_grants set used_at=v_now, used_by=p_actor
   where id=g.id and revoked_at is null and used_at is null and expires_at>v_now
     and p_signed_at between greatest(created_at,v_now-interval '2 minutes') and v_now+interval '5 seconds';
  if not found then return null; end if;

  -- Path and hashes are server-derived. Keep historic metadata and use the
  -- same review structure as the registered learner-portal workflow.
  if p_storage_path is null or p_storage_path not like
      ('daily-attendance/'||g.organisation_id||'/'||g.session_id||'/'||g.slot_id||'/'||g.enrolment_id||'/%')
     or p_storage_path like '%..%' or p_signature_hash is null or p_signature_hash !~ '^[0-9a-f]{64}$'
     or p_proof_hash is null or p_proof_hash !~ '^[0-9a-f]{64}$'
     or nullif(btrim(p_consent_text),'') is null then
    raise exception 'Invalid proof metadata' using errcode='22023';
  end if;
  update public.daily_attendance_records set
    status='pending', signed_at=p_signed_at, consent_text=p_consent_text,
    signature_storage_path=p_storage_path, signature_sha256=p_signature_hash,
    proof_sha256=p_proof_hash, ip_address=p_ip, user_agent=nullif(p_user_agent,''), updated_at=v_now,
    evidence_metadata=coalesce(evidence_metadata,'{}'::jsonb)||jsonb_build_object(
      'channel','authenticated_portal',
      'access_type','first_late_attendance',
      'late_attendance',true,'slot_date',v_date,'slot_starts_at',v_start,'slot_ends_at',v_end,
      'recorded_at',p_signed_at,
      'late_review',jsonb_build_object('state','awaiting_validation','version',1,
        'submitted_at',p_signed_at,'submitted_by',p_actor,'rejection_reason',null,
        'versions',jsonb_build_array(jsonb_build_object(
          'version',1,'signed_at',p_signed_at,'signature_storage_path',p_storage_path,
          'signature_sha256',p_signature_hash,'proof_sha256',p_proof_hash,
          'submitted_by',p_actor,'submitted_at',p_signed_at,'decision','awaiting_validation'
        ))
      )
    )
  where id=v_record;
  return v_record;
end
$proof$;
revoke all on function public.submit_first_late_attendance_grant(text,uuid,text,timestamptz,text,text,text,text,inet,text) from public, anon, authenticated, service_role;
grant execute on function public.submit_first_late_attendance_grant(text,uuid,text,timestamptz,text,text,text,text,inet,text) to service_role;

-- Returns just one slot to the Vitrine server after Auth verifies the user.
create function public.inspect_first_late_attendance_grant(p_token_hash text, p_confirmed_email text)
returns table (organisation_id uuid,session_id uuid,slot_id uuid,enrolment_id uuid,slot_date date,starts_at time,ends_at time)
language sql stable security invoker
set search_path = ''
as $inspect$
  select g.organisation_id,g.session_id,g.slot_id,g.enrolment_id,sl.slot_date,sl.starts_at,sl.ends_at
  from public.daily_first_late_attendance_grants g
  join public.daily_sessions s on s.id=g.session_id and s.organisation_id=g.organisation_id
  join public.daily_attendance_slots sl on sl.id=g.slot_id and sl.session_id=s.id and sl.organisation_id=s.organisation_id
  join public.daily_session_enrolments e on e.id=g.enrolment_id and e.session_id=s.id and e.organisation_id=s.organisation_id
  join public.daily_learners l on l.id=g.learner_id and l.id=e.learner_id and l.organisation_id=s.organisation_id
  join public.daily_attendance_records r on r.enrolment_id=e.id and r.slot_id=sl.id
    and r.session_id=s.id and r.organisation_id=s.organisation_id
  where g.token_hash=p_token_hash and g.learner_email_hash=encode(sha256(convert_to(lower(btrim(p_confirmed_email)),'UTF8')),'hex')
    and lower(btrim(l.email))=lower(btrim(p_confirmed_email))
    and g.revoked_at is null and g.used_at is null and g.expires_at>statement_timestamp()
    and s.status in ('ready','in_progress','completed','closed')
    and e.status in ('pending','accepted','confirmed','registered','enrolled','completed','active')
    and sl.status='closed' and (sl.slot_date+sl.ends_at) at time zone 'Europe/Paris' < statement_timestamp()
    and r.status='pending' and r.signed_at is null and r.signature_storage_path is null
    and r.signature_sha256 is null and r.proof_sha256 is null
    and coalesce(r.evidence_metadata -> 'late_review','null'::jsonb)='null'::jsonb
    and not exists (
      select 1 from public.daily_session_enrolments eo
      join public.daily_learners lo on lo.id=eo.learner_id and lo.organisation_id=eo.organisation_id
      where eo.id<>e.id and eo.session_id=e.session_id and eo.organisation_id=e.organisation_id
        and lower(btrim(lo.email))=lower(btrim(l.email))
    );
$inspect$;
revoke all on function public.inspect_first_late_attendance_grant(text,text) from public, anon, authenticated, service_role;
grant execute on function public.inspect_first_late_attendance_grant(text,text) to service_role;

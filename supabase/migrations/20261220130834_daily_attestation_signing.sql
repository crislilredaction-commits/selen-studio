-- Candidate only. Staging is by a separately authorised server operation; clients cannot stage or replace a draft. Reserve migration name/version through the repository deployment workflow.
create table public.daily_attestation_signing_batches (
 id uuid primary key default gen_random_uuid(),
 organisation_id uuid not null references public.organisations(id),
 signer_user_id uuid not null references auth.users(id),
 signer_email text not null check (length(signer_email) between 3 and 320),
 expires_at timestamptz not null check (expires_at > created_at),
 created_at timestamptz not null default now(),
 revoked_at timestamptz,
 unique (id, organisation_id)
);
create table public.daily_attestation_signing_items (
 id uuid primary key default gen_random_uuid(),
 batch_id uuid not null,
 organisation_id uuid not null,
 session_id uuid not null,
 enrolment_id uuid not null,
 draft jsonb not null check (jsonb_typeof(draft)='object' and octet_length(draft::text) < 8000),
 unsigned_pdf_b64 text not null check (length(unsigned_pdf_b64) between 110 and 1000000),
 draft_sha text not null check (draft_sha ~ '^[0-9a-f]{64}$'),
 signed_at timestamptz,
 signed_city text,
 signed_pdf_b64 text,
 signed_pdf_sha text,
 proof jsonb,
 foreign key (batch_id, organisation_id) references public.daily_attestation_signing_batches(id, organisation_id),
 unique (batch_id, enrolment_id),
 unique (organisation_id, enrolment_id, draft_sha),
 check ((signed_at is null and signed_city is null and signed_pdf_b64 is null and signed_pdf_sha is null and proof is null)
 or (signed_at is not null and length(signed_city) between 1 and 81
     and length(signed_pdf_b64) between 110 and 1000000
     and signed_pdf_sha ~ '^[0-9a-f]{64}$' and jsonb_typeof(proof)='object'))
);
alter table public.daily_attestation_signing_batches enable row level security;
alter table public.daily_attestation_signing_items enable row level security;
revoke all on public.daily_attestation_signing_batches, public.daily_attestation_signing_items from public, anon, authenticated, service_role;
grant select,insert on public.daily_attestation_signing_batches, public.daily_attestation_signing_items to service_role;
grant update (revoked_at) on public.daily_attestation_signing_batches to service_role;
grant update (signed_at,signed_city,signed_pdf_b64,signed_pdf_sha,proof) on public.daily_attestation_signing_items to service_role;

-- A private read-only fingerprint invalidates a preview when its underlying
-- attendance evidence or session changes. It exposes no identifiers or proof bytes.
create function public.daily_attestation_source_version(p_org uuid, p_session uuid, p_enrolment uuid)
returns text language sql stable security invoker set search_path = '' as $$
 select encode(sha256(convert_to(jsonb_build_array(
  to_jsonb(s),to_jsonb(e),
  (select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]'::jsonb)
     from public.daily_attendance_slots a where a.session_id=s.id and a.organisation_id=s.organisation_id),
  (select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb)
     from public.daily_attendance_records r where r.session_id=s.id and r.enrolment_id=e.id and r.organisation_id=s.organisation_id)
 )::text,'UTF8')),'hex')
 from public.daily_sessions s join public.daily_session_enrolments e on e.session_id=s.id and e.organisation_id=s.organisation_id
 where s.organisation_id=p_org and s.id=p_session and e.id=p_enrolment
$$;
revoke all on function public.daily_attestation_source_version(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.daily_attestation_source_version(uuid,uuid,uuid) to service_role;

create function public.finalize_daily_attestation_signature(
 p_batch uuid, p_item uuid, p_actor uuid, p_email text, p_draft_sha text,
 p_city text, p_signed_at timestamptz, p_pdf text, p_pdf_sha text, p_proof jsonb
) returns text language plpgsql security invoker set search_path = '' as $$
declare b public.daily_attestation_signing_batches%rowtype;
        d public.daily_attestation_signing_items%rowtype;
begin
 -- Serialize with revocation and concurrent signing within the same batch.
 select * into b from public.daily_attestation_signing_batches where id=p_batch for update;
 if not found or p_actor is distinct from b.signer_user_id or p_email is null
    or lower(trim(p_email))<>lower(trim(b.signer_email)) then return 'not_found'; end if;
 if b.revoked_at is not null or clock_timestamp()>=b.expires_at then return 'not_found'; end if;
 perform 1 from public.organisations o join public.organisation_memberships m on m.organisation_id=o.id
  where o.id=b.organisation_id and o.archived_at is null and m.user_id=p_actor and m.status='active'
    and m.disabled_at is null and lower(trim(o.legal_representative_email))=lower(trim(p_email))
    for share of o,m;
 if not found then return 'not_found'; end if;
 select * into d from public.daily_attestation_signing_items where id=p_item and batch_id=b.id
     and organisation_id=b.organisation_id for update;
 if not found then return 'not_found'; end if;
 if d.draft_sha is distinct from p_draft_sha then return 'stale'; end if;
 if d.signed_at is not null then return 'signed'; end if;
 if d.draft->>'source_version' is null or d.draft->>'source_version' is distinct from
   public.daily_attestation_source_version(d.organisation_id,d.session_id,d.enrolment_id) then return 'stale'; end if;
 if not exists (
  select 1 from public.daily_session_enrolments e join public.daily_sessions s
    on s.id=e.session_id and s.organisation_id=e.organisation_id
  where e.id=d.enrolment_id and s.id=d.session_id and e.organisation_id=b.organisation_id
    and e.status::text not in ('abandoned','cancelled','canceled')
    and s.status::text not in ('cancelled','canceled','archived')
    and s.end_date <= (clock_timestamp() at time zone 'Europe/Paris')::date
 ) then return 'not_found'; end if;
 if p_signed_at is null or p_signed_at not between clock_timestamp()-interval '2 minutes' and clock_timestamp() then
    return 'stale'; end if;
 if (p_signed_at at time zone 'Europe/Paris')::date is distinct from
    (clock_timestamp() at time zone 'Europe/Paris')::date then return 'stale'; end if;
 if p_pdf is null or length(p_pdf)>1000000 or p_pdf !~ '^[A-Za-z0-9+/]+={0,2}$' then return 'stale'; end if;
 update public.daily_attestation_signing_items
    set signed_at=p_signed_at, signed_city=p_city, signed_pdf_b64=p_pdf, signed_pdf_sha=p_pdf_sha, proof=p_proof
  where id=d.id and signed_at is null;
 return 'signed';
end $$;
revoke all on function public.finalize_daily_attestation_signature(uuid,uuid,uuid,text,text,text,timestamptz,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.finalize_daily_attestation_signature(uuid,uuid,uuid,text,text,text,timestamptz,text,text,jsonb) to service_role;

-- Private staging only; server caller must authenticate the operator, verify the
-- representative's confirmed address, and preview the exact PDFs before staging.
create function public.stage_daily_attestation_batch(
 p_org uuid, p_signer uuid, p_email text, p_items jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare b uuid; rec record; locked_organisation uuid;
begin
 if p_org is null or p_signer is null or p_email is null or length(trim(p_email)) not between 3 and 320
    or p_items is null or jsonb_typeof(p_items) is distinct from 'array' then
   raise exception 'Lot invalide' using errcode='22023';
 end if;
 if jsonb_array_length(p_items) not between 1 and 20 or octet_length(p_items::text)>4000000 then
   raise exception 'Lot invalide' using errcode='22023';
 end if;
 select o.id into locked_organisation from public.organisations o
 join public.organisation_memberships m on m.organisation_id=o.id
 where o.id=p_org and o.archived_at is null and lower(trim(o.legal_representative_email))=lower(trim(p_email))
   and m.user_id=p_signer and m.status='active' and m.disabled_at is null
 for share of o,m;
 if not found then raise exception 'Signataire non admissible' using errcode='22023'; end if;
 insert into public.daily_attestation_signing_batches (organisation_id,signer_user_id,signer_email,expires_at)
 values(p_org,p_signer,lower(trim(p_email)),clock_timestamp()+interval '7 days') returning id into b;
 for rec in select * from jsonb_to_recordset(p_items)
   as x(session_id uuid,enrolment_id uuid,draft jsonb,unsigned_pdf_b64 text,draft_sha text)
 loop
   if rec.draft_sha is null or rec.unsigned_pdf_b64 is null
      or rec.unsigned_pdf_b64 !~ '^[A-Za-z0-9+/]+={0,2}$'
      or rec.draft_sha is distinct from encode(sha256(decode(rec.unsigned_pdf_b64,'base64')),'hex') then
     raise exception 'Version PDF invalide' using errcode='22023';
   end if;
   if not exists (
    select 1 from public.daily_session_enrolments e join public.daily_sessions s
      on s.id=e.session_id and s.organisation_id=e.organisation_id
    where e.id=rec.enrolment_id and e.organisation_id=p_org and s.id=rec.session_id
      and e.status::text not in ('abandoned','cancelled','canceled')
      and s.status::text not in ('cancelled','canceled','archived')
      and s.end_date <= (clock_timestamp() at time zone 'Europe/Paris')::date
   ) then raise exception 'Inscription hors périmètre' using errcode='22023'; end if;
   if rec.draft->>'source_version' is null or rec.draft->>'source_version' is distinct from
     public.daily_attestation_source_version(p_org,rec.session_id,rec.enrolment_id) then
      raise exception 'Les émargements ont changé' using errcode='22023';
   end if;
   insert into public.daily_attestation_signing_items
     (batch_id,organisation_id,session_id,enrolment_id,draft,unsigned_pdf_b64,draft_sha)
     values(b,p_org,rec.session_id,rec.enrolment_id,rec.draft,rec.unsigned_pdf_b64,rec.draft_sha);
 end loop;
 return b;
end $$;
revoke all on function public.stage_daily_attestation_batch(uuid,uuid,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.stage_daily_attestation_batch(uuid,uuid,text,jsonb) to service_role;

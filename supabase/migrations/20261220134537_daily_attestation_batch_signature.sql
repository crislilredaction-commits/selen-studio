-- Batch-wide certificate signing, with the same per-document rules and one transaction.
create function public.finalize_daily_attestation_batch_signature(
 p_batch uuid,p_actor uuid,p_email text,p_city text,p_signed_at timestamptz,p_manifest text,p_items jsonb
) returns text language plpgsql security invoker set search_path='' as $$
declare b public.daily_attestation_signing_batches%rowtype;
        x record; n int; n_signed int; n_same_manifest int; outcome text;
begin
 select * into b from public.daily_attestation_signing_batches where id=p_batch for update;
 if not found or p_actor is distinct from b.signer_user_id or p_email is null
  or lower(trim(p_email))<>lower(trim(b.signer_email)) or b.revoked_at is not null
  or clock_timestamp()>=b.expires_at then return 'not_found'; end if;
 perform 1 from public.organisations o join public.organisation_memberships m on m.organisation_id=o.id
 where o.id=b.organisation_id and o.archived_at is null and m.user_id=p_actor and m.status='active'
   and m.disabled_at is null and lower(trim(o.legal_representative_email))=lower(trim(p_email))
 for share of o,m;
 if not found then return 'not_found'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' or p_manifest is null or p_manifest !~ '^[0-9a-f]{64}$'
    or octet_length(p_items::text)>4200000 then return 'stale'; end if;
 select count(*),count(signed_at),count(*) filter(where signed_at is not null and proof->>'batchManifest'=p_manifest)
 into n,n_signed,n_same_manifest
 from public.daily_attestation_signing_items where batch_id=b.id and organisation_id=b.organisation_id;
 if n not between 2 and 20 or jsonb_array_length(p_items)<>n then return 'stale'; end if;
 if (select count(distinct value->>'id') from jsonb_array_elements(p_items))<>n then return 'stale'; end if;
 if exists (
   select 1 from jsonb_to_recordset(p_items) as i(id uuid,draft_sha text,pdf text,pdf_sha text,proof jsonb)
   left join public.daily_attestation_signing_items d on d.id=i.id and d.batch_id=b.id
     and d.organisation_id=b.organisation_id and d.draft_sha=i.draft_sha
   where d.id is null or i.proof->>'batchManifest' is distinct from p_manifest
     or i.proof->>'batch' is distinct from b.id::text or i.proof->>'actorId' is distinct from p_actor::text
     or i.proof->>'item' is distinct from i.id::text or i.proof->>'org' is distinct from b.organisation_id::text
     or i.proof->>'certificateCount' is distinct from n::text or i.proof->>'schema' is distinct from '2'
     or i.proof->>'draftSha' is distinct from i.draft_sha or i.proof->>'outputSha' is distinct from i.pdf_sha
     or i.proof->>'city' is distinct from p_city
 ) then return 'stale'; end if;
 if n_signed=n and n_same_manifest=n then return 'signed'; end if;
 if n_signed<>0 then return 'stale'; end if;
 -- Subtransaction rolls back every document upon any stale draft, lost eligibility,
 -- or invalid proof; the batch row lock remains until the outer transaction ends.
 begin
   for x in select * from jsonb_to_recordset(p_items) as i(id uuid,draft_sha text,pdf text,pdf_sha text,proof jsonb) order by i.id loop
     if x.pdf is null or length(x.pdf)>1000000 or x.pdf !~ '^[A-Za-z0-9+/]+={0,2}$' then
       raise exception using errcode='P0B01',message='stale';
     end if;
     if x.pdf_sha is distinct from encode(sha256(decode(x.pdf,'base64')),'hex') then
       raise exception using errcode='P0B01',message='stale';
     end if;
     outcome := public.finalize_daily_attestation_signature(b.id,x.id,p_actor,p_email,x.draft_sha,p_city,p_signed_at,x.pdf,x.pdf_sha,x.proof);
     if outcome is distinct from 'signed' then raise exception using errcode='P0B01',message='stale'; end if;
   end loop;
 exception when sqlstate 'P0B01' then return 'stale';
 end;
 return 'signed';
end $$;
revoke all on function public.finalize_daily_attestation_batch_signature(uuid,uuid,text,text,timestamptz,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.finalize_daily_attestation_batch_signature(uuid,uuid,text,text,timestamptz,text,jsonb) to service_role;

-- Explicit replacement limited to a wholly unsigned batch, keeping its revoked
-- header for audit. Old drafts are not removed unless the new batch succeeds.
-- Definer avoids granting general DELETE to the service role/PostgREST.
create function public.replace_unsigned_daily_attestation_batch(
 p_old uuid,p_org uuid,p_signer uuid,p_email text,p_items jsonb
) returns uuid language plpgsql security definer set search_path='' as $$
declare b public.daily_attestation_signing_batches%rowtype; replacement uuid;
begin
 select * into b from public.daily_attestation_signing_batches where id=p_old for update;
 if not found or b.organisation_id is distinct from p_org or b.signer_user_id is distinct from p_signer
   or p_email is null or lower(trim(b.signer_email))<>lower(trim(p_email)) or b.revoked_at is not null then
   raise exception using errcode='22023',message='Ancien lot indisponible';
 end if;
 if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 20 then
   raise exception using errcode='22023',message='Nouveau lot invalide';
 end if;
 if exists(select from public.daily_attestation_signing_items d where d.batch_id=b.id and d.signed_at is not null) then
   raise exception using errcode='22023',message='Le lot contient un PDF déjà signé';
 end if;
 if exists(
   select from public.daily_attestation_signing_items d where d.batch_id=b.id and not exists(
     select from jsonb_array_elements(p_items) i where i->>'enrolment_id'=d.enrolment_id::text
   )
 ) then raise exception using errcode='22023',message='Le nouveau lot ne reprend pas toutes les attestations'; end if;
 -- The stage operation revalidates the signer, source versions, eligible
 -- enrolments and PDF fingerprints. Failure rolls back both operations.
 delete from public.daily_attestation_signing_items where batch_id=b.id and organisation_id=p_org and signed_at is null;
 replacement := public.stage_daily_attestation_batch(p_org,p_signer,p_email,p_items);
 update public.daily_attestation_signing_batches set revoked_at=clock_timestamp() where id=b.id;
 return replacement;
end $$;
revoke all on function public.replace_unsigned_daily_attestation_batch(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.replace_unsigned_daily_attestation_batch(uuid,uuid,uuid,text,jsonb) to service_role;

-- Read model for Studio. Only the trusted draft producer may publish a snapshot.
-- Never persist the personal portal URL, HTML, token, or raw review body here.
create table public.daily_attendance_reminder_review_previews (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  session_id uuid not null,
  slot_id uuid not null,
  recipient_role text not null check (recipient_role in ('learner', 'trainer')),
  recipient_id uuid not null,
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  from_email text not null check (from_email in ('hello@selen-editions.fr','Selen Editions <hello@selen-editions.fr>')),
  to_email text not null check (length(to_email) between 3 and 254 and to_email !~ '[[:space:]<>,;]'),
  subject text not null check (length(subject) between 1 and 200 and subject !~ '[[:cntrl:]]'),
  display_text text not null check (length(display_text) between 1 and 2400 and display_text !~* 'https?:|/daily/portail/'),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp() + interval '30 minutes'),
  check (expires_at > created_at and expires_at <= created_at + interval '1 hour'),
  unique (organisation_id, session_id, slot_id, recipient_role, recipient_id, digest)
);
alter table public.daily_attendance_reminder_review_previews enable row level security;
revoke all on public.daily_attendance_reminder_review_previews from public, anon, authenticated, service_role;
grant select,insert on public.daily_attendance_reminder_review_previews to service_role;

create index daily_attendance_reminder_preview_expiry_idx
  on public.daily_attendance_reminder_review_previews(expires_at);

create function public.prune_expired_daily_attendance_reminder_previews()
returns integer language plpgsql security definer set search_path = '' as $$
declare hits integer;
begin
  delete from public.daily_attendance_reminder_review_previews p
  where p.id in (
    select q.id from public.daily_attendance_reminder_review_previews q
    where q.expires_at <= clock_timestamp()
    order by q.expires_at
    limit 500 for update skip locked
  );
  get diagnostics hits = row_count;
  return hits;
end;
$$;
revoke all on function public.prune_expired_daily_attendance_reminder_previews() from public, anon, authenticated, service_role;
grant execute on function public.prune_expired_daily_attendance_reminder_previews() to service_role;

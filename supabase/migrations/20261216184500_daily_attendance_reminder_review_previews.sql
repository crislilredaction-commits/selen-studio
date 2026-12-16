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
  check (expires_at > created_at and expires_at <= created_at + interval '1 hour')
);
alter table public.daily_attendance_reminder_review_previews enable row level security;
revoke all on public.daily_attendance_reminder_review_previews from public, anon, authenticated, service_role;
grant select,insert,delete on public.daily_attendance_reminder_review_previews to service_role;

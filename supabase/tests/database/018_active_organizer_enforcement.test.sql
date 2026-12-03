-- =============================================================================
-- pgTAP tests: Active Organizer Verification enforcement (#282)
-- Verifies that a pending organizer cannot access or mutate event resources
-- via public.is_event_organizer, public.events RLS, child tables, or Storage,
-- while preserving self-profile reads and unrelated Check-in Staff access,
-- and granting organizer access once status transitions to 'active'.
-- =============================================================================

BEGIN;
SELECT no_plan();

-- Seed an event owned by the seeded pending organizer (1111...1112) as superuser
INSERT INTO public.events (
  id, organizer_id, title, slug, starts_at, ends_at, rsvp_deadline,
  capacity, visibility_mode, status
) VALUES (
  '28200000-0000-0000-0000-000000000001',
  '11111111-1111-1111-1111-111111111112',
  'Pending Organizer Owned Event',
  'pending-organizer-owned-event',
  now() + interval '2 days',
  now() + interval '3 days',
  now() + interval '1 day',
  50,
  'invite_only',
  'draft'
);

-- Seed a storage object in invitation-designs under that event folder
INSERT INTO storage.objects (bucket_id, name, owner, metadata)
VALUES (
  'invitation-designs',
  '28200000-0000-0000-0000-000000000001/hero.png',
  NULL,
  '{"mimetype":"image/png"}'::jsonb
);

-- Grant the pending organizer an active Check-in Assignment on organizer1's seeded event
-- to verify dual-role Check-in Staff access remains unaffected.
INSERT INTO public.checkin_assignments (
  id, event_id, staff_email, auth_user_id, invited_by, status
) VALUES (
  '28200000-0000-0000-0000-000000000002',
  '55555555-5555-5555-5555-555555555555',
  'organizer2@example.com',
  '11111111-1111-1111-1111-111111111112',
  '11111111-1111-1111-1111-111111111111',
  'active'
);

-- 1. Pending organizer checks (1111...1112 has status = 'pending' in seed.sql)
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111112', true);

SELECT is(
  public.is_event_organizer('28200000-0000-0000-0000-000000000001'::uuid),
  false,
  'is_event_organizer returns false for pending organizer even on own event'
);

SELECT is(
  (SELECT count(*)::int FROM public.organizer_profiles WHERE id = '11111111-1111-1111-1111-111111111112'),
  1,
  'pending organizer can still read own organizer_profiles row'
);

SELECT is(
  (SELECT count(*)::int FROM public.events WHERE id = '28200000-0000-0000-0000-000000000001'),
  0,
  'pending organizer cannot SELECT own event via organizer RLS'
);

UPDATE public.events
SET title = 'Tampered By Pending Organizer'
WHERE id = '28200000-0000-0000-0000-000000000001';

SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-designs' AND name = '28200000-0000-0000-0000-000000000001/hero.png'),
  0,
  'pending organizer cannot read own event folder in invitation-designs storage'
);

SELECT throws_ok(
  $$INSERT INTO public.invitations (event_id, guest_id, status, party_size)
    VALUES ('28200000-0000-0000-0000-000000000001', '33333333-3333-3333-3333-333333333333', 'pending', 1)$$,
  '42501',
  NULL,
  'pending organizer cannot insert invitations for own event'
);

SELECT is(
  (SELECT count(*)::int FROM public.events WHERE id = '55555555-5555-5555-5555-555555555555'),
  1,
  'dual-role pending organizer retains Check-in Staff read access to assigned event'
);

-- Verify the UPDATE attempt above did not mutate the event title
RESET ROLE;
SELECT is(
  (SELECT title FROM public.events WHERE id = '28200000-0000-0000-0000-000000000001'),
  'Pending Organizer Owned Event',
  'pending organizer UPDATE on own event had no effect'
);

-- 2. After Organizer Verification transitions status to 'active'
UPDATE public.organizer_profiles
SET status = 'active'
WHERE id = '11111111-1111-1111-1111-111111111112';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111112', true);

SELECT is(
  public.is_event_organizer('28200000-0000-0000-0000-000000000001'::uuid),
  true,
  'is_event_organizer returns true once organizer is active'
);

SELECT is(
  (SELECT count(*)::int FROM public.events WHERE id = '28200000-0000-0000-0000-000000000001'),
  1,
  'active organizer can SELECT own event'
);

UPDATE public.events
SET title = 'Updated By Active Organizer'
WHERE id = '28200000-0000-0000-0000-000000000001';

SELECT is(
  (SELECT title FROM public.events WHERE id = '28200000-0000-0000-0000-000000000001'),
  'Updated By Active Organizer',
  'active organizer can UPDATE own event'
);

SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-designs' AND name = '28200000-0000-0000-0000-000000000001/hero.png'),
  1,
  'active organizer can read own event folder in invitation-designs storage'
);

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;

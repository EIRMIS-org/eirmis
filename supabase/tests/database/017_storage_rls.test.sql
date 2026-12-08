-- =============================================================================
-- pgTAP tests: Storage RLS for `invitation-html` (private) and
--              `invitation-designs` (public bucket URLs, organizer-scoped storage.objects access).
-- =============================================================================

BEGIN;
SELECT no_plan();

-- 1. Bucket configuration checks
SELECT is(
  (SELECT public FROM storage.buckets WHERE id = 'invitation-html'),
  false,
  'invitation-html bucket is private'
);

SELECT is(
  (SELECT public FROM storage.buckets WHERE id = 'invitation-designs'),
  true,
  'invitation-designs bucket is public-read'
);

-- 2. Seed isolated test events, invitations, designs, and storage objects
INSERT INTO public.events (
  id, organizer_id, title, slug, starts_at, ends_at, rsvp_deadline,
  capacity, visibility_mode, status
) VALUES
  (
    '21300000-0000-0000-0000-000000000001',
    '11111111-1111-1111-1111-111111111111',
    'Storage RLS Passed HTML Event',
    'storage-rls-passed-html',
    now() + interval '2 days',
    now() + interval '3 days',
    now() + interval '1 day',
    50,
    'invite_only',
    'published'
  ),
  (
    '21300000-0000-0000-0000-000000000002',
    '11111111-1111-1111-1111-111111111111',
    'Storage RLS Pending HTML Event',
    'storage-rls-pending-html',
    now() + interval '2 days',
    now() + interval '3 days',
    now() + interval '1 day',
    50,
    'invite_only',
    'published'
  ),
  (
    '21300000-0000-0000-0000-000000000003',
    '11111111-1111-1111-1111-111111111111',
    'Storage RLS Failed HTML Event',
    'storage-rls-failed-html',
    now() + interval '2 days',
    now() + interval '3 days',
    now() + interval '1 day',
    50,
    'invite_only',
    'published'
  );

-- Invite seeded guest (guest_id from guests where auth_user_id = 3333...3333) to all 3 test events
INSERT INTO public.invitations (event_id, guest_id, status, party_size)
SELECT e.id, g.id, 'accepted', 1
FROM public.events e
CROSS JOIN public.guests g
WHERE e.id IN (
  '21300000-0000-0000-0000-000000000001',
  '21300000-0000-0000-0000-000000000002',
  '21300000-0000-0000-0000-000000000003'
)
AND g.auth_user_id = '33333333-3333-3333-3333-333333333333';

-- Re-point seeded active staff (4444...4444) to test event 1 (rolled back at end of test)
UPDATE public.checkin_assignments
SET event_id = '21300000-0000-0000-0000-000000000001', status = 'active'
WHERE auth_user_id = '44444444-4444-4444-4444-444444444444';

-- Create invitation_designs rows for passed, pending, and failed HTML designs
INSERT INTO public.invitation_designs (event_id, design_type, html_storage_path, validation_status)
VALUES
  (
    '21300000-0000-0000-0000-000000000001',
    'html',
    '21300000-0000-0000-0000-000000000001/passed.html',
    'passed'
  ),
  (
    '21300000-0000-0000-0000-000000000002',
    'html',
    '21300000-0000-0000-0000-000000000002/pending.html',
    'pending'
  ),
  (
    '21300000-0000-0000-0000-000000000003',
    'html',
    '21300000-0000-0000-0000-000000000003/failed.html',
    'failed'
  );

-- Insert corresponding storage.objects rows as superuser/service role
INSERT INTO storage.objects (bucket_id, name, owner, metadata)
VALUES
  ('invitation-html', '21300000-0000-0000-0000-000000000001/passed.html', null, '{"mimetype":"text/html"}'::jsonb),
  ('invitation-html', '21300000-0000-0000-0000-000000000002/pending.html', null, '{"mimetype":"text/html"}'::jsonb),
  ('invitation-html', '21300000-0000-0000-0000-000000000003/failed.html', null, '{"mimetype":"text/html"}'::jsonb),
  ('invitation-designs', '21300000-0000-0000-0000-000000000001/hero.png', null, '{"mimetype":"image/png"}'::jsonb);

-- 3. Unauthenticated (anon) checks
SET LOCAL ROLE anon;
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000001/passed.html'),
  0,
  'anon cannot read passed invitation-html object'
);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-designs' AND name = '21300000-0000-0000-0000-000000000001/hero.png'),
  0,
  'anon cannot list or select invitation-designs storage.objects rows'
);
SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name) VALUES ('invitation-designs', '21300000-0000-0000-0000-000000000001/anon.png')$$,
  '42501',
  NULL,
  'anon cannot insert into invitation-designs'
);
RESET ROLE;

-- 4. Event Organizer (1111...1111) checks
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);

SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000001/passed.html'),
  1,
  'event organizer can read passed invitation-html object'
);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000002/pending.html'),
  0,
  'event organizer cannot read pending invitation-html object'
);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000003/failed.html'),
  0,
  'event organizer cannot read failed invitation-html object'
);
SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name) VALUES ('invitation-html', '21300000-0000-0000-0000-000000000001/direct.html')$$,
  '42501',
  NULL,
  'event organizer cannot bypass Edge Function to insert directly into invitation-html'
);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-designs' AND name = '21300000-0000-0000-0000-000000000001/hero.png'),
  1,
  'event organizer can select/list own event folder in invitation-designs'
);
SELECT lives_ok(
  $$INSERT INTO storage.objects (bucket_id, name) VALUES ('invitation-designs', '21300000-0000-0000-0000-000000000001/org-upload.png')$$,
  'event organizer can insert into own event folder in invitation-designs'
);

-- 5. Cross-organizer (1111...1112) checks
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111112', true);

SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000001/passed.html'),
  0,
  'other organizer cannot read passed invitation-html object'
);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-designs' AND name = '21300000-0000-0000-0000-000000000001/hero.png'),
  0,
  'other organizer cannot select/list another organizer event folder in invitation-designs'
);
SELECT throws_ok(
  $$INSERT INTO storage.objects (bucket_id, name) VALUES ('invitation-designs', '21300000-0000-0000-0000-000000000001/hijack.png')$$,
  '42501',
  NULL,
  'other organizer cannot insert into another organizer event folder in invitation-designs'
);

-- 6. Invited Guest (3333...3333) checks
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);

SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000001/passed.html'),
  1,
  'invited guest can read passed invitation-html object'
);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000002/pending.html'),
  0,
  'invited guest cannot read pending invitation-html object'
);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000003/failed.html'),
  0,
  'invited guest cannot read failed invitation-html object'
);

SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-designs' AND name = '21300000-0000-0000-0000-000000000001/hero.png'),
  0,
  'invited guest cannot list or select invitation-designs storage.objects rows'
);

-- 7. Check-in Staff (4444...4444) and Admin (2222...2222) checks
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', true);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000001/passed.html'),
  0,
  'check-in staff cannot read passed invitation-html object'
);

SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'invitation-html' AND name = '21300000-0000-0000-0000-000000000001/passed.html'),
  0,
  'admin cannot read passed invitation-html object'
);

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;

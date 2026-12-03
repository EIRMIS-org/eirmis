BEGIN;
SELECT no_plan();
INSERT INTO public.events (id, organizer_id, title, slug, starts_at, ends_at, rsvp_deadline, capacity, visibility_mode, status)
VALUES ('26100000-0000-0000-0000-000000000098', '11111111-1111-1111-1111-111111111112',
  'Other organizer event', 'audit-other-organizer', now() + interval '1 day', now() + interval '2 days', now() + interval '12 hours', 10, 'invite_only', 'draft');
-- Matching actor_id must never bypass event ownership.
INSERT INTO public.audit_log_entries (id, actor_type, actor_id, action, entity_type, entity_id)
VALUES ('26100000-0000-0000-0000-000000000098', 'organizer', '11111111-1111-1111-1111-111111111111',
  'foreign.event', 'event', '26100000-0000-0000-0000-000000000098');
INSERT INTO public.audit_log_entries (id, actor_type, action, entity_type, entity_id, created_at)
SELECT ('26100000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid,
  'system', 'pagination.test', 'event', '55555555-5555-5555-5555-555555555555', '2099-01-01'::timestamptz
FROM generate_series(1, 3) n;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT is(jsonb_array_length(public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 2)->'entries'), 2, 'bounded page');
SELECT is(public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 2)->'next_cursor'->>'id',
  '26100000-0000-0000-0000-000000000002', 'UUID breaks timestamp ties');
SELECT is(public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 2, '2099-01-01', '26100000-0000-0000-0000-000000000002')->'entries'->0->>'id',
  '26100000-0000-0000-0000-000000000001', 'cursor is exclusive');
SELECT throws_ok($$SELECT public.list_event_audit_entries(NULL)$$, '22023', 'Invalid event or pagination parameters', 'missing event rejected');
SELECT throws_ok($$SELECT public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 101)$$, '22023', 'Invalid event or pagination parameters', 'page limit enforced');
SELECT throws_ok($$SELECT public.list_event_audit_entries('26100000-0000-0000-0000-000000000099')$$, '42501', 'Event not accessible', 'unknown event rejected');
SELECT throws_ok($$SELECT public.list_event_audit_entries('26100000-0000-0000-0000-000000000098')$$, '42501', 'Event not accessible', 'other organizer event rejected');
SELECT is((SELECT count(*)::integer FROM public.audit_log_entries WHERE id = '26100000-0000-0000-0000-000000000098'), 0, 'direct table read cannot bypass ownership via actor');
SELECT is(public.list_event_audit_entries('55555555-5555-5555-5555-555555555552')->'entries', '[]'::jsonb, 'empty event does not include another owned event');
SELECT is(public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 50)->'next_cursor', 'null'::jsonb, 'last page has no cursor');
SELECT throws_ok($$SELECT public.list_event_audit_entries('invalid')$$, '22P02', NULL, 'invalid UUID rejected');
SELECT throws_ok($$SELECT public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 0)$$, '22023', 'Invalid event or pagination parameters', 'zero page size rejected');
SELECT throws_ok($$SELECT public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 50, NULL, '26100000-0000-0000-0000-000000000001')$$, '22023', 'Invalid event or pagination parameters', 'partial cursor rejected');
SELECT throws_ok($$SELECT public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 50, 'infinity', '26100000-0000-0000-0000-000000000001')$$, '22023', 'Invalid event or pagination parameters', 'infinite cursor rejected');
SELECT ok(NOT has_function_privilege('anon', 'public.list_event_audit_entries(uuid,integer,timestamptz,uuid)', 'EXECUTE'), 'anonymous RPC denied');
RESET ROLE;
INSERT INTO public.audit_log_entries (id, actor_type, action, entity_type, entity_id, created_at)
VALUES ('26100000-0000-0000-0000-000000000004', 'system', 'newer.insert', 'event', '55555555-5555-5555-5555-555555555555', '2099-01-02');
SET LOCAL ROLE authenticated;
SELECT is(public.list_event_audit_entries('55555555-5555-5555-5555-555555555555', 2, '2099-01-01', '26100000-0000-0000-0000-000000000002')->'entries'->0->>'id',
  '26100000-0000-0000-0000-000000000001', 'newer insert does not shift cursor');
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111112', true);
SELECT throws_ok($$SELECT public.list_event_audit_entries('26100000-0000-0000-0000-000000000098')$$, '42501', 'Event not accessible', 'pending organizer rejected on own event');
RESET ROLE;
UPDATE public.organizer_profiles SET status = 'active' WHERE id = '11111111-1111-1111-1111-111111111112';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111112', true);
SELECT is(jsonb_array_length(public.list_event_audit_entries('26100000-0000-0000-0000-000000000098')->'entries'), 1, 'second active organizer can read own event');
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
SELECT throws_ok($$SELECT public.list_event_audit_entries('55555555-5555-5555-5555-555555555555')$$, '42501', 'Event not accessible', 'other caller rejected');
SELECT is((SELECT count(*)::integer FROM public.audit_log_entries), 0, 'guest has no direct audit access');
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT throws_ok($$SELECT public.list_event_audit_entries('55555555-5555-5555-5555-555555555555')$$, '42501', 'Authentication required', 'missing identity rejected');
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
SELECT is((SELECT count(*)::integer FROM public.audit_log_entries WHERE id = '26100000-0000-0000-0000-000000000098'), 1, 'admin global audit access preserved');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;

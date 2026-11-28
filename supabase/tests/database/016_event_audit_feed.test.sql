BEGIN;
SELECT plan(7);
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
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
SELECT throws_ok($$SELECT public.list_event_audit_entries('55555555-5555-5555-5555-555555555555')$$, '42501', 'Event not accessible', 'other caller rejected');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;

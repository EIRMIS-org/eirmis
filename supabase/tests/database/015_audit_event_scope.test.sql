BEGIN;
SELECT plan(5);
SELECT has_column('public', 'audit_log_entries', 'event_id');
INSERT INTO public.audit_log_entries (id, actor_type, action, entity_type, entity_id)
VALUES ('26100000-0000-0000-0000-000000000001', 'system', 'event.test', 'event', '55555555-5555-5555-5555-555555555555');
SELECT is((SELECT event_id FROM public.audit_log_entries WHERE id = '26100000-0000-0000-0000-000000000001'),
  '55555555-5555-5555-5555-555555555555'::uuid, 'event attribution is automatic');
SELECT throws_ok($$INSERT INTO public.audit_log_entries (actor_type, action, entity_type, entity_id, event_id)
VALUES ('system', 'test', 'event', '55555555-5555-5555-5555-555555555555', '26100000-0000-0000-0000-000000000099')$$,
  '23514', 'Audit event does not match the source entity', 'reject spoofed event');
INSERT INTO public.audit_log_entries (id, actor_type, action, entity_type, entity_id)
VALUES ('26100000-0000-0000-0000-000000000002', 'system', 'test', 'attendee', '26100000-0000-0000-0000-000000000099');
SELECT is((SELECT event_id FROM public.audit_log_entries WHERE id = '26100000-0000-0000-0000-000000000002'), NULL::uuid, 'unresolvable history remains unassigned');
SELECT ok(NOT has_function_privilege('authenticated', 'public.resolve_audit_event(text,uuid)', 'EXECUTE'), 'resolver is private');
SELECT * FROM finish();
ROLLBACK;

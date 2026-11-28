BEGIN;
SELECT no_plan();
SELECT has_column('public', 'audit_log_entries', 'event_id', 'audit entries have durable event attribution');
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
SELECT ok(NOT has_function_privilege('authenticated', 'private.resolve_audit_event(text,uuid)', 'EXECUTE'), 'resolver is private');
-- Exercise all source relationships using seeded entities; expected ownership
-- comes from the source tables, independently of the resolver implementation.
CREATE TEMP TABLE audit_sources AS
SELECT 'event'::text AS kind, id, id AS expected FROM public.events
UNION ALL SELECT 'invitation', id, event_id FROM public.invitations
UNION ALL SELECT 'attendee', a.id, i.event_id FROM public.attendees a JOIN public.invitations i ON i.id = a.invitation_id
UNION ALL SELECT 'headcount_increase_request', h.id, i.event_id FROM public.headcount_increase_requests h JOIN public.invitations i ON i.id = h.invitation_id
UNION ALL SELECT 'reminder_schedule', id, event_id FROM public.reminder_schedules
UNION ALL SELECT 'invitation_design', id, event_id FROM public.invitation_designs
UNION ALL SELECT 'checkin_assignment', id, event_id FROM public.checkin_assignments;
SELECT is((SELECT count(DISTINCT kind)::integer FROM audit_sources), 7, 'all seven source types are covered');
INSERT INTO public.audit_log_entries (actor_type, action, entity_type, entity_id)
SELECT 'system', 'scope.coverage', kind, id FROM audit_sources;
SELECT is((SELECT count(*)::integer FROM public.audit_log_entries a JOIN audit_sources s
  ON a.entity_type = s.kind AND a.entity_id = s.id
  WHERE a.action = 'scope.coverage' AND a.event_id IS DISTINCT FROM s.expected), 0, 'all sources derive correct ownership');
DELETE FROM public.reminder_schedules WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
SELECT is((SELECT event_id FROM public.audit_log_entries WHERE action = 'scope.coverage'
  AND entity_type = 'reminder_schedule' AND entity_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1'),
  '55555555-5555-5555-5555-555555555551'::uuid, 'child deletion retains attribution');
SELECT is((SELECT count(*)::integer FROM public.audit_log_entries
  WHERE entity_type = 'organizer_profile' AND event_id IS NOT NULL), 0, 'non-event history remains unassigned');
SELECT * FROM finish();
ROLLBACK;

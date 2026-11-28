-- Durable attribution: intentionally no FK/cascade to mutable source entities.
ALTER TABLE public.audit_log_entries ADD COLUMN event_id uuid;

CREATE FUNCTION private.resolve_audit_event(p_type text, p_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT id FROM public.events WHERE p_type = 'event' AND id = p_id
  UNION ALL SELECT event_id FROM public.invitations WHERE p_type = 'invitation' AND id = p_id
  UNION ALL SELECT i.event_id FROM public.attendees a JOIN public.invitations i ON i.id = a.invitation_id WHERE p_type = 'attendee' AND a.id = p_id
  UNION ALL SELECT i.event_id FROM public.headcount_increase_requests h JOIN public.invitations i ON i.id = h.invitation_id WHERE p_type = 'headcount_increase_request' AND h.id = p_id
  UNION ALL SELECT event_id FROM public.reminder_schedules WHERE p_type = 'reminder_schedule' AND id = p_id
  UNION ALL SELECT event_id FROM public.invitation_designs WHERE p_type = 'invitation_design' AND id = p_id
  UNION ALL SELECT event_id FROM public.checkin_assignments WHERE p_type = 'checkin_assignment' AND id = p_id
$$;
REVOKE ALL ON FUNCTION private.resolve_audit_event(text, uuid) FROM PUBLIC, anon, authenticated;

UPDATE public.audit_log_entries SET event_id = private.resolve_audit_event(entity_type, entity_id);

CREATE FUNCTION private.set_audit_event_scope()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_event uuid;
BEGIN
  v_event := private.resolve_audit_event(NEW.entity_type, NEW.entity_id);
  IF NEW.event_id IS NOT NULL AND NEW.event_id IS DISTINCT FROM v_event THEN
    RAISE EXCEPTION 'Audit event does not match the source entity' USING ERRCODE = '23514';
  END IF;
  NEW.event_id := v_event;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.set_audit_event_scope() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER audit_event_scope BEFORE INSERT ON public.audit_log_entries
FOR EACH ROW EXECUTE FUNCTION private.set_audit_event_scope();

CREATE INDEX idx_audit_event_cursor ON public.audit_log_entries (event_id, created_at DESC, id DESC);
COMMENT ON COLUMN public.audit_log_entries.event_id IS
  'Event at insertion time; retained after child deletion. Null for non-event or unresolvable legacy records. Write deletion audits before deleting the source.';

-- Event records require current event ownership, even when actor_id is the caller.
DROP POLICY "audit_log_entries: organizer reads own event entries" ON public.audit_log_entries;
CREATE POLICY "audit_log_entries: organizer reads own event entries"
ON public.audit_log_entries FOR SELECT TO authenticated USING (
  (event_id IS NOT NULL AND public.is_event_organizer(event_id)) OR
  (event_id IS NULL AND entity_type NOT IN ('event', 'invitation', 'attendee',
    'headcount_increase_request', 'reminder_schedule', 'invitation_design', 'checkin_assignment')
    AND ((actor_type = 'organizer' AND actor_id = auth.uid()) OR
      (entity_type = 'organizer_profile' AND entity_id = auth.uid())))
);

CREATE FUNCTION public.list_event_audit_entries(
  p_event_id uuid DEFAULT NULL, p_limit integer DEFAULT 50,
  p_before_created_at timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_rows jsonb; v_cursor jsonb := NULL;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_event_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100
    OR (p_before_created_at IS NULL) <> (p_before_id IS NULL)
    OR (p_before_created_at IS NOT NULL AND NOT isfinite(p_before_created_at)) THEN
    RAISE EXCEPTION 'Invalid event or pagination parameters' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_event_organizer(p_event_id) THEN
    RAISE EXCEPTION 'Event not accessible' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY page.created_at DESC, page.id DESC), '[]'::jsonb)
  INTO v_rows FROM (
    SELECT a.* FROM public.audit_log_entries a
    WHERE a.event_id = p_event_id AND (p_before_created_at IS NULL OR
      (a.created_at, a.id) < (p_before_created_at, p_before_id))
    ORDER BY a.created_at DESC, a.id DESC LIMIT p_limit + 1
  ) page;
  IF jsonb_array_length(v_rows) > p_limit THEN
    v_rows := v_rows - p_limit;
    v_cursor := jsonb_build_object('created_at', v_rows -> (p_limit - 1) ->> 'created_at',
      'id', v_rows -> (p_limit - 1) ->> 'id');
  END IF;
  RETURN jsonb_build_object('entries', v_rows, 'next_cursor', v_cursor);
END;
$$;
REVOKE ALL ON FUNCTION public.list_event_audit_entries(uuid, integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_event_audit_entries(uuid, integer, timestamptz, uuid) TO authenticated;

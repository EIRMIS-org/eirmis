-- =============================================================================
-- Migration: 20261203000001_enforce_active_organizer_rls.sql
-- Purpose:   Enforce Organizer Verification (`organizer_profiles.status = 'active'`)
--            across `public.is_event_organizer(uuid)` and the direct organizer
--            SELECT/UPDATE RLS policies on `public.events` so pending organizers
--            cannot access or mutate event resources via PostgREST, RPCs,
--            Realtime, or Storage before System Administrator verification (#282).
-- =============================================================================

-- 1. Require active Organizer Verification status in public.is_event_organizer
CREATE OR REPLACE FUNCTION public.is_event_organizer(e_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.events e
    JOIN public.organizer_profiles op ON op.id = e.organizer_id
    WHERE e.id = e_id
      AND e.organizer_id = auth.uid()
      AND op.status = 'active'
  );
$$;

-- 2. Align public.events organizer SELECT/UPDATE policies with INSERT policy
DROP POLICY IF EXISTS "events: organizer reads own" ON public.events;
CREATE POLICY "events: organizer reads own"
  ON public.events FOR SELECT
  USING (
    organizer_id = auth.uid()
    AND deleted_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.organizer_profiles op
      WHERE op.id = auth.uid()
        AND op.status = 'active'
    )
  );

DROP POLICY IF EXISTS "events: organizer updates own" ON public.events;
CREATE POLICY "events: organizer updates own"
  ON public.events FOR UPDATE
  USING (
    organizer_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.organizer_profiles op
      WHERE op.id = auth.uid()
        AND op.status = 'active'
    )
  )
  WITH CHECK (
    organizer_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.organizer_profiles op
      WHERE op.id = auth.uid()
        AND op.status = 'active'
    )
  );

-- =============================================================================
-- Migration: 20261203000000_tighten_storage_read_policies.sql
-- Purpose:
--   1. Restrict `invitation-designs` SELECT on `storage.objects` to the
--      authenticated organizer who owns the `<event_id>` folder.
--      The bucket itself remains `public = true`, so public image URLs continue
--      to load without a `storage.objects` SELECT policy, while bucket listing
--      (`list()`) can no longer enumerate every event UUID (including drafts).
--      Keeping organizer-scoped SELECT preserves replace/upsert support.
--   2. Qualify `storage.objects.name` in the `invitation-html` SELECT policy
--      so the column reference is unambiguous.
-- =============================================================================

-- 1. Replace public SELECT policy on `invitation-designs` with organizer-scoped SELECT
drop policy if exists "invitation_designs_storage: public read" on storage.objects;
drop policy if exists "invitation_designs_storage: organizer read" on storage.objects;
create policy "invitation_designs_storage: organizer read"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'invitation-designs'
    and (
      case
        when (storage.foldername(storage.objects.name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then public.is_event_organizer(((storage.foldername(storage.objects.name))[1])::uuid)
        else false
      end
    )
  );

-- 2. Qualify `storage.objects.name` in `invitation-html` SELECT policy
drop policy if exists "invitation_html_storage: authorized read passed html" on storage.objects;
create policy "invitation_html_storage: authorized read passed html"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'invitation-html'
    and exists (
      select 1
      from public.invitation_designs d
      where d.design_type = 'html'
        and d.validation_status = 'passed'
        and d.html_storage_path = storage.objects.name
        and (
          public.is_event_organizer(d.event_id)
          or exists (
            select 1
            from public.invitations i
            where i.event_id = d.event_id
              and public.is_guest(i.guest_id)
          )
        )
    )
  );

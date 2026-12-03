-- =============================================================================
-- Migration: 20261130000001_invitation_html_storage_rls.sql
-- Purpose:   Allow authorized authenticated users (event organizer or invited
--            guest) to read passed HTML Invitation Design objects in the
--            private `invitation-html` bucket so `supabase-js` can mint
--            short-lived signed URLs via `createSignedUrl()`.
--
-- Security invariants:
--   - Bucket remains private (`public = false`).
--   - Direct client INSERT/UPDATE/DELETE remain denied (uploads happen only via
--     the `invitation-html` Edge Function using service_role).
--   - SELECT requires `design_type = 'html'`, `validation_status = 'passed'`,
--     and exact `html_storage_path = storage.objects.name`, so pending, failed,
--     or quarantined objects can never be minted into signed URLs by anyone.
--   - Unauthenticated users, other organizers, uninvited guests, Check-in
--     Staff, and Admins are denied.
-- =============================================================================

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
        and d.html_storage_path = name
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

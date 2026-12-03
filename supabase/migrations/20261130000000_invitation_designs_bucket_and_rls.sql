-- =============================================================================
-- Migration: 20261130000000_invitation_designs_bucket_and_rls.sql
-- Purpose:   Provision the public `invitation-designs` Storage bucket (5 MB,
--            JPEG/PNG/WebP) and its `storage.objects` RLS policies so local
--            Supabase (`supabase db reset` in CI/E2E) and staging match.
--
-- Object path convention:
--   <event_id>/<filename>
--
-- Access model (aligned with README §9 — Admins have no InvitationDesign write access):
--   - SELECT: public read (open-registration /register/:slug, guests, organizers)
--   - INSERT / UPDATE / DELETE: authenticated event organizer only, matched via
--     `<event_id>` first folder segment + `public.is_event_organizer`.
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'invitation-designs',
  'invitation-designs',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Public read access for gallery invitation images
drop policy if exists "invitation_designs_storage: public read" on storage.objects;
create policy "invitation_designs_storage: public read"
  on storage.objects for select
  to public
  using (bucket_id = 'invitation-designs');

-- Organizer (for own event folder) may upload images
drop policy if exists "invitation_designs_storage: organizer insert" on storage.objects;
create policy "invitation_designs_storage: organizer insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'invitation-designs'
    and (
      case
        when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then public.is_event_organizer(((storage.foldername(name))[1])::uuid)
        else false
      end
    )
  );

-- Organizer (for own event folder) may update/replace images
drop policy if exists "invitation_designs_storage: organizer update" on storage.objects;
create policy "invitation_designs_storage: organizer update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'invitation-designs'
    and (
      case
        when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then public.is_event_organizer(((storage.foldername(name))[1])::uuid)
        else false
      end
    )
  )
  with check (
    bucket_id = 'invitation-designs'
    and (
      case
        when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then public.is_event_organizer(((storage.foldername(name))[1])::uuid)
        else false
      end
    )
  );

-- Organizer (for own event folder) may delete images
drop policy if exists "invitation_designs_storage: organizer delete" on storage.objects;
create policy "invitation_designs_storage: organizer delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'invitation-designs'
    and (
      case
        when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then public.is_event_organizer(((storage.foldername(name))[1])::uuid)
        else false
      end
    )
  );

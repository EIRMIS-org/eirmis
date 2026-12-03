# Supabase Realtime & Storage Verification (#213)

This document records the verification strategy and staging QA checklist for the two Supabase surfaces outside `contract/openapi.yaml`:

1. **Supabase Realtime** private attendance broadcasts (`broadcast:attendance:<event_id>`, event `check-in`)
2. **Supabase Storage** (`invitation-designs` public gallery + `invitation-html` private signed URLs)

---

## Automated Verification (Local Supabase + CI)

| Surface | Test Suite | What Is Verified |
|---|---|---|
| Realtime frontend hook | `src/lib/realtime/use-attendance-realtime.test.ts` (`npm run test`) | Subscribes to private topic `broadcast:attendance:<event_id>` (`event: 'check-in'`), calls `realtime.setAuth()`, invalidates attendance TanStack Query caches on broadcast, cleans up channel on unmount, and no-ops in mock mode. |
| Storage URL helpers | `src/lib/storage/invitation-storage.test.ts` (`npm run test`) | Normalizes `<bucket>/` prefixes, resolves `invitation-designs` public URLs via `getPublicUrl()`, mints `invitation-html` signed URLs with 300s default TTL, and propagates RLS errors. |
| Storage RLS (DB layer) | `supabase/tests/database/017_storage_rls.test.sql` (`npm run test:db`) | Verifies `invitation-html` is private and `invitation-designs` is public-read; allows `SELECT` on `invitation-html` only for `validation_status = 'passed'` objects for the event Organizer and invited Guests; denies anon, cross-organizer, Check-in Staff, Admin, and any `pending`/`failed` HTML objects; enforces organizer-only folder writes on `invitation-designs`. |
| Realtime & Storage E2E | `e2e/realtime-storage.spec.ts` (`npm run test:e2e`) | End-to-end verification against local Supabase: (1) live check-in broadcast updates Organizer Attendance tab without page reload, (2) cross-organizer private channel subscription is rejected by `realtime.messages` RLS, (3) `invitation-designs` gallery image uploads, public render (`naturalWidth > 0`), and cross-organizer/anon write denial, (4) `invitation-html` signed URL generation + `200 text/html` fetch for Organizer & invited Guest, and fail-closed denial for direct unauthenticated URLs, unauthorized roles, and `pending` HTML. |

---

## Staging Manual QA Checklist (Handoff to #220)

Run these checks on the deployed staging environment (Vercel + hosted Supabase) after `supabase db push` and `supabase functions deploy`:

### 1. Realtime Attendance Updates
- [ ] Open the Organizer portal on `/organizer/events/<event_id>?tab=attendance` in Browser Window A.
- [ ] Open the Check-in Staff portal on `/staff` (assigned to `<event_id>`) in Browser Window B (incognito / separate profile).
- [ ] Scan an approved attendee's signed QR token in Window B (`POST /functions/v1/checkin/scan`).
- [ ] Confirm Window A increments **Checked-in** and flips the attendee badge to **Checked in** within a few seconds **without** refreshing the page.
- [ ] In DevTools → Network → WS on Window A, confirm the Realtime WebSocket connects to `wss://<project-ref>.supabase.co/realtime/v1/websocket` (permitted by `vercel.json` CSP `connect-src`) and receives the `check-in` broadcast.
- [ ] Sign in as a second Organizer (not owning `<event_id>`) and confirm subscription to `broadcast:attendance:<event_id>` is rejected and no check-in broadcasts are received.

### 2. Storage: `invitation-designs` (Public Gallery)
- [ ] Confirm `invitation-designs` bucket exists in Supabase Dashboard → Storage as **Public** (5 MB limit, `image/jpeg`, `image/png`, `image/webp`).
- [ ] Upload an image under `<event_id>/<filename>` as the event Organizer and confirm `/register/<slug>` renders the gallery image cleanly (`200 OK`, no CSP `img-src` violation).
- [ ] Confirm an unauthenticated user or a different Organizer cannot upload to `<event_id>/...` (HTTP 403 / RLS violation).

### 3. Storage: `invitation-html` (Private Signed URLs)
- [ ] Confirm `invitation-html` bucket exists in Supabase Dashboard → Storage as **Private** (2 MB limit, `text/html`).
- [ ] Confirm a direct unauthenticated request to `https://<project-ref>.supabase.co/storage/v1/object/public/invitation-html/<path>` fails closed (400/403/404).
- [ ] For a `validation_status = 'passed'` **HTML Invitation Design**, confirm the event Organizer and an invited Guest can mint a signed URL (`createSignedUrl(path, 300)`) that returns `200 OK` (`text/html`).
- [ ] Confirm an unauthenticated user, another Organizer, Check-in Staff, and Admin are denied signed URL generation, and that `pending` / `failed` HTML designs are denied even to the event Organizer and invited Guests.

# Event-scoped audit feed (#261)

## Decision

The Organizer Activity tab calls `POST /rest/v1/rpc/list_event_audit_entries`.
It no longer downloads the general audit feed or reconstructs event membership
from invitations, attendees, requests, designs, reminders, and staff assignments.
The general audit endpoint remains available to its existing consumers.

`audit_log_entries.event_id` stores the event at insertion time. A private
database resolver and BEFORE INSERT trigger in the non-exposed `private` schema
(following ADR-0001) derive the association for event,
invitation, attendee, headcount_increase_request, reminder_schedule,
invitation_design, and checkin_assignment entities. An explicitly supplied
event ID must match the source. Existing SQL and Edge Function writers inherit
this behavior without duplicating relationship lookups.

The column deliberately has no cascading foreign key. Deleting a child must
not erase its history. New deletion audit writers must insert their audit row
**before** deleting the source, in the same transaction. There are currently no
delete-and-then-audit writers to reorder. Inserting an audit after its source is
gone cannot prove ownership: an explicit event ID is rejected, and an omitted
ID stays null. This does not invent an event association from JSON snapshots.

The migration backfills only associations that can be resolved from existing
source rows. Previously deleted children and non-event audit entries stay null
and are omitted from the event feed. The backfill runs as a privileged migration;
client UPDATE/DELETE permissions on the append-only audit table are unchanged.

## Authorization

The repository's boundary is `events.organizer_id = auth.uid()`; it has no
separate organization/tenant identifier. The RPC is SECURITY INVOKER, is
executable by authenticated callers, and explicitly checks event ownership
before reading. Unknown and unauthorized events both produce `42501` (403 for
authenticated callers). Null event IDs, invalid page sizes, partial cursors,
and non-finite timestamps produce `22023` (400). PostgreSQL rejects malformed
UUID/timestamp input with a 400 before executing the function. Anonymous
execution is revoked; Supabase handles missing/invalid authentication.

Direct-table organizer RLS also checks durable event ownership. A matching
actor ID no longer grants access to another organizer's event. Non-event
own-actor and own-profile history remains accessible; the separate admin
global-read policy is preserved. Helpers used to derive scope cannot be called
by API roles. MSW/Prism simulate the contract; database tests prove RLS behavior.

## Pagination and refresh

Pages contain `entries` and nullable `next_cursor: {created_at, id}`. Both cursor
fields must be supplied together. Page size defaults to 50 and is bounded to
1–100. Ordering and exclusive cursor comparison use `(created_at DESC, id DESC)`;
the UUID breaks timestamp ties. A lookahead row determines whether another
page exists, without a global count. The composite event/order index supports
the filter and cursor scan. No joins against mutable children are needed at read
time. Cursor timestamps retain PostgreSQL precision through the API.

The UI uses TanStack infinite queries keyed by event ID and page size, with
cursors in `pageParams`. “Load more activity” appends a page. Thirty-second
refreshes rebuild loaded pages sequentially from the first page using fresh
cursors. Newer inserts do not shift an existing older-page cursor; refresh
starts a new traversal. This is a live feed, not a historical snapshot: a later
insert with an older timestamp may appear in a subsequent page or refresh.

Changing events selects a distinct query, supplies no placeholder data, aborts
the obsolete fetch via its AbortSignal, and immediately garbage-collects the
inactive query (`gcTime: 0`). Returning to an event starts at page one. Missing
or malformed IDs disable the query. Initial failures show Retry; later-page or
background failures retain valid rows and expose Retry for the failed operation.

## Rollout and rollback

1. Apply `20261129000000_audit_event_scope.sql` and
   `20261129000001_event_audit_feed.sql` before deploying the frontend.
2. Run `npm run test:db` against a reset, seeded local Supabase stack and perform
   the live PostgREST drift check. Test with two organizer identities.
3. Deploy the frontend and inspect event-scoped requests and query performance.

The backfill and index build take locks; estimate audit-table volume and schedule
the migration accordingly for a large installation. Query plans should use
`idx_audit_event_cursor`; inspect representative data with EXPLAIN ANALYZE.

Rollback the frontend consumer if necessary while retaining additive schema and
RPC changes. Keep the tightened RLS policy; do not restore the old actor bypass.
The old general audit endpoint is still available, although older clients still
have their original membership-fetching and deleted-child-history limitations.

## Acceptance coverage

| Requirement | Evidence |
| --- | --- |
| Durable attribution and deleted children | `015_audit_event_scope.test.sql` |
| Scoped reads, stable ordering, bounds, authorization, direct-table RLS | `016_event_audit_feed.test.sql` |
| Typed requests, cursor serialization, mock authorization and pagination | `src/lib/api/event-audit.test.ts` |
| No broad/member fetches, paging, loading, empty, retry, polling | `activity-tab.test.tsx` |
| Switching, old request cancellation, cache eviction, retained valid rows | `activity-tab.test.tsx` |
| Contract examples | Prism endpoint test and Postman “List Event Audit Page” |

Run lint, typecheck, build, frontend tests, contract lint/freshness, Prism tests,
and database tests before merging. Database tests require the Supabase CLI and
local database runtime; mock tests cannot substitute for this validation.

Implementation validation: 291 frontend tests passed; 64 Prism cases passed
(two internal operations skipped); lint, typecheck, production build, contract
lint/freshness, and documentation generation passed. Database tests could not
run because the local Supabase executable/runtime was unavailable. Live
PostgREST drift checking was skipped because connection settings were absent.

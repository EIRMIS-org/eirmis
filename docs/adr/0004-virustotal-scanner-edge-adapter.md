# VirusTotal Scanner Edge Function Adapter (#221)

Status: accepted

## Decision

The `invitation-html` Edge Function stays scanner-agnostic and submits every structurally valid **HTML Invitation Design** as `multipart/form-data` (`scan_id`, `callback_url`, `file`) with `Authorization: Bearer <SCANNER_API_KEY>` to `SCANNER_SUBMIT_URL`. Because VirusTotal API v3 (`POST /api/v3/files` with `x-apikey`) does not offer a native webhook callback, we bridge the two protocols with an in-repo Supabase Edge Function (`supabase/functions/virustotal-scanner`, `verify_jwt = false`) rather than hosting a separate external worker or refactoring `invitation-html` to couple directly to VirusTotal.

`virustotal-scanner` authenticates callers with `SCANNER_API_KEY` (constant-time comparison), enforces an SSRF guard requiring `callback_url` to match the configured `SCANNER_CALLBACK_URL`, and returns `202 Accepted` immediately so `invitation-html` never hits its 15-second submit timeout. Inside `EdgeRuntime.waitUntil(...)`, it checks `GET /api/v3/files/{sha256}` first for an instant verdict on known files; for unknown files (`404`), it uploads via `POST /api/v3/files` and polls `GET /api/v3/analyses/{id}` every 15 seconds (respecting VirusTotal's 4 req/min free-tier quota) for up to 8 attempts (~120 seconds).

Verdicts fail closed: only a completed analysis with `malicious === 0` and `suspicious === 0` produces `status: "passed"` / `result: "clean"`. Any malicious or suspicious engine detection produces `result: "malicious"`, and any VirusTotal HTTP error, network error, or polling timeout produces `result: "inconclusive"` (both `status: "failed"`, triggering quarantine and organizer failure email in `html-scan-callback`). The adapter signs the raw JSON body with HMAC-SHA256 using `SCANNER_WEBHOOK_SECRET` in `x-scanner-signature: sha256=<hex>`.

## Considered Options

- **External worker (Vercel / Cloudflare / Render):** Adds separate hosting, deployment pipeline, and secret management for a stretch deliverable.
- **Direct VirusTotal call in `invitation-html` + `pg_cron` poller:** Survives scans longer than ~2 minutes, but requires a new database schema/column, a scheduled `pg_cron` job, and couples `invitation-html` directly to VirusTotal instead of keeping the `SCANNER_SUBMIT_URL` contract.

## Consequences

- Zero additional hosting infrastructure or database migrations are required; all 11 Edge Functions deploy together via `supabase functions deploy`.
- New, previously unseen HTML files that take longer than ~120 seconds on VirusTotal's free tier fail closed as `inconclusive` and prompt the organizer to re-upload (on re-upload, the SHA-256 fast-path typically resolves immediately once VirusTotal has finished indexing the first submission).

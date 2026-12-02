import { execSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import type { Browser } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { test, expect } from './fixtures.js'
import {
    createStorageStateForCredentials,
    getSupabaseConfig,
    SEEDED_USERS,
    signInWithPassword,
} from './helpers/auth.js'
import { LOCAL_APP_FALLBACK } from './helpers/env.js'
import { CheckInStaffPage } from './pages/checkin-staff.page.js'
import { OrganizerPage } from './pages/organizer.page.js'

const TEST_PASSWORD = 'password123'
const EXPIRED_AUTH_JWT =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMTExMTExMS0xMTExLTExMTEtMTExMS0xMTExMTExMTExMTEiLCJleHAiOjF9.invalid-signature'

interface LocalEnv {
    url: string
    anonKey: string
    serviceRoleKey: string
}

let cachedEnv: LocalEnv | null = null

function parseKeyValueLines(content: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const match = /^([A-Z0-9_]+)=(.*)$/.exec(trimmed)
        if (!match) continue
        out[match[1]] = match[2].replace(/^["']|["']$/g, '')
    }
    return out
}

function getLocalEnv(): LocalEnv {
    if (cachedEnv) return cachedEnv

    let statusVars: Record<string, string> = {}
    if (
        !process.env.SUPABASE_SERVICE_ROLE_KEY &&
        !process.env.SERVICE_ROLE_KEY
    ) {
        try {
            const stdout = execSync('supabase status -o env', {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                timeout: 10_000,
            })
            statusVars = parseKeyValueLines(stdout)
        } catch {
            // Fall through to validation error below.
        }
    }

    const { supabaseURL, anonKey } = getSupabaseConfig()
    const serviceRoleKey =
        process.env.SUPABASE_SERVICE_ROLE_KEY ??
        process.env.SERVICE_ROLE_KEY ??
        statusVars.SERVICE_ROLE_KEY ??
        statusVars.SUPABASE_SERVICE_ROLE_KEY

    if (!serviceRoleKey) {
        throw new Error(
            'Missing local Supabase service role key. Start local Supabase (`supabase start`) or set SUPABASE_SERVICE_ROLE_KEY.',
        )
    }

    cachedEnv = {
        url: supabaseURL.toString().replace(/\/$/, ''),
        anonKey,
        serviceRoleKey,
    }
    return cachedEnv
}

function createServiceClient(): SupabaseClient {
    const env = getLocalEnv()
    return createClient(env.url, env.serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
    })
}

async function createAuthUser(
    adminClient: SupabaseClient,
    email: string,
    fullName?: string,
): Promise<string> {
    const { data, error } = await adminClient.auth.admin.createUser({
        email,
        password: TEST_PASSWORD,
        email_confirm: true,
        ...(fullName ? { user_metadata: { full_name: fullName } } : {}),
    })
    if (error || !data.user?.id) {
        throw new Error(
            `Failed to create auth user ${email}: ${error?.message ?? 'missing id'}`,
        )
    }
    return data.user.id
}

async function seedGuest(
    adminClient: SupabaseClient,
    email: string,
    fullName: string,
): Promise<{ authUserId: string; guestId: string }> {
    const authUserId = await createAuthUser(adminClient, email, fullName)
    const { data, error } = await adminClient
        .from('guests')
        .upsert(
            {
                email,
                full_name: fullName,
            },
            { onConflict: 'email' },
        )
        .select('id')
        .single()
    if (error || !data?.id) {
        throw new Error(
            `Failed to seed guest ${email}: ${error?.message ?? 'missing id'}`,
        )
    }
    return { authUserId, guestId: data.id }
}

function formatDateTimeLocalInZone(date: Date, timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(date)
    const get = (type: string) =>
        parts.find((part) => part.type === type)?.value ?? '00'
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

/**
 * Picks an IANA timezone where `now + 90m` stays on the same local calendar date
 * as `now`, so RSVP deadline is in the future (<= starts_at) AND Check-in Staff
 * can scan immediately on the event's local date.
 */
function buildSameDayFutureSchedule(): {
    timeZone: string
    startsAtLocal: string
    endsAtLocal: string
    rsvpDeadlineLocal: string
    startsAtIso: string
    endsAtIso: string
    rsvpDeadlineIso: string
} {
    const now = new Date()
    const timeZone = now.getUTCHours() < 21 ? 'UTC' : 'Pacific/Honolulu'
    const rsvpDeadline = new Date(now.getTime() + 30 * 60_000)
    const startsAt = new Date(now.getTime() + 45 * 60_000)
    const endsAt = new Date(now.getTime() + 105 * 60_000)
    return {
        timeZone,
        rsvpDeadlineLocal: formatDateTimeLocalInZone(rsvpDeadline, timeZone),
        startsAtLocal: formatDateTimeLocalInZone(startsAt, timeZone),
        endsAtLocal: formatDateTimeLocalInZone(endsAt, timeZone),
        rsvpDeadlineIso: rsvpDeadline.toISOString(),
        startsAtIso: startsAt.toISOString(),
        endsAtIso: endsAt.toISOString(),
    }
}

function extractPdfText(pdfBytes: Buffer): string {
    const raw = pdfBytes.toString('latin1')
    const chunks: string[] = []
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g
    let match: RegExpExecArray | null
    while ((match = streamRegex.exec(raw)) !== null) {
        const streamBytes = Buffer.from(match[1], 'latin1')
        try {
            const inflated = inflateSync(streamBytes).toString('latin1')
            for (const hexMatch of inflated.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
                chunks.push(Buffer.from(hexMatch[1], 'hex').toString('utf8'))
            }
        } catch {
            // Non-zlib stream (e.g., raw stream or image data); skip.
        }
    }
    return chunks.join('\n')
}

async function cleanupEntities(
    adminClient: SupabaseClient,
    ids: {
        eventIds?: string[]
        guestIds?: string[]
        organizerIds?: string[]
        authUserIds?: string[]
    },
): Promise<void> {
    if (ids.eventIds?.length) {
        await adminClient
            .from('audit_log_entries')
            .delete()
            .in('event_id', ids.eventIds)
        await adminClient.from('events').delete().in('id', ids.eventIds)
    }
    if (ids.guestIds?.length) {
        await adminClient.from('guests').delete().in('id', ids.guestIds)
    }
    if (ids.organizerIds?.length) {
        await adminClient
            .from('organizer_profiles')
            .delete()
            .in('id', ids.organizerIds)
    }
    for (const userId of ids.authUserIds ?? []) {
        await adminClient.auth.admin.deleteUser(userId)
    }
}

async function openRolePage(
    browser: Browser,
    role: 'organizer' | 'checkin',
    email: string,
) {
    const storageState = await createStorageStateForCredentials(
        role,
        email,
        TEST_PASSWORD,
    )
    const context = await browser.newContext({
        baseURL: process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
        storageState,
    })
    const page = await context.newPage()
    return { context, page }
}

test.describe('Organizer Portal E2E (#215)', () => {
    // Run serially so concurrent tests do not cold-start heavy pdf-lib/qrcode
    // Edge Function isolates simultaneously inside the single local runtime.
    test.describe.configure({ mode: 'serial' })

    test('end-to-end journey: publish event, invite guest, approve attendee & headcount, dispatch QR Bundle, staff scan, Checked-in Attendance & audit log', async ({
        browser,
        organizerPage,
        guestPage,
        mailpit,
    }) => {
        test.setTimeout(120_000)

        const adminClient = createServiceClient()
        const runTag = randomUUID().slice(0, 8)
        const guestEmail = `guest-org-${runTag}@example.com`
        const staffEmail = `staff-org-${runTag}@example.com`
        const guestFullName = `Guest Alpha ${runTag}`
        const additionalAttendeeName = `Clara Delegate ${runTag}`
        const eventTitle = `Organizer E2E Summit ${runTag}`
        const eventSlug = `organizer-e2e-summit-${runTag}`

        let guestAuthUserId: string | null = null
        let guestRowId: string | null = null
        let staffAuthUserId: string | null = null
        let createdEventId: string | null = null

        try {
            // Seed Guest A auth + public.guests row so Organizer A can invite Guest A.
            const seededGuest = await seedGuest(
                adminClient,
                guestEmail,
                guestFullName,
            )
            guestAuthUserId = seededGuest.authUserId
            guestRowId = seededGuest.guestId
            staffAuthUserId = await createAuthUser(
                adminClient,
                staffEmail,
                `Staff Alpha ${runTag}`,
            )

            const organizer = new OrganizerPage(organizerPage)
            const schedule = buildSameDayFutureSchedule()

            // ── Step 1: Organizer A creates a draft event and publishes it ────
            const { eventId, status: createStatus } =
                await organizer.createDraftEvent({
                    title: eventTitle,
                    slug: eventSlug,
                    description: 'Live E2E organizer journey event.',
                    startsAtLocal: schedule.startsAtLocal,
                    endsAtLocal: schedule.endsAtLocal,
                    rsvpDeadlineLocal: schedule.rsvpDeadlineLocal,
                    timeZone: schedule.timeZone,
                    venueName: 'Grand Ballroom',
                    city: 'Manila',
                    address: '100 Ayala Ave',
                    capacity: 20,
                    visibilityMode: 'invite_only',
                })
            createdEventId = eventId
            expect(createStatus).toBe(201)

            // Confirm draft persisted in DB before publishing.
            const { data: draftEvent } = await adminClient
                .from('events')
                .select('id, status, organizer_id')
                .eq('id', eventId)
                .single()
            expect(draftEvent?.status).toBe('draft')
            expect(draftEvent?.organizer_id).toBe(SEEDED_USERS.organizer.id)

            // Publish event and confirm status persists across reload.
            const { status: publishStatus } = await organizer.publishEvent()
            expect([200, 204]).toContain(publishStatus)

            await organizerPage.reload()
            await expect(organizerPage.getByText(/^published$/i)).toBeVisible()

            const { data: publishedEvent } = await adminClient
                .from('events')
                .select('status')
                .eq('id', eventId)
                .single()
            expect(publishedEvent?.status).toBe('published')

            // Assign isolated Check-in Staff A actively to Event A for Step 6.
            const { data: staffAssignment, error: assignmentError } =
                await adminClient
                    .from('checkin_assignments')
                    .insert({
                        event_id: eventId,
                        staff_email: staffEmail,
                        auth_user_id: staffAuthUserId,
                        invited_by: SEEDED_USERS.organizer.id,
                        status: 'active',
                    })
                    .select('id')
                    .single()
            if (assignmentError || !staffAssignment?.id) {
                throw new Error(
                    `Failed to assign Staff A to Event A: ${assignmentError?.message ?? 'missing id'}`,
                )
            }
            const staffAssignmentId = staffAssignment.id

            // ── Step 2: Organizer A invites Guest A with deterministic Party Size Limit ──
            const { invitationId, status: inviteStatus } =
                await organizer.addInvitation({
                    guestId: guestRowId,
                    maxPartySize: 2,
                })
            expect(inviteStatus).toBe(201)

            const { data: invitationRow } = await adminClient
                .from('invitations')
                .select('id, event_id, guest_id, max_party_size, status')
                .eq('id', invitationId)
                .single()
            expect(invitationRow).toMatchObject({
                id: invitationId,
                event_id: eventId,
                guest_id: guestRowId,
                max_party_size: 2,
                status: 'pending',
            })

            // Guest A authenticates via `/` Magic Link captured from local Mailpit.
            const magicLinkCheckpoint = await mailpit.checkpoint()
            await guestPage.goto('/')
            await guestPage.getByRole('tab', { name: /magic link/i }).click()
            await guestPage.locator('#magic-email').fill(guestEmail)
            await guestPage
                .getByRole('button', { name: /send magic link/i })
                .click()

            const magicLink = await mailpit.waitForMagicLink({
                recipient: guestEmail,
                after: magicLinkCheckpoint,
            })
            await guestPage.goto(magicLink)
            await guestPage.waitForURL(/\/guest/)

            // ── Step 3: Guest A accepts RSVP, submits Additional Attendee & Headcount Increase Request ──
            await guestPage.goto(`/guest/invitations/${invitationId}`)
            await expect(
                guestPage.getByRole('heading', { name: eventTitle }),
            ).toBeVisible()

            await guestPage.getByRole('radio', { name: /attending/i }).click()
            const [rsvpResponse] = await Promise.all([
                guestPage.waitForResponse(
                    (res) =>
                        res.url().includes('/rest/v1/invitations') &&
                        res.request().method() === 'PATCH',
                ),
                guestPage.getByRole('button', { name: /save rsvp/i }).click(),
            ])
            expect(rsvpResponse.status()).toBe(200)

            // Add pending Additional Attendee.
            await expect(
                guestPage.getByRole('button', { name: /add member/i }),
            ).toBeEnabled()
            await guestPage.getByRole('button', { name: /add member/i }).click()
            const addDialog = guestPage.getByRole('dialog')
            await expect(addDialog).toBeVisible()
            await addDialog
                .locator('#add-attendee-full-name')
                .fill(additionalAttendeeName)
            await addDialog
                .locator('#add-attendee-email')
                .fill(`additional-attendee-${runTag}@example.com`)
            const [addAttendeeResponse] = await Promise.all([
                guestPage.waitForResponse(
                    (res) =>
                        res.url().includes('/rest/v1/attendees') &&
                        res.request().method() === 'POST',
                ),
                addDialog
                    .getByRole('button', { name: /submit attendee/i })
                    .click(),
            ])
            expect(addAttendeeResponse.status()).toBe(201)
            await expect(addDialog).toBeHidden()

            // Party is now at ceiling (2/2); submit Headcount Increase Request (+2).
            await guestPage
                .getByRole('button', { name: /request additional heads/i })
                .click()
            const hcDialog = guestPage.getByRole('dialog')
            await expect(hcDialog).toBeVisible()
            await hcDialog.locator('#requested_additional_heads').fill('2')
            await hcDialog
                .locator('#headcount-note')
                .fill('Bringing two additional delegates')
            const [hcSubmitResponse] = await Promise.all([
                guestPage.waitForResponse(
                    (res) =>
                        res.url().includes(
                            '/functions/v1/submit-headcount-request',
                        ) && res.request().method() === 'POST',
                ),
                hcDialog
                    .getByRole('button', {
                        name: /submit headcount request/i,
                    })
                    .click(),
            ])
            expect(hcSubmitResponse.status()).toBe(201)
            await expect(hcDialog).toBeHidden()

            // Organizer A sees accepted RSVP on Guests tab and pending items on Approvals tab.
            await organizer.gotoEvent(eventId, 'guests')
            await expect(organizerPage.getByText(/accepted/i).first()).toBeVisible()

            await organizer.gotoEvent(eventId, 'approvals')
            await expect(
                organizer.attendeeApprovalCard(additionalAttendeeName),
            ).toBeVisible()
            await expect(organizer.headcountRequestCard(2)).toBeVisible()

            // ── Step 4: Organizer A approves Additional Attendee & Headcount Increase Request ──
            const { status: approveAttendeeStatus } =
                await organizer.approveAttendee(additionalAttendeeName)
            expect(approveAttendeeStatus).toBe(200)

            const { status: approveHcStatus } =
                await organizer.approveHeadcountRequest(2)
            expect(approveHcStatus).toBe(200)

            // Verify persisted DB state: approved attendee with issued qr_token, increased Party Size Limit.
            const { data: approvedAdditionalAttendee } = await adminClient
                .from('attendees')
                .select('id, status, qr_token')
                .eq('invitation_id', invitationId)
                .eq('full_name', additionalAttendeeName)
                .single()
            expect(approvedAdditionalAttendee?.status).toBe('approved')
            expect(approvedAdditionalAttendee?.qr_token).toBeTruthy()
            const issuedQrToken = approvedAdditionalAttendee!.qr_token as string

            const { data: updatedInvitation } = await adminClient
                .from('invitations')
                .select('max_party_size')
                .eq('id', invitationId)
                .single()
            expect(updatedInvitation?.max_party_size).toBe(4)

            const { data: decidedHcRequest } = await adminClient
                .from('headcount_increase_requests')
                .select('status')
                .eq('invitation_id', invitationId)
                .single()
            expect(decidedHcRequest?.status).toBe('approved')

            // ── Step 5: Organizer A dispatches QR Bundle & verifies captured PDF artifact ──
            const qrBundleCheckpoint = await mailpit.checkpoint()
            await organizer.gotoEvent(eventId, 'qr')
            const { status: qrDispatchStatus } =
                await organizer.dispatchQrBundleForInvitation(invitationId)
            expect(qrDispatchStatus).toBe(200)

            const capturedQrEmail = await mailpit.waitForMessage({
                recipient: guestEmail,
                after: qrBundleCheckpoint,
                subjectIncludes: eventTitle,
                requireAttachmentFilename: 'qr-codes.pdf',
            })
            expect(capturedQrEmail.html).toContain(additionalAttendeeName)
            expect(capturedQrEmail.html).toContain(eventTitle)

            const pdfAttachment = capturedQrEmail.attachments.find(
                (item) => item.fileName.toLowerCase() === 'qr-codes.pdf',
            )
            expect(pdfAttachment).toBeDefined()
            const pdfBytes = await mailpit.downloadAttachment(
                capturedQrEmail.id,
                pdfAttachment!.partId,
            )
            const pdfRaw = pdfBytes.toString('latin1')
            expect(pdfRaw.startsWith('%PDF-')).toBe(true)
            const pdfText = extractPdfText(pdfBytes)
            expect(pdfText).toContain(eventTitle)
            expect(pdfText).toContain(additionalAttendeeName)
            expect(pdfText).toContain(guestFullName)
            // Two approved attendees (Primary + Additional) -> 2 PDF pages.
            const pageMatches = pdfRaw.match(/\/Type\s*\/Page\b/g) ?? []
            expect(pageMatches.length).toBe(2)

            const { data: qrEmailLogs } = await adminClient
                .from('email_logs')
                .select('type, status, recipient_email')
                .eq('event_id', eventId)
                .eq('type', 'qr_bundle_dispatched')
                .eq('status', 'sent')
            expect((qrEmailLogs ?? []).length).toBeGreaterThanOrEqual(1)

            // ── Step 6: Assigned Check-in Staff A scans the issued QR token ──
            const { context: staffCtx, page: isolatedStaffPage } =
                await openRolePage(browser, 'checkin', staffEmail)
            try {
                const staff = new CheckInStaffPage(isolatedStaffPage)
                await staff.gotoScanner()
                const scanResponse =
                    await staff.scanTokenAndWaitForResponse(issuedQrToken)
                expect(scanResponse.status()).toBe(200)
                const scanBody = (await scanResponse.json()) as {
                    result?: string
                }
                expect(scanBody.result).toBe('accepted')
                await staff.expectAcceptedOutcome(additionalAttendeeName)
            } finally {
                await staffCtx.close()
            }

            const { data: checkedInRows } = await adminClient
                .from('attendees')
                .select('id, checked_in, checked_in_by')
                .eq('invitation_id', invitationId)
                .eq('checked_in', true)
            expect(checkedInRows).toHaveLength(1)
            expect(checkedInRows?.[0]?.id).toBe(approvedAdditionalAttendee!.id)
            expect(checkedInRows?.[0]?.checked_in_by).toBe(staffAuthUserId)

            // ── Step 7: Organizer A verifies Checked-in Attendance & audit history ──
            await organizer.gotoEvent(eventId, 'attendance')
            await expect(organizer.checkedInCount()).toHaveText('1')
            await expect(organizer.expectedCount()).toHaveText('2')

            await organizerPage.reload()
            await expect(organizer.checkedInCount()).toHaveText('1')

            await organizer.gotoEvent(eventId, 'activity')
            await expect(
                organizerPage.getByText('attendee.approved').first(),
            ).toBeVisible()
            await expect(
                organizerPage.getByText('headcount_request.approved').first(),
            ).toBeVisible()
            await expect(
                organizerPage.getByText('qr_bundle.dispatched').first(),
            ).toBeVisible()
            await expect(
                organizerPage.getByText('checkin.attendee_scanned').first(),
            ).toBeVisible()

            const { data: auditRows } = await adminClient
                .from('audit_log_entries')
                .select('action, actor_id, actor_type, event_id')
                .eq('event_id', eventId)
            const rowsByAction = new Map<string, typeof auditRows>()
            for (const row of auditRows ?? []) {
                const list = rowsByAction.get(row.action) ?? []
                list.push(row)
                rowsByAction.set(row.action, list)
            }
            expect(
                rowsByAction
                    .get('attendee.approved')
                    ?.some(
                        (row) =>
                            row.event_id === eventId &&
                            row.actor_id === SEEDED_USERS.organizer.id,
                    ),
            ).toBe(true)
            expect(
                rowsByAction
                    .get('headcount_request.approved')
                    ?.some(
                        (row) =>
                            row.event_id === eventId &&
                            row.actor_id === SEEDED_USERS.organizer.id,
                    ),
            ).toBe(true)
            expect(
                rowsByAction
                    .get('qr_bundle.dispatched')
                    ?.some(
                        (row) =>
                            row.event_id === eventId &&
                            row.actor_id === SEEDED_USERS.organizer.id,
                    ),
            ).toBe(true)
            expect(
                rowsByAction
                    .get('checkin.attendee_scanned')
                    ?.some(
                        (row) =>
                            row.event_id === eventId &&
                            row.actor_type === 'check_in_staff' &&
                            row.actor_id === staffAssignmentId,
                    ),
            ).toBe(true)
        } finally {
            await cleanupEntities(adminClient, {
                eventIds: createdEventId ? [createdEventId] : [],
                guestIds: guestRowId ? [guestRowId] : [],
                authUserIds: [guestAuthUserId, staffAuthUserId].filter(
                    (id): id is string => Boolean(id),
                ),
            })
        }
    })

    test('cross-owner RLS denial: Organizer B cannot read or mutate Event A, decisions, QR dispatch, or audit feed', async ({
        browser,
    }) => {
        test.setTimeout(60_000)
        const adminClient = createServiceClient()
        const env = getLocalEnv()
        const runTag = randomUUID().slice(0, 8)
        const orgBEmail = `org-b-${runTag}@example.com`
        const guestAEmail = `guest-rls-${runTag}@example.com`
        const eventATitle = `Private Event A ${runTag}`
        const eventBTitle = `Isolated Event B ${runTag}`

        let orgBId: string | null = null
        let guestAAuthId: string | null = null
        let guestARowId: string | null = null
        let eventAId: string | null = null
        let eventBId: string | null = null

        try {
            orgBId = await createAuthUser(
                adminClient,
                orgBEmail,
                `Organizer B ${runTag}`,
            )
            const { error: orgBProfileErr } = await adminClient
                .from('organizer_profiles')
                .upsert({
                    id: orgBId,
                    email: orgBEmail,
                    full_name: `Organizer B ${runTag}`,
                    status: 'active',
                })
            if (orgBProfileErr) {
                throw new Error(
                    `Failed to create Organizer B profile: ${orgBProfileErr.message}`,
                )
            }

            const seededGuestA = await seedGuest(
                adminClient,
                guestAEmail,
                `Guest Secret ${runTag}`,
            )
            guestAAuthId = seededGuestA.authUserId
            guestARowId = seededGuestA.guestId

            const schedule = buildSameDayFutureSchedule()
            const { data: evA, error: evAErr } = await adminClient
                .from('events')
                .insert({
                    organizer_id: SEEDED_USERS.organizer.id,
                    title: eventATitle,
                    slug: `private-event-a-${runTag}`,
                    starts_at: schedule.startsAtIso,
                    ends_at: schedule.endsAtIso,
                    event_timezone: schedule.timeZone,
                    rsvp_deadline: schedule.rsvpDeadlineIso,
                    capacity: 15,
                    visibility_mode: 'invite_only',
                    status: 'published',
                })
                .select('id')
                .single()
            if (evAErr || !evA) throw new Error(evAErr?.message ?? 'Event A')
            eventAId = evA.id

            const { data: evB, error: evBErr } = await adminClient
                .from('events')
                .insert({
                    organizer_id: orgBId,
                    title: eventBTitle,
                    slug: `isolated-event-b-${runTag}`,
                    starts_at: schedule.startsAtIso,
                    ends_at: schedule.endsAtIso,
                    event_timezone: schedule.timeZone,
                    rsvp_deadline: schedule.rsvpDeadlineIso,
                    capacity: 15,
                    visibility_mode: 'invite_only',
                    status: 'published',
                })
                .select('id')
                .single()
            if (evBErr || !evB) throw new Error(evBErr?.message ?? 'Event B')
            eventBId = evB.id

            const { data: invA, error: invAErr } = await adminClient
                .from('invitations')
                .insert({
                    event_id: eventAId,
                    guest_id: guestARowId,
                    status: 'accepted',
                    max_party_size: 2,
                })
                .select('id')
                .single()
            if (invAErr || !invA) throw new Error(invAErr?.message ?? 'Inv A')

            const { data: attA, error: attAErr } = await adminClient
                .from('attendees')
                .insert({
                    invitation_id: invA.id,
                    full_name: `Secret Pending Attendee ${runTag}`,
                    is_primary: false,
                    status: 'pending',
                })
                .select('id')
                .single()
            if (attAErr || !attA) throw new Error(attAErr?.message ?? 'Att A')

            const { data: hcA, error: hcAErr } = await adminClient
                .from('headcount_increase_requests')
                .insert({
                    invitation_id: invA.id,
                    requested_additional_heads: 2,
                    status: 'pending',
                })
                .select('id')
                .single()
            if (hcAErr || !hcA) throw new Error(hcAErr?.message ?? 'HC A')

            // 1. UI check: Organizer B sees Event B, never sees Event A or its attendees.
            const { context: orgBContext, page: orgBPage } = await openRolePage(
                browser,
                'organizer',
                orgBEmail,
            )
            try {
                const orgB = new OrganizerPage(orgBPage)
                await orgB.gotoEvents()
                await expect(orgBPage.getByText(eventBTitle)).toBeVisible()
                await expect(orgBPage.getByText(eventATitle)).toHaveCount(0)

                await orgB.gotoEvent(eventAId, 'guests')
                await expect(orgBPage.getByText(eventATitle)).toHaveCount(0)
                await expect(
                    orgBPage.getByText(`Guest Secret ${runTag}`),
                ).toHaveCount(0)
            } finally {
                await orgBContext.close()
            }

            // 2. Direct live Supabase RLS / RPC / Edge Function checks under Organizer B's JWT.
            const orgBSession = await signInWithPassword(
                orgBEmail,
                TEST_PASSWORD,
                'Organizer B',
            )
            const authHeaders = {
                apikey: env.anonKey,
                Authorization: `Bearer ${orgBSession.access_token}`,
                'Content-Type': 'application/json',
            }

            const readEventRes = await fetch(
                `${env.url}/rest/v1/events?id=eq.${eventAId}`,
                { headers: authHeaders },
            )
            expect(readEventRes.status).toBe(200)
            expect(await readEventRes.json()).toEqual([])

            const readInvRes = await fetch(
                `${env.url}/rest/v1/invitations?event_id=eq.${eventAId}`,
                { headers: authHeaders },
            )
            expect(readInvRes.status).toBe(200)
            expect(await readInvRes.json()).toEqual([])

            const readAttRes = await fetch(
                `${env.url}/rest/v1/attendees?invitation_id=eq.${invA.id}`,
                { headers: authHeaders },
            )
            expect(readAttRes.status).toBe(200)
            expect(await readAttRes.json()).toEqual([])

            const patchEventRes = await fetch(
                `${env.url}/rest/v1/events?id=eq.${eventAId}`,
                {
                    method: 'PATCH',
                    headers: {
                        ...authHeaders,
                        Prefer: 'return=representation',
                    },
                    body: JSON.stringify({ title: 'Hijacked Title' }),
                },
            )
            expect(patchEventRes.status).toBe(200)
            expect(await patchEventRes.json()).toEqual([])

            const patchAttRes = await fetch(
                `${env.url}/rest/v1/attendees?id=eq.${attA.id}`,
                {
                    method: 'PATCH',
                    headers: {
                        ...authHeaders,
                        Prefer: 'return=representation',
                    },
                    body: JSON.stringify({ full_name: 'Hijacked Attendee' }),
                },
            )
            expect(patchAttRes.status).toBe(200)
            expect(await patchAttRes.json()).toEqual([])

            const auditRpcRes = await fetch(
                `${env.url}/rest/v1/rpc/list_event_audit_entries`,
                {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify({ p_event_id: eventAId, p_limit: 20 }),
                },
            )
            expect(auditRpcRes.status).toBe(403)

            const decideAttRes = await fetch(
                `${env.url}/functions/v1/attendees/${attA.id}/decision`,
                {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify({
                        decision: 'approve',
                        override_capacity: false,
                        reason: 'unauthorized',
                    }),
                },
            )
            expect(decideAttRes.status).toBe(403)

            const decideHcRes = await fetch(
                `${env.url}/functions/v1/headcount-requests/${hcA.id}/decision`,
                {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify({
                        decision: 'approve',
                        reason: 'unauthorized',
                    }),
                },
            )
            expect(decideHcRes.status).toBe(403)

            const qrRes = await fetch(`${env.url}/functions/v1/qr-bundle`, {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify({ invitation_id: invA.id }),
            })
            expect(qrRes.status).toBe(403)

            // Confirm Event A, attendee, and headcount request were NOT mutated.
            const { data: persistedEvA } = await adminClient
                .from('events')
                .select('title')
                .eq('id', eventAId)
                .single()
            expect(persistedEvA?.title).toBe(eventATitle)

            const { data: persistedAttA } = await adminClient
                .from('attendees')
                .select('status, full_name')
                .eq('id', attA.id)
                .single()
            expect(persistedAttA?.status).toBe('pending')
            expect(persistedAttA?.full_name).toBe(
                `Secret Pending Attendee ${runTag}`,
            )

            const { data: persistedHcA } = await adminClient
                .from('headcount_increase_requests')
                .select('status')
                .eq('id', hcA.id)
                .single()
            expect(persistedHcA?.status).toBe('pending')
        } finally {
            await cleanupEntities(adminClient, {
                eventIds: [eventAId, eventBId].filter((id): id is string =>
                    Boolean(id),
                ),
                guestIds: guestARowId ? [guestARowId] : [],
                organizerIds: orgBId ? [orgBId] : [],
                authUserIds: [orgBId, guestAAuthId].filter((id): id is string =>
                    Boolean(id),
                ),
            })
        }
    })

    test('missing and expired sessions return 401 and redirect to sign-in on page load and mid-session mutation', async ({
        browser,
    }) => {
        const env = getLocalEnv()
        const adminClient = createServiceClient()
        const runTag = randomUUID().slice(0, 8)
        let isolatedOrgId: string | null = null
        let eventId: string | null = null
        let guestAuthId: string | null = null
        let guestRowId: string | null = null

        try {
            // 1. Unauthenticated navigation to /organizer redirects to `/`.
            const anonContext = await browser.newContext({
                baseURL: process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
            })
            try {
                const anonPage = await anonContext.newPage()
                await anonPage.goto('/organizer')
                await expect(anonPage).toHaveURL(/\/$/)
                await expect(
                    anonPage.getByRole('heading', { name: /sign in to eirmis/i }),
                ).toBeVisible()
            } finally {
                await anonContext.close()
            }

            // 2. Expired JWT in localStorage fails closed and redirects to `/`.
            const storageKey =
                process.env.E2E_AUTH_STORAGE_KEY ??
                `sb-${new URL(env.url).hostname.split('.')[0]}-auth-token`
            const expiredContext = await browser.newContext({
                baseURL: process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
                storageState: {
                    cookies: [],
                    origins: [
                        {
                            origin: new URL(
                                process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
                            ).origin,
                            localStorage: [
                                { name: 'eirmis.session.role', value: 'organizer' },
                                {
                                    name: storageKey,
                                    value: JSON.stringify({
                                        access_token: EXPIRED_AUTH_JWT,
                                        refresh_token: 'expired-refresh-token',
                                        token_type: 'bearer',
                                        expires_in: 3600,
                                        expires_at: 1,
                                        user: { id: SEEDED_USERS.organizer.id },
                                    }),
                                },
                            ],
                        },
                    ],
                },
            })
            try {
                const expiredPage = await expiredContext.newPage()
                await expiredPage.goto('/organizer')
                await expect(expiredPage).toHaveURL(/\/$/)
            } finally {
                await expiredContext.close()
            }

            // 3. Protected endpoints return 401 with expired or missing JWT.
            const expiredHeaders = {
                apikey: env.anonKey,
                Authorization: `Bearer ${EXPIRED_AUTH_JWT}`,
                'Content-Type': 'application/json',
            }
            const expiredEventRes = await fetch(`${env.url}/rest/v1/events`, {
                method: 'POST',
                headers: expiredHeaders,
                body: JSON.stringify({ title: 'Should fail' }),
            })
            expect(expiredEventRes.status).toBe(401)

            const expiredQrRes = await fetch(
                `${env.url}/functions/v1/qr-bundle`,
                {
                    method: 'POST',
                    headers: expiredHeaders,
                    body: JSON.stringify({
                        invitation_id: '00000000-0000-0000-0000-000000000000',
                    }),
                },
            )
            expect(expiredQrRes.status).toBe(401)

            const missingAuthQrRes = await fetch(
                `${env.url}/functions/v1/qr-bundle`,
                {
                    method: 'POST',
                    headers: {
                        apikey: env.anonKey,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        invitation_id: '00000000-0000-0000-0000-000000000000',
                    }),
                },
            )
            expect(missingAuthQrRes.status).toBe(401)

            // 4. Mid-session 401 on an Organizer mutation signs out and redirects to `/`.
            // Use an isolated organizer so global signOut() cannot affect parallel tests.
            const isolatedOrgEmail = `org-401-${runTag}@example.com`
            isolatedOrgId = await createAuthUser(
                adminClient,
                isolatedOrgEmail,
                `Organizer 401 ${runTag}`,
            )
            await adminClient.from('organizer_profiles').upsert({
                id: isolatedOrgId,
                email: isolatedOrgEmail,
                full_name: `Organizer 401 ${runTag}`,
                status: 'active',
            })

            const seededGuest401 = await seedGuest(
                adminClient,
                `guest-401-${runTag}@example.com`,
                `Guest 401 ${runTag}`,
            )
            guestAuthId = seededGuest401.authUserId
            guestRowId = seededGuest401.guestId
            const schedule = buildSameDayFutureSchedule()
            const { data: ev } = await adminClient
                .from('events')
                .insert({
                    organizer_id: isolatedOrgId,
                    title: `Session Expiry Event ${runTag}`,
                    slug: `session-expiry-${runTag}`,
                    starts_at: schedule.startsAtIso,
                    ends_at: schedule.endsAtIso,
                    event_timezone: schedule.timeZone,
                    rsvp_deadline: schedule.rsvpDeadlineIso,
                    capacity: 10,
                    visibility_mode: 'invite_only',
                    status: 'published',
                })
                .select('id')
                .single()
            eventId = ev!.id

            const { data: inv } = await adminClient
                .from('invitations')
                .insert({
                    event_id: eventId,
                    guest_id: guestRowId,
                    status: 'accepted',
                    max_party_size: 2,
                })
                .select('id')
                .single()

            const { context: isolatedCtx, page: isolatedPage } =
                await openRolePage(browser, 'organizer', isolatedOrgEmail)
            try {
                const organizer = new OrganizerPage(isolatedPage)
                await organizer.gotoEvent(eventId, 'qr')
                await isolatedPage.route('**/functions/v1/qr-bundle', (route) =>
                    route.fulfill({
                        status: 401,
                        contentType: 'application/json',
                        body: JSON.stringify({
                            code: 'UNAUTHORIZED',
                            message: 'JWT expired',
                        }),
                    }),
                )

                await organizer.dispatchQrBundleForInvitation(inv!.id)
                await expect(isolatedPage).toHaveURL(/\/$/)
                await expect(
                    isolatedPage.getByRole('heading', {
                        name: /sign in to eirmis/i,
                    }),
                ).toBeVisible()
            } finally {
                await isolatedCtx.close()
            }
        } finally {
            await cleanupEntities(adminClient, {
                eventIds: eventId ? [eventId] : [],
                guestIds: guestRowId ? [guestRowId] : [],
                organizerIds: isolatedOrgId ? [isolatedOrgId] : [],
                authUserIds: [isolatedOrgId, guestAuthId].filter(
                    (id): id is string => Boolean(id),
                ),
            })
        }
    })

    test('failed decisions and failed QR dispatch show actionable error feedback and never fake completion', async ({
        organizerPage,
    }) => {
        const adminClient = createServiceClient()
        const runTag = randomUUID().slice(0, 8)
        let eventId: string | null = null
        let guestAuthId: string | null = null
        let guestRowId: string | null = null

        try {
            const seededGuestErr = await seedGuest(
                adminClient,
                `guest-err-${runTag}@example.com`,
                `Guest Error ${runTag}`,
            )
            guestAuthId = seededGuestErr.authUserId
            guestRowId = seededGuestErr.guestId

            const schedule = buildSameDayFutureSchedule()
            const { data: ev } = await adminClient
                .from('events')
                .insert({
                    organizer_id: SEEDED_USERS.organizer.id,
                    title: `Error Feedback Event ${runTag}`,
                    slug: `error-feedback-${runTag}`,
                    starts_at: schedule.startsAtIso,
                    ends_at: schedule.endsAtIso,
                    event_timezone: schedule.timeZone,
                    rsvp_deadline: schedule.rsvpDeadlineIso,
                    capacity: 10,
                    visibility_mode: 'invite_only',
                    status: 'published',
                })
                .select('id')
                .single()
            eventId = ev!.id

            const { data: inv } = await adminClient
                .from('invitations')
                .insert({
                    event_id: eventId,
                    guest_id: guestRowId,
                    status: 'accepted',
                    max_party_size: 2,
                })
                .select('id')
                .single()

            const { data: hcReq } = await adminClient
                .from('headcount_increase_requests')
                .insert({
                    invitation_id: inv!.id,
                    requested_additional_heads: 3,
                    status: 'pending',
                })
                .select('id')
                .single()

            const organizer = new OrganizerPage(organizerPage)

            // 1. Real backend 409 ALREADY_DECIDED on headcount decision.
            await organizer.gotoEvent(eventId, 'approvals')
            await expect(organizer.headcountRequestCard(3)).toBeVisible()

            // Decide out-of-band in DB so the live Edge Function rejects with 409.
            await adminClient
                .from('headcount_increase_requests')
                .update({ status: 'rejected' })
                .eq('id', hcReq!.id)

            const { status: decisionStatus } =
                await organizer.approveHeadcountRequest(3)
            expect(decisionStatus).toBe(409)
            await expect(
                organizerPage.getByText(/already been decided/i),
            ).toBeVisible()

            // Persisted DB state must remain rejected (max_party_size unchanged).
            const { data: persistedHc } = await adminClient
                .from('headcount_increase_requests')
                .select('status')
                .eq('id', hcReq!.id)
                .single()
            expect(persistedHc?.status).toBe('rejected')

            const { data: persistedInv } = await adminClient
                .from('invitations')
                .select('max_party_size')
                .eq('id', inv!.id)
                .single()
            expect(persistedInv?.max_party_size).toBe(2)

            // 2. Failed QR Bundle dispatch (500) shows error feedback and does not fake completion.
            await organizer.gotoEvent(eventId, 'qr')
            await organizerPage.route('**/functions/v1/qr-bundle', (route) =>
                route.fulfill({
                    status: 500,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        code: 'QR_BUNDLE_SEND_FAILED',
                        message: 'QR bundle email delivery failed.',
                    }),
                }),
            )

            const { status: qrStatus } =
                await organizer.dispatchQrBundleForInvitation(inv!.id)
            expect(qrStatus).toBe(500)
            await expect(
                organizerPage.getByText(/qr bundle email delivery failed/i),
            ).toBeVisible()
            await expect(
                organizerPage.getByText(/qr bundle dispatched for/i),
            ).toHaveCount(0)
            await expect(
                organizerPage.getByRole('checkbox', {
                    name: `Select invitation ${inv!.id}`,
                }),
            ).toBeChecked()
        } finally {
            await cleanupEntities(adminClient, {
                eventIds: eventId ? [eventId] : [],
                guestIds: guestRowId ? [guestRowId] : [],
                authUserIds: guestAuthId ? [guestAuthId] : [],
            })
        }
    })
})

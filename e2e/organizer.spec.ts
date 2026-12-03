import { randomUUID } from 'node:crypto'
import type { BrowserContext } from '@playwright/test'
import { test, expect } from './fixtures.js'
import {
    createStorageStateForCredentials,
    formatOtpErrorDetails,
    getSupabaseConfig,
    SEEDED_USERS,
    signInWithPassword,
} from './helpers/auth.js'
import {
    cleanupAuthUsers,
    cleanupEventById,
    cleanupEventBySlug,
    createE2EAuthUser,
    createServiceClient,
} from './helpers/db.js'
import { LOCAL_APP_FALLBACK } from './helpers/env.js'
import type { MailpitCheckpoint } from './helpers/mailpit.js'
import { CheckInStaffPage } from './pages/checkin-staff.page.js'
import { GuestPage } from './pages/guest.page.js'

const TEST_PASSWORD = 'password123'
const INITIAL_PARTY_SIZE_LIMIT = 3
const REQUESTED_ADDITIONAL_HEADS = 2
const EXPIRED_AUTH_JWT =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMTExMTExMS0xMTExLTExMTEtMTExMS0xMTExMTExMTExMTEiLCJleHAiOjF9.invalid-signature'

function formatLocalDateTimeOffset(daysFromNow: number, hour: number): string {
    const pad = (value: number) => String(value).padStart(2, '0')
    const date = new Date()
    date.setDate(date.getDate() + daysFromNow)
    date.setHours(hour, 0, 0, 0)
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:00`
}

function buildAuthHeaders(accessToken: string): Record<string, string> {
    const { anonKey } = getSupabaseConfig()
    return {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
    }
}

/** Retries once on transient local Supabase Edge Runtime boot errors (503/546). */
async function postEdgeFunctionWithRetry(
    context: BrowserContext,
    url: string,
    headers: Record<string, string>,
    data: Record<string, unknown>,
) {
    let response = await context.request.post(url, { headers, data })
    if (response.status() === 503 || response.status() === 546) {
        response = await context.request.post(url, { headers, data })
    }
    return response
}

test.describe.serial('Organizer E2E suite (#215)', () => {
test('organizer end-to-end journey: publish, invite, approve, dispatch QR, check-in, attendance & audit (#215)', async ({
    browser,
    organizerPage,
    guestPage,
    mailpit,
}) => {
    test.setTimeout(180_000)

    const service = createServiceClient()
    const runTag = randomUUID().slice(0, 8)
    const eventTitle = `E2E Organizer Event ${runTag}`
    const eventSlug = `e2e-organizer-event-${runTag}`
    const guestAEmail = `e2e-org-guest-a-${runTag}@example.com`
    const guestAName = `E2E Guest A ${runTag}`
    const staffAEmail = `e2e-org-staff-a-${runTag}@example.com`
    const staffAName = `E2E Staff A ${runTag}`
    const approvedAdditionalName = `Approved Additional ${runTag}`
    const pendingAdditionalName = `Pending Additional ${runTag}`

    const createdUserIds: string[] = []
    let eventId = ''
    let guestAId = ''
    let invitationId = ''
    let approvedAttendeeId = ''
    let issuedQrToken = ''
    let headcountRequestId = ''
    let staffContext: BrowserContext | null = null
    let mailpitCheckpoint: MailpitCheckpoint | null = null

    try {
        // Seed isolated Guest A so invitations, Mailpit magic links, and cleanup stay deterministic.
        const guestAAuthId = await createE2EAuthUser(service, {
            email: guestAEmail,
            password: TEST_PASSWORD,
            role: 'guest',
            fullName: guestAName,
        })
        createdUserIds.push(guestAAuthId)

        const { data: guestRow, error: guestLookupError } = await service
            .from('guests')
            .update({ full_name: guestAName })
            .eq('auth_user_id', guestAAuthId)
            .select('id')
            .single()
        if (guestLookupError || !guestRow) {
            throw new Error(
                `Could not resolve isolated Guest A row: ${guestLookupError?.message ?? 'missing row'}`,
            )
        }
        guestAId = guestRow.id as string

        await test.step('1. Organizer A creates a draft event and publishes it', async () => {
            await expect(async () => {
                await organizerPage.goto('/organizer')
                await expect(
                    organizerPage.getByRole('button', { name: 'Create event' }),
                ).toBeVisible({ timeout: 8_000 })
            }).toPass({ timeout: 45_000 })

            await organizerPage
                .getByRole('button', { name: 'Create event' })
                .click()

            // Screen 1: Basics
            await organizerPage
                .getByRole('textbox', { name: 'Event title *' })
                .fill(eventTitle)
            await organizerPage
                .getByRole('textbox', { name: 'Event slug *' })
                .fill(eventSlug)
            await organizerPage
                .getByRole('textbox', { name: 'Description' })
                .fill('E2E organizer journey event')
            await organizerPage
                .getByRole('button', { name: 'Continue' })
                .click()

            // Screen 2: Schedule & location (future RSVP deadline)
            await organizerPage
                .getByRole('textbox', { name: 'Starts *' })
                .fill(formatLocalDateTimeOffset(7, 17))
            await organizerPage
                .getByRole('textbox', { name: 'Ends *' })
                .fill(formatLocalDateTimeOffset(7, 22))
            await organizerPage
                .getByRole('textbox', { name: 'RSVP deadline *' })
                .fill(formatLocalDateTimeOffset(5, 23))
            await organizerPage
                .getByRole('textbox', { name: 'City' })
                .fill('Baybay City')
            await organizerPage
                .getByRole('textbox', { name: 'Venue' })
                .fill('RDE Hall')
            await organizerPage
                .getByRole('button', { name: 'Continue' })
                .click()

            // Screen 3: Capacity & rules
            await organizerPage
                .getByRole('spinbutton', { name: 'Total capacity *' })
                .fill('300')
            await organizerPage
                .getByRole('button', { name: 'Continue' })
                .click()

            // Screen 4: Review & create -> POST /rest/v1/events returns 201
            const [createResponse] = await Promise.all([
                organizerPage.waitForResponse(
                    (res) =>
                        res.url().includes('/rest/v1/events') &&
                        res.request().method() === 'POST',
                ),
                organizerPage
                    .getByRole('button', { name: 'Create event' })
                    .click(),
            ])
            expect(createResponse.status()).toBe(201)

            // Publish event -> PATCH persists `published` status across reload
            await organizerPage
                .getByRole('button', { name: 'Edit event' })
                .click()
            await organizerPage.getByLabel('Status').selectOption('published')
            const [patchResponse] = await Promise.all([
                organizerPage.waitForResponse(
                    (res) =>
                        res.url().includes('/rest/v1/events') &&
                        res.request().method() === 'PATCH',
                ),
                organizerPage
                    .getByRole('button', { name: 'Save changes' })
                    .click(),
            ])
            expect(patchResponse.ok()).toBe(true)

            await organizerPage.reload()
            await expect(
                organizerPage.getByText('published').first(),
            ).toBeVisible({ timeout: 15_000 })

            const { data: persistedEvent, error: eventError } = await service
                .from('events')
                .select('id, status')
                .eq('slug', eventSlug)
                .single()
            expect(eventError).toBeNull()
            expect(persistedEvent?.status).toBe('published')
            eventId = persistedEvent!.id as string
        })

        await test.step('2. Organizer A invites Guest A and Mailpit magic link resolves to Guest A flow', async () => {
            await organizerPage
                .getByRole('button', { name: 'Add Invitation' })
                .click()
            await organizerPage.getByLabel('Guest ID').fill(guestAId)
            await organizerPage
                .getByRole('spinbutton', { name: 'Party size' })
                .fill(String(INITIAL_PARTY_SIZE_LIMIT))

            const [inviteResponse] = await Promise.all([
                organizerPage.waitForResponse(
                    (res) =>
                        res.url().includes('/rest/v1/invitations') &&
                        res.request().method() === 'POST',
                ),
                organizerPage
                    .getByRole('button', { name: 'Save invitation' })
                    .click(),
            ])
            expect(inviteResponse.status()).toBe(201)

            const { data: invitations, error: invError } = await service
                .from('invitations')
                .select('id, event_id, guest_id, status, max_party_size')
                .eq('event_id', eventId)
            expect(invError).toBeNull()
            expect(invitations).toHaveLength(1)
            expect(invitations![0]).toMatchObject({
                event_id: eventId,
                guest_id: guestAId,
                status: 'pending',
                max_party_size: INITIAL_PARTY_SIZE_LIMIT,
            })
            invitationId = invitations![0].id as string

            // Verify Mailpit magic link resolves to Guest A's authenticated flow
            const guest = new GuestPage(guestPage)
            mailpitCheckpoint = await mailpit.checkpoint()
            const otpResponse = await guest.requestMagicLink(guestAEmail)
            expect(
                otpResponse.ok(),
                formatOtpErrorDetails(
                    otpResponse.status(),
                    await otpResponse.text(),
                ),
            ).toBe(true)

            const magicLink = await mailpit.waitForMagicLink({
                recipient: guestAEmail,
                after: mailpitCheckpoint,
            })
            await guest.followMagicLink(magicLink)
            await expect(guestPage.getByText(eventTitle)).toBeVisible({
                timeout: 15_000,
            })
        })

        await test.step('3. Guest A accepts RSVP and submits Additional Attendees in a separate context', async () => {
            await guestPage.goto(`/guest/invitations/${invitationId}`)
            await expect(
                guestPage.getByRole('heading', { name: eventTitle }),
            ).toBeVisible({ timeout: 15_000 })

            const rsvpPatchPromise = guestPage.waitForResponse(
                (res) =>
                    res.url().includes('/rest/v1/invitations') &&
                    res.request().method() === 'PATCH',
            )
            await guestPage.getByRole('radio', { name: /Attending/i }).click()
            await guestPage.getByRole('button', { name: 'Save RSVP' }).click()
            const rsvpPatch = await rsvpPatchPromise
            expect(rsvpPatch.ok()).toBe(true)
            await expect(
                guestPage.getByRole('button', { name: 'Add Member' }),
            ).toBeEnabled()

            // Submit the Additional Attendee that Organizer A will approve in Step 4
            const addFirstPromise = guestPage.waitForResponse(
                (res) =>
                    res.url().includes('/rest/v1/attendees') &&
                    res.request().method() === 'POST',
            )
            await guestPage.getByRole('button', { name: 'Add Member' }).click()
            const firstDialog = guestPage.getByRole('dialog', {
                name: 'Add Party Member',
            })
            await firstDialog
                .getByRole('textbox', { name: 'Full name' })
                .fill(approvedAdditionalName)
            await firstDialog
                .getByRole('button', { name: 'Submit Attendee' })
                .click()
            expect((await addFirstPromise).status()).toBe(201)

            // Submit a second pending Additional Attendee so approving the first
            // does not trigger post-decision Resend dispatch when Resend is a placeholder.
            const addSecondPromise = guestPage.waitForResponse(
                (res) =>
                    res.url().includes('/rest/v1/attendees') &&
                    res.request().method() === 'POST',
            )
            await guestPage.getByRole('button', { name: 'Add Member' }).click()
            const secondDialog = guestPage.getByRole('dialog', {
                name: 'Add Party Member',
            })
            await secondDialog
                .getByRole('textbox', { name: 'Full name' })
                .fill(pendingAdditionalName)
            await secondDialog
                .getByRole('button', { name: 'Submit Attendee' })
                .click()
            expect((await addSecondPromise).status()).toBe(201)

            const { data: submittedAttendees, error: attError } = await service
                .from('attendees')
                .select('id, full_name, status')
                .eq('invitation_id', invitationId)
                .eq('full_name', approvedAdditionalName)
                .single()
            expect(attError).toBeNull()
            expect(submittedAttendees?.status).toBe('pending')
            approvedAttendeeId = submittedAttendees!.id as string

            // Organizer A sees the accepted RSVP and pending Additional Attendee scoped to Event A
            await organizerPage.reload()
            await expect(
                organizerPage.getByText('accepted').first(),
            ).toBeVisible({ timeout: 15_000 })
            await organizerPage
                .getByRole('tab', { name: 'Approvals' })
                .click()
            await expect(
                organizerPage.getByText(approvedAdditionalName),
            ).toBeVisible({ timeout: 15_000 })
        })

        await test.step('4. Organizer A approves Additional Attendee and Headcount Increase Request', async () => {
            // Seed a pending Headcount Increase Request for Guest A's accepted invitation
            const { data: seededRequest, error: hcSeedError } = await service
                .from('headcount_increase_requests')
                .insert({
                    invitation_id: invitationId,
                    requested_additional_heads: REQUESTED_ADDITIONAL_HEADS,
                    note: 'E2E headcount increase request',
                    status: 'pending',
                })
                .select('id')
                .single()
            expect(hcSeedError).toBeNull()
            headcountRequestId = seededRequest!.id as string

            await organizerPage.reload()
            await organizerPage
                .getByRole('tab', { name: 'Approvals' })
                .click()

            // Approve Additional Attendee via UI -> Decision Edge Function returns 200
            const attendeeCard = organizerPage
                .locator('[data-slot="card"].border-border\\/80')
                .filter({ hasText: approvedAdditionalName })
            await expect(attendeeCard).toBeVisible({ timeout: 15_000 })

            const attendeeDecisionPromise = organizerPage.waitForResponse(
                (res) =>
                    res
                        .url()
                        .includes(`/functions/v1/attendees/${approvedAttendeeId}/decision`) &&
                    res.request().method() === 'POST',
            )
            await attendeeCard
                .getByRole('button', { name: 'Approve' })
                .click()
            const attendeeDecisionRes = await attendeeDecisionPromise
            expect(attendeeDecisionRes.status()).toBe(200)

            // Verify persisted DB state and issued qr_token
            const { data: approvedRow, error: approvedRowError } = await service
                .from('attendees')
                .select('status, qr_token')
                .eq('id', approvedAttendeeId)
                .single()
            expect(approvedRowError).toBeNull()
            expect(approvedRow?.status).toBe('approved')
            expect(typeof approvedRow?.qr_token).toBe('string')
            expect((approvedRow?.qr_token as string).length).toBeGreaterThan(20)
            issuedQrToken = approvedRow!.qr_token as string

            // Approve Headcount Increase Request via UI -> Decision Edge Function returns 200
            const headcountCard = organizerPage
                .locator('[data-slot="card"].border-border\\/80')
                .filter({
                    hasText: `+${REQUESTED_ADDITIONAL_HEADS} additional heads`,
                })
            await expect(headcountCard).toBeVisible({ timeout: 15_000 })

            const headcountDecisionPromise = organizerPage.waitForResponse(
                (res) =>
                    res
                        .url()
                        .includes(
                            `/functions/v1/headcount-requests/${headcountRequestId}/decision`,
                        ) && res.request().method() === 'POST',
            )
            await headcountCard
                .getByRole('button', { name: 'Approve' })
                .click()
            const headcountDecisionRes = await headcountDecisionPromise
            expect(headcountDecisionRes.status()).toBe(200)

            // Verify persisted Party Size Limit increase and approved request status
            const { data: updatedRequest } = await service
                .from('headcount_increase_requests')
                .select('status')
                .eq('id', headcountRequestId)
                .single()
            expect(updatedRequest?.status).toBe('approved')

            const { data: updatedInvitation } = await service
                .from('invitations')
                .select('max_party_size')
                .eq('id', invitationId)
                .single()
            expect(updatedInvitation?.max_party_size).toBe(
                INITIAL_PARTY_SIZE_LIMIT + REQUESTED_ADDITIONAL_HEADS,
            )
        })

        await test.step('5. Dispatch QR bundle and verify pass label and issued QR token for Guest A', async () => {
            await organizerPage
                .getByRole('tab', { name: 'QR dispatch' })
                .click()

            const rowCheckbox = organizerPage.getByRole('checkbox', {
                name: `Select invitation ${invitationId}`,
            })
            await expect(rowCheckbox).toBeVisible({ timeout: 15_000 })
            await rowCheckbox.click()

            const dispatchPromise = organizerPage.waitForResponse(
                (res) =>
                    res.url().includes('/functions/v1/qr-bundle') &&
                    res.request().method() === 'POST',
            )
            await organizerPage
                .getByRole('button', { name: /Dispatch QR \(1\)/i })
                .click()
            const dispatchRes = await dispatchPromise

            if (process.env.E2E_EMAIL_SINK_ENABLED === 'true') {
                expect(dispatchRes.status()).toBe(200)
                const body = (await dispatchRes.json()) as {
                    dispatched_count?: number
                    invitation_ids?: string[]
                }
                expect(body.dispatched_count).toBeGreaterThanOrEqual(1)
                expect(body.invitation_ids).toContain(invitationId)

                const { data: sentLog } = await service
                    .from('email_logs')
                    .select('status, type')
                    .eq('invitation_id', invitationId)
                    .eq('type', 'qr_bundle_dispatched')
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .single()
                expect(sentLog?.status).toBe('sent')
            } else if (dispatchRes.status() === 200) {
                const body = (await dispatchRes.json()) as {
                    dispatched_count?: number
                }
                expect(body.dispatched_count).toBeGreaterThanOrEqual(1)
            } else {
                // Under local/CI placeholder Resend credentials, qr-bundle returns 500
                // QR_BUNDLE_SEND_FAILED; confirm UI shows error feedback and never fakes success.
                expect(dispatchRes.status()).toBe(500)
                const body = (await dispatchRes.json()) as { code?: string }
                expect(body.code).toBe('QR_BUNDLE_SEND_FAILED')
                await expect(
                    organizerPage.getByText(/Failed to send QR bundle/i),
                ).toBeVisible({ timeout: 10_000 })
                await expect(
                    organizerPage.getByText(/QR bundle dispatched for/i),
                ).toHaveCount(0)

                const { data: failedLog } = await service
                    .from('email_logs')
                    .select('status, type')
                    .eq('invitation_id', invitationId)
                    .eq('type', 'qr_bundle_dispatched')
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .single()
                expect(failedLog?.status).toBe('failed')
            }

            // Verify Guest A's Digital Entry Pass label displays the approved attendee and issued QR token
            await guestPage.goto(`/guest/invitations/${invitationId}`)
            await expect(
                guestPage.getByRole('heading', { name: 'Digital Entry Pass' }),
            ).toBeVisible({ timeout: 15_000 })
            await expect(
                guestPage.getByRole('img', {
                    name: new RegExp(`QR code pass for ${approvedAdditionalName}`),
                }),
            ).toBeVisible()
            await expect
                .poll(async () =>
                    guestPage
                        .locator('[aria-label^="QR code pass"]')
                        .evaluateAll(
                            (nodes, token) =>
                                nodes.some((node) =>
                                    node
                                        .getAttribute('aria-label')
                                        ?.includes(token),
                                ),
                            issuedQrToken,
                        ),
                )
                .toBe(true)
        })

        await test.step('6. Assigned Staff A scans the issued QR token in an independent context', async () => {
            // Move Event A into its active check-in window so Staff A can scan
            const now = Date.now()
            const { error: windowError } = await service
                .from('events')
                .update({
                    rsvp_deadline: new Date(now - 2 * 36e5).toISOString(),
                    starts_at: new Date(now - 36e5).toISOString(),
                    ends_at: new Date(now + 4 * 36e5).toISOString(),
                })
                .eq('id', eventId)
            expect(windowError).toBeNull()

            const staffAId = await createE2EAuthUser(service, {
                email: staffAEmail,
                password: TEST_PASSWORD,
                role: 'staff',
                fullName: staffAName,
            })
            createdUserIds.push(staffAId)

            const { error: assignError } = await service
                .from('checkin_assignments')
                .insert({
                    event_id: eventId,
                    staff_email: staffAEmail,
                    auth_user_id: staffAId,
                    invited_by: SEEDED_USERS.organizer.id,
                    status: 'active',
                })
            expect(assignError).toBeNull()

            const appBaseURL = process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK
            const staffStorageState = await createStorageStateForCredentials(
                'checkin',
                staffAEmail,
                TEST_PASSWORD,
                appBaseURL,
            )
            staffContext = await browser.newContext({
                baseURL: appBaseURL,
                storageState: staffStorageState,
            })
            const staff = new CheckInStaffPage(await staffContext.newPage())

            await staff.gotoScanner()
            await staff.expectAssignedEvent(eventTitle)
            await staff.expectCheckedInCount(0)

            const scanResponse =
                await staff.scanTokenAndWaitForResponse(issuedQrToken)
            expect(scanResponse.status()).toBe(200)
            await staff.expectAcceptedOutcome(approvedAdditionalName)
            await staff.expectCheckedInCount(1)

            // Verify exactly one accepted check-in persisted in DB
            const { data: checkedInAttendees, error: checkedInErr } =
                await service
                    .from('attendees')
                    .select('id, checked_in, checked_in_at')
                    .eq('invitation_id', invitationId)
                    .eq('checked_in', true)
            expect(checkedInErr).toBeNull()
            expect(checkedInAttendees).toHaveLength(1)
            expect(checkedInAttendees![0].id).toBe(approvedAttendeeId)
            expect(checkedInAttendees![0].checked_in_at).toBeTruthy()
        })

        await test.step('7. Organizer A reviews live attendance and audit history across reload', async () => {
            await organizerPage.goto(
                `/organizer/events/${eventId}?tab=attendance`,
            )
            await expect(
                organizerPage.getByTestId('attendance-checked-in-count'),
            ).toHaveText('1', { timeout: 15_000 })
            const attendeeRow = organizerPage
                .locator('tbody tr')
                .filter({ hasText: approvedAdditionalName })
            await expect(attendeeRow).toContainText('Checked in')

            // Reload and confirm persisted attendance count
            await organizerPage.reload()
            await expect(
                organizerPage.getByTestId('attendance-checked-in-count'),
            ).toHaveText('1', { timeout: 15_000 })
            await expect(
                organizerPage
                    .locator('tbody tr')
                    .filter({ hasText: approvedAdditionalName }),
            ).toContainText('Checked in')

            // Open Activity tab and confirm audit history identifies actor, event, and actions
            await organizerPage.getByRole('tab', { name: 'Activity' }).click()
            await expect(
                organizerPage.getByText('attendee.approved').first(),
            ).toBeVisible({ timeout: 15_000 })
            await expect(
                organizerPage.getByText('headcount_request.approved').first(),
            ).toBeVisible()
            await expect(
                organizerPage.getByText('checkin.attendee_scanned').first(),
            ).toBeVisible()

            const { data: auditRows, error: auditErr } = await service
                .from('audit_log_entries')
                .select('actor_type, action, event_id')
                .eq('event_id', eventId)
            expect(auditErr).toBeNull()
            const actions = (auditRows ?? []).map((row) => row.action)
            expect(actions).toContain('attendee.approved')
            expect(actions).toContain('headcount_request.approved')
            expect(actions).toContain('checkin.attendee_scanned')
            expect(
                auditRows!.some(
                    (row) =>
                        row.action === 'attendee.approved' &&
                        row.actor_type === 'organizer',
                ),
            ).toBe(true)
            expect(
                auditRows!.some(
                    (row) =>
                        row.action === 'checkin.attendee_scanned' &&
                        row.actor_type === 'check_in_staff',
                ),
            ).toBe(true)
        })
    } finally {
        await staffContext?.close()
        if (mailpitCheckpoint) {
            await mailpit
                .deleteMessagesAfter({
                    recipient: guestAEmail,
                    after: mailpitCheckpoint,
                })
                .catch(() => undefined)
        }
        if (eventId) {
            await cleanupEventById(service, eventId)
        } else {
            await cleanupEventBySlug(service, eventSlug)
        }
        await cleanupAuthUsers(service, createdUserIds)
    }
})

test('organizer validation: expired/missing session 401 & redirect, Organizer B RLS denial, and error feedback (#215)', async ({
    browser,
    organizerPage,
}) => {
    test.setTimeout(120_000)

    const service = createServiceClient()
    const { supabaseURL, anonKey } = getSupabaseConfig()
    const appBaseURL = process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK
    const runTag = randomUUID().slice(0, 8)
    const now = Date.now()

    const createdUserIds: string[] = []
    const eventAId = randomUUID()
    const eventBId = randomUUID()
    const invitationAId = randomUUID()
    const pendingAttendeeName = `Pending RLS Attendee ${runTag}`
    let pendingAttendeeId = ''

    let unauthContext: BrowserContext | null = null
    let orgBContext: BrowserContext | null = null

    try {
        // Seed isolated Guest A and Organizer B
        const guestAAuthId = await createE2EAuthUser(service, {
            email: `e2e-rls-guest-${runTag}@example.com`,
            password: TEST_PASSWORD,
            role: 'guest',
            fullName: `E2E RLS Guest ${runTag}`,
        })
        createdUserIds.push(guestAAuthId)

        const { data: guestRow, error: guestErr } = await service
            .from('guests')
            .select('id')
            .eq('auth_user_id', guestAAuthId)
            .single()
        expect(guestErr).toBeNull()

        const orgBEmail = `e2e-org-b-${runTag}@example.com`
        const orgBId = await createE2EAuthUser(service, {
            email: orgBEmail,
            password: TEST_PASSWORD,
            role: 'organizer',
            fullName: `E2E Organizer B ${runTag}`,
        })
        createdUserIds.push(orgBId)

        const { error: orgBProfileErr } = await service
            .from('organizer_profiles')
            .upsert({
                id: orgBId,
                email: orgBEmail,
                full_name: `E2E Organizer B ${runTag}`,
                status: 'active',
            })
        expect(orgBProfileErr).toBeNull()

        // Seed Event A (owned by Organizer A) and Event B (owned by Organizer B)
        const eventATitle = `E2E Protected Event A ${runTag}`
        const { error: eventsErr } = await service.from('events').insert([
            {
                id: eventAId,
                organizer_id: SEEDED_USERS.organizer.id,
                title: eventATitle,
                slug: `e2e-protected-a-${runTag}`,
                description: 'Owned by Organizer A',
                starts_at: new Date(now + 7 * 864e5).toISOString(),
                ends_at: new Date(now + 7 * 864e5 + 4 * 36e5).toISOString(),
                rsvp_deadline: new Date(now + 5 * 864e5).toISOString(),
                capacity: 50,
                visibility_mode: 'invite_only',
                status: 'published',
            },
            {
                id: eventBId,
                organizer_id: orgBId,
                title: `E2E Private Event B ${runTag}`,
                slug: `e2e-private-b-${runTag}`,
                description: 'Owned by Organizer B',
                starts_at: new Date(now + 7 * 864e5).toISOString(),
                ends_at: new Date(now + 7 * 864e5 + 4 * 36e5).toISOString(),
                rsvp_deadline: new Date(now + 5 * 864e5).toISOString(),
                capacity: 50,
                visibility_mode: 'invite_only',
                status: 'published',
            },
        ])
        expect(eventsErr).toBeNull()

        const { error: invErr } = await service.from('invitations').insert({
            id: invitationAId,
            event_id: eventAId,
            guest_id: guestRow!.id,
            status: 'accepted',
            max_party_size: 3,
        })
        expect(invErr).toBeNull()

        const { data: attendeeRow, error: attErr } = await service
            .from('attendees')
            .insert({
                invitation_id: invitationAId,
                full_name: pendingAttendeeName,
                status: 'pending',
                is_primary: false,
            })
            .select('id')
            .single()
        expect(attErr).toBeNull()
        pendingAttendeeId = attendeeRow!.id as string

        await test.step('Missing/expired session returns 401 and UI redirects to sign-in', async () => {
            unauthContext = await browser.newContext({ baseURL: appBaseURL })
            const expiredHeaders = {
                apikey: anonKey,
                Authorization: `Bearer ${EXPIRED_AUTH_JWT}`,
                'Content-Type': 'application/json',
            }

            const decisionRes = await postEdgeFunctionWithRetry(
                unauthContext,
                new URL(
                    `/functions/v1/attendees/${pendingAttendeeId}/decision`,
                    supabaseURL,
                ).toString(),
                expiredHeaders,
                { decision: 'approve', override_capacity: false },
            )
            expect(decisionRes.status()).toBe(401)

            const qrRes = await postEdgeFunctionWithRetry(
                unauthContext,
                new URL('/functions/v1/qr-bundle', supabaseURL).toString(),
                expiredHeaders,
                { invitation_id: invitationAId },
            )
            expect(qrRes.status()).toBe(401)

            // Unauthenticated navigation to /organizer redirects to sign-in
            const page = await unauthContext.newPage()
            await page.goto('/organizer')
            await expect(page).toHaveURL(/\/(\?.*)?$/, { timeout: 15_000 })
            await expect(
                page.getByRole('button', { name: 'Create event' }),
            ).toHaveCount(0)
        })

        await test.step('Organizer B cannot read or mutate Event A, attendee decisions, or QR dispatch (real RLS)', async () => {
            const orgBSession = await signInWithPassword(
                orgBEmail,
                TEST_PASSWORD,
                'Organizer B',
            )
            const orgBHeaders = buildAuthHeaders(orgBSession.access_token)
            const orgBStorageState = await createStorageStateForCredentials(
                'organizer',
                orgBEmail,
                TEST_PASSWORD,
                appBaseURL,
            )
            orgBContext = await browser.newContext({
                baseURL: appBaseURL,
                storageState: orgBStorageState,
            })

            // 1. Cross-owner event read returns empty set
            const eventReadUrl = new URL('/rest/v1/events', supabaseURL)
            eventReadUrl.searchParams.set('id', `eq.${eventAId}`)
            eventReadUrl.searchParams.set('select', 'id,title')
            const eventReadRes = await orgBContext.request.get(
                eventReadUrl.toString(),
                { headers: orgBHeaders },
            )
            expect(eventReadRes.ok()).toBe(true)
            expect(await eventReadRes.json()).toEqual([])

            // 2. Cross-owner event mutation affects 0 rows
            const eventPatchUrl = new URL('/rest/v1/events', supabaseURL)
            eventPatchUrl.searchParams.set('id', `eq.${eventAId}`)
            const eventPatchRes = await orgBContext.request.patch(
                eventPatchUrl.toString(),
                {
                    headers: {
                        ...orgBHeaders,
                        Prefer: 'return=representation',
                    },
                    data: { title: 'Hijacked by Organizer B' },
                },
            )
            expect([200, 204, 403]).toContain(eventPatchRes.status())
            const { data: eventAAfter } = await service
                .from('events')
                .select('title')
                .eq('id', eventAId)
                .single()
            expect(eventAAfter?.title).toBe(eventATitle)

            // 3. Cross-owner attendee read returns empty set
            const attReadUrl = new URL('/rest/v1/attendees', supabaseURL)
            attReadUrl.searchParams.set('invitation_id', `eq.${invitationAId}`)
            attReadUrl.searchParams.set('select', 'id,full_name')
            const attReadRes = await orgBContext.request.get(
                attReadUrl.toString(),
                { headers: orgBHeaders },
            )
            expect(attReadRes.ok()).toBe(true)
            expect(await attReadRes.json()).toEqual([])

            // 4. Cross-owner attendee decision returns 403 and leaves status pending
            const decisionRes = await postEdgeFunctionWithRetry(
                orgBContext,
                new URL(
                    `/functions/v1/attendees/${pendingAttendeeId}/decision`,
                    supabaseURL,
                ).toString(),
                orgBHeaders,
                { decision: 'approve', override_capacity: false },
            )
            expect(decisionRes.status()).toBe(403)
            const { data: attAfter } = await service
                .from('attendees')
                .select('status')
                .eq('id', pendingAttendeeId)
                .single()
            expect(attAfter?.status).toBe('pending')

            // 5. Cross-owner QR dispatch returns 403
            const qrRes = await postEdgeFunctionWithRetry(
                orgBContext,
                new URL('/functions/v1/qr-bundle', supabaseURL).toString(),
                orgBHeaders,
                { invitation_id: invitationAId },
            )
            expect(qrRes.status()).toBe(403)

            // 6. Organizer B UI navigation to Event A leaks no Event A data
            const orgBPage = await orgBContext.newPage()
            await orgBPage.goto(`/organizer/events/${eventAId}`)
            await expect(
                orgBPage.getByText('Event not found'),
            ).toBeVisible({ timeout: 15_000 })
            await expect(orgBPage.getByText(eventATitle)).toHaveCount(0)
        })

        await test.step('Failed decisions and QR dispatch show actionable error feedback without faking completion', async () => {
            await organizerPage.goto(
                `/organizer/events/${eventAId}?tab=approvals`,
            )
            await expect(
                organizerPage.getByText(pendingAttendeeName),
            ).toBeVisible({ timeout: 15_000 })

            // Simulate a server error on attendee decision
            await organizerPage.route(
                `**/functions/v1/attendees/${pendingAttendeeId}/decision`,
                (route) =>
                    route.fulfill({
                        status: 500,
                        contentType: 'application/json',
                        body: JSON.stringify({
                            code: 'DECISION_FAILED',
                            message: 'Unable to save attendee decision.',
                        }),
                    }),
            )

            const attendeeCard = organizerPage
                .locator('[data-slot="card"].border-border\\/80')
                .filter({ hasText: pendingAttendeeName })
            await attendeeCard.getByRole('button', { name: 'Approve' }).click()

            await expect(
                organizerPage.getByText(/Unable to save attendee decision/i),
            ).toBeVisible({ timeout: 10_000 })
            await expect(
                organizerPage.getByText('Attendee decision saved'),
            ).toHaveCount(0)
            await expect(attendeeCard).toContainText('pending')

            // Simulate a server error on QR bundle dispatch
            await organizerPage.route('**/functions/v1/qr-bundle', (route) =>
                route.fulfill({
                    status: 500,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        code: 'QR_BUNDLE_SEND_FAILED',
                        message: 'QR dispatch temporarily unavailable.',
                    }),
                }),
            )

            await organizerPage
                .getByRole('tab', { name: 'QR dispatch' })
                .click()
            await organizerPage
                .getByRole('checkbox', {
                    name: `Select invitation ${invitationAId}`,
                })
                .click()
            await organizerPage
                .getByRole('button', { name: /Dispatch QR \(1\)/i })
                .click()

            await expect(
                organizerPage.getByText(
                    /QR dispatch temporarily unavailable/i,
                ),
            ).toBeVisible({ timeout: 10_000 })
            await expect(
                organizerPage.getByText(/QR bundle dispatched for/i),
            ).toHaveCount(0)
        })
    } finally {
        await unauthContext?.close()
        await orgBContext?.close()
        await cleanupEventById(service, eventAId)
        await cleanupEventById(service, eventBId)
        await cleanupAuthUsers(service, createdUserIds)
    }
})
})

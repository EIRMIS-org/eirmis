import { execSync } from 'node:child_process'
import { randomUUID, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Browser, Page } from '@playwright/test'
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

const TEST_PASSWORD = 'password123'
const EXPIRED_AUTH_JWT =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI0NDQ0NDQ0NC00NDQ0LTQ0NDQtNDQ0NC00NDQ0NDQ0NDQ0NDQiLCJleHAiOjF9.invalid-signature'

interface LocalEnv {
    url: string
    anonKey: string
    serviceRoleKey: string
    qrSigningSecret: string
}

interface QrTokenClaims {
    attendee_id: string
    event_id: string
    invitation_id: string
    iat: number
    exp: number
}

interface CheckInFixture {
    eventA: { id: string; title: string }
    eventB: { id: string; title: string }
    organizerB: { id: string; email: string }
    staffA: { id: string; email: string; assignmentId: string }
    staffB: { id: string; email: string }
    revokedStaff: { id: string; email: string; assignmentId: string }
    attendeeA: {
        id: string
        invitationId: string
        guestId: string
        fullName: string
        qrToken: string
    }
    attendeeA2: {
        id: string
        invitationId: string
        guestId: string
        fullName: string
        qrToken: string
    }
    attendeeB: {
        id: string
        invitationId: string
        guestId: string
        fullName: string
        qrToken: string
    }
    tokens: {
        malformed: string
        tampered: string
        expired: string
        unknownSigned: string
    }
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

function readLocalQrSigningSecret(): string {
    if (process.env.QR_SIGNING_SECRET?.trim()) {
        return process.env.QR_SIGNING_SECRET.trim()
    }
    try {
        const envFile = readFileSync(
            resolve(process.cwd(), 'supabase/functions/.env'),
            'utf8',
        )
        const parsed = parseKeyValueLines(envFile)
        if (parsed.QR_SIGNING_SECRET?.trim()) {
            return parsed.QR_SIGNING_SECRET.trim()
        }
    } catch {
        // Fall through to validation error below.
    }
    throw new Error(
        'Missing QR_SIGNING_SECRET. Set QR_SIGNING_SECRET or define it in supabase/functions/.env.',
    )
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
                timeout: 30_000,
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
        statusVars.SECRET_KEY ??
        ''

    if (!serviceRoleKey) {
        throw new Error(
            'Missing local Supabase SERVICE_ROLE_KEY. Run `supabase start` first.',
        )
    }

    cachedEnv = {
        url: supabaseURL.origin,
        anonKey,
        serviceRoleKey,
        qrSigningSecret: readLocalQrSigningSecret(),
    }
    return cachedEnv
}

function createServiceClient(): SupabaseClient {
    const { url, serviceRoleKey } = getLocalEnv()
    return createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
    })
}

const textEncoder = new TextEncoder()

function encodeBase64Url(bytes: Uint8Array): string {
    return Buffer.from(bytes)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
}

async function signQrToken(
    claims: Omit<QrTokenClaims, 'iat' | 'exp'>,
    secret: string,
    options: { now?: Date; expiresInSeconds?: number } = {},
): Promise<string> {
    const now = Math.floor((options.now ?? new Date()).getTime() / 1000)
    const expiresInSeconds = options.expiresInSeconds ?? 60 * 60 * 24
    const header = encodeBase64Url(
        textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
    )
    const payload = encodeBase64Url(
        textEncoder.encode(
            JSON.stringify({
                ...claims,
                iat: now,
                exp: now + expiresInSeconds,
            }),
        ),
    )
    const unsigned = `${header}.${payload}`
    const key = await webcrypto.subtle.importKey(
        'raw',
        textEncoder.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    )
    const sig = await webcrypto.subtle.sign(
        'HMAC',
        key,
        textEncoder.encode(unsigned),
    )
    return `${unsigned}.${encodeBase64Url(new Uint8Array(sig))}`
}

function tamperToken(token: string): string {
    const [header, payload, signature] = token.split('.')
    const decoded = JSON.parse(
        Buffer.from(
            payload.replace(/-/g, '+').replace(/_/g, '/'),
            'base64',
        ).toString('utf8'),
    ) as QrTokenClaims
    const mutatedPayload = encodeBase64Url(
        textEncoder.encode(
            JSON.stringify({ ...decoded, attendee_id: randomUUID() }),
        ),
    )
    return `${header}.${mutatedPayload}.${signature}`
}

async function createAuthUser(
    service: SupabaseClient,
    email: string,
    role: string,
    fullName: string,
): Promise<string> {
    const { data, error } = await service.auth.admin.createUser({
        email,
        password: TEST_PASSWORD,
        email_confirm: true,
        user_metadata: { role, full_name: fullName },
    })
    if (error || !data.user) {
        throw new Error(
            `Failed to create auth user ${email}: ${error?.message ?? 'missing user'}`,
        )
    }
    return data.user.id
}

async function setupCheckInFixture(
    service: SupabaseClient,
): Promise<CheckInFixture> {
    const { qrSigningSecret } = getLocalEnv()
    const tag = randomUUID().slice(0, 8)
    const now = Date.now()
    const startsAt = new Date(now - 60 * 60 * 1000).toISOString()
    const endsAt = new Date(now + 4 * 60 * 60 * 1000).toISOString()
    const rsvpDeadline = new Date(now - 2 * 60 * 60 * 1000).toISOString()
    // Seed events with future RSVP deadline first so accepted invitations pass the RSVP-deadline trigger,
    // then advance the event window to active check-in time.
    const initialRsvpDeadline = new Date(now + 60 * 60 * 1000).toISOString()
    const initialStartsAt = new Date(now + 2 * 60 * 60 * 1000).toISOString()
    const initialEndsAt = new Date(now + 6 * 60 * 60 * 1000).toISOString()

    // 1. Create isolated users: Organizer B, Staff A, Staff B (unassigned), Revoked Staff
    const organizerBEmail = `e2e-org-b-${tag}@example.com`
    const staffAEmail = `e2e-staff-a-${tag}@example.com`
    const staffBEmail = `e2e-staff-b-${tag}@example.com`
    const revokedStaffEmail = `e2e-staff-revoked-${tag}@example.com`

    const [organizerBId, staffAId, staffBId, revokedStaffId] =
        await Promise.all([
            createAuthUser(
                service,
                organizerBEmail,
                'organizer',
                `E2E Organizer B ${tag}`,
            ),
            createAuthUser(
                service,
                staffAEmail,
                'staff',
                `E2E Staff A ${tag}`,
            ),
            createAuthUser(
                service,
                staffBEmail,
                'staff',
                `E2E Staff B ${tag}`,
            ),
            createAuthUser(
                service,
                revokedStaffEmail,
                'staff',
                `E2E Revoked Staff ${tag}`,
            ),
        ])

    const { error: orgBErr } = await service
        .from('organizer_profiles')
        .upsert({
            id: organizerBId,
            email: organizerBEmail,
            full_name: `E2E Organizer B ${tag}`,
            status: 'active',
        })
    if (orgBErr) {
        throw new Error(`Failed creating Organizer B profile: ${orgBErr.message}`)
    }

    // 2. Create Event A (Organizer A, active window) & Event B (Organizer B, active window)
    const eventAId = randomUUID()
    const eventBId = randomUUID()
    const eventATitle = `E2E Check-in Event A ${tag}`
    const eventBTitle = `E2E Private Event B ${tag}`

    const { error: eventsErr } = await service.from('events').insert([
        {
            id: eventAId,
            organizer_id: SEEDED_USERS.organizer.id,
            title: eventATitle,
            slug: `e2e-checkin-event-a-${tag}`,
            description: 'Isolated Event A for Check-in Staff E2E suite.',
            starts_at: initialStartsAt,
            ends_at: initialEndsAt,
            rsvp_deadline: initialRsvpDeadline,
            capacity: 50,
            visibility_mode: 'invite_only',
            status: 'published',
        },
        {
            id: eventBId,
            organizer_id: organizerBId,
            title: eventBTitle,
            slug: `e2e-checkin-event-b-${tag}`,
            description: 'Isolated Event B owned by another organizer.',
            starts_at: initialStartsAt,
            ends_at: initialEndsAt,
            rsvp_deadline: initialRsvpDeadline,
            capacity: 50,
            visibility_mode: 'invite_only',
            status: 'published',
        },
    ])
    if (eventsErr) {
        throw new Error(`Failed creating E2E events: ${eventsErr.message}`)
    }

    // 3. Create Guests + Accepted Invitations + Approved Attendees with real HMAC QR tokens
    const guestAId = randomUUID()
    const guestA2Id = randomUUID()
    const guestBId = randomUUID()
    const attendeeAName = `Elena Reyes ${tag}`
    const attendeeA2Name = `Marco Lim ${tag}`
    const attendeeBName = `Secret Event B Guest ${tag}`

    const { error: guestsErr } = await service.from('guests').insert([
        {
            id: guestAId,
            email: `e2e-guest-a-${tag}@example.com`,
            full_name: attendeeAName,
            auth_user_id: null,
        },
        {
            id: guestA2Id,
            email: `e2e-guest-a2-${tag}@example.com`,
            full_name: attendeeA2Name,
            auth_user_id: null,
        },
        {
            id: guestBId,
            email: `e2e-guest-b-${tag}@example.com`,
            full_name: attendeeBName,
            auth_user_id: null,
        },
    ])
    if (guestsErr) {
        throw new Error(`Failed creating E2E guests: ${guestsErr.message}`)
    }

    const invitationAId = randomUUID()
    const invitationA2Id = randomUUID()
    const invitationBId = randomUUID()

    const { error: invErr } = await service.from('invitations').insert([
        {
            id: invitationAId,
            event_id: eventAId,
            guest_id: guestAId,
            status: 'accepted',
            max_party_size: 2,
        },
        {
            id: invitationA2Id,
            event_id: eventAId,
            guest_id: guestA2Id,
            status: 'accepted',
            max_party_size: 2,
        },
        {
            id: invitationBId,
            event_id: eventBId,
            guest_id: guestBId,
            status: 'accepted',
            max_party_size: 2,
        },
    ])
    if (invErr) {
        throw new Error(`Failed creating E2E invitations: ${invErr.message}`)
    }

    // Move Event A and Event B into their active check-in window (now - 1h .. now + 4h)
    const { error: windowErr } = await service
        .from('events')
        .update({
            rsvp_deadline: rsvpDeadline,
            starts_at: startsAt,
            ends_at: endsAt,
        })
        .in('id', [eventAId, eventBId])
    if (windowErr) {
        throw new Error(
            `Failed moving E2E events into active check-in window: ${windowErr.message}`,
        )
    }

    // Fetch trigger-created primary attendees for each accepted invitation
    const { data: primaryAttendees, error: fetchAttErr } = await service
        .from('attendees')
        .select('id, invitation_id')
        .in('invitation_id', [invitationAId, invitationA2Id, invitationBId])
        .eq('is_primary', true)
    if (fetchAttErr || !primaryAttendees || primaryAttendees.length !== 3) {
        throw new Error(
            `Expected 3 trigger-created primary attendees, got ${primaryAttendees?.length ?? 0}: ${fetchAttErr?.message ?? ''}`,
        )
    }

    const attendeeAId = primaryAttendees.find(
        (row) => row.invitation_id === invitationAId,
    )!.id
    const attendeeA2Id = primaryAttendees.find(
        (row) => row.invitation_id === invitationA2Id,
    )!.id
    const attendeeBId = primaryAttendees.find(
        (row) => row.invitation_id === invitationBId,
    )!.id

    const [qrTokenA, qrTokenA2, qrTokenB, expiredToken, unknownSignedToken] =
        await Promise.all([
            signQrToken(
                {
                    attendee_id: attendeeAId,
                    event_id: eventAId,
                    invitation_id: invitationAId,
                },
                qrSigningSecret,
            ),
            signQrToken(
                {
                    attendee_id: attendeeA2Id,
                    event_id: eventAId,
                    invitation_id: invitationA2Id,
                },
                qrSigningSecret,
            ),
            signQrToken(
                {
                    attendee_id: attendeeBId,
                    event_id: eventBId,
                    invitation_id: invitationBId,
                },
                qrSigningSecret,
            ),
            signQrToken(
                {
                    attendee_id: attendeeAId,
                    event_id: eventAId,
                    invitation_id: invitationAId,
                },
                qrSigningSecret,
                {
                    now: new Date(now - 2 * 60 * 60 * 1000),
                    expiresInSeconds: 60 * 30,
                },
            ),
            signQrToken(
                {
                    attendee_id: randomUUID(),
                    event_id: eventAId,
                    invitation_id: invitationAId,
                },
                qrSigningSecret,
            ),
        ])

    for (const update of [
        { id: attendeeAId, qr_token: qrTokenA },
        { id: attendeeA2Id, qr_token: qrTokenA2 },
        { id: attendeeBId, qr_token: qrTokenB },
    ]) {
        const { error: tokErr } = await service
            .from('attendees')
            .update({
                status: 'approved',
                qr_token: update.qr_token,
                checked_in: false,
                checked_in_at: null,
                checked_in_by: null,
            })
            .eq('id', update.id)
        if (tokErr) {
            throw new Error(
                `Failed attaching QR token to attendee ${update.id}: ${tokErr.message}`,
            )
        }
    }

    // 4. Create Check-in Assignments: Staff A (active on Event A), Revoked Staff (revoked on Event A)
    const staffAAssignmentId = randomUUID()
    const revokedAssignmentId = randomUUID()

    const { error: assignErr } = await service
        .from('checkin_assignments')
        .insert([
            {
                id: staffAAssignmentId,
                event_id: eventAId,
                staff_email: staffAEmail,
                auth_user_id: staffAId,
                invited_by: SEEDED_USERS.organizer.id,
                status: 'active',
            },
            {
                id: revokedAssignmentId,
                event_id: eventAId,
                staff_email: revokedStaffEmail,
                auth_user_id: revokedStaffId,
                invited_by: SEEDED_USERS.organizer.id,
                status: 'revoked',
            },
        ])
    if (assignErr) {
        throw new Error(
            `Failed creating check-in assignments: ${assignErr.message}`,
        )
    }

    return {
        eventA: { id: eventAId, title: eventATitle },
        eventB: { id: eventBId, title: eventBTitle },
        organizerB: { id: organizerBId, email: organizerBEmail },
        staffA: {
            id: staffAId,
            email: staffAEmail,
            assignmentId: staffAAssignmentId,
        },
        staffB: { id: staffBId, email: staffBEmail },
        revokedStaff: {
            id: revokedStaffId,
            email: revokedStaffEmail,
            assignmentId: revokedAssignmentId,
        },
        attendeeA: {
            id: attendeeAId,
            invitationId: invitationAId,
            guestId: guestAId,
            fullName: attendeeAName,
            qrToken: qrTokenA,
        },
        attendeeA2: {
            id: attendeeA2Id,
            invitationId: invitationA2Id,
            guestId: guestA2Id,
            fullName: attendeeA2Name,
            qrToken: qrTokenA2,
        },
        attendeeB: {
            id: attendeeBId,
            invitationId: invitationBId,
            guestId: guestBId,
            fullName: attendeeBName,
            qrToken: qrTokenB,
        },
        tokens: {
            malformed: 'not-a-valid-jwt-token',
            tampered: tamperToken(qrTokenA),
            expired: expiredToken,
            unknownSigned: unknownSignedToken,
        },
    }
}

async function cleanupCheckInFixture(
    service: SupabaseClient,
    fixture: CheckInFixture | null,
): Promise<void> {
    if (!fixture) return

    const attendeeIds = [
        fixture.attendeeA.id,
        fixture.attendeeA2.id,
        fixture.attendeeB.id,
    ]
    const invitationIds = [
        fixture.attendeeA.invitationId,
        fixture.attendeeA2.invitationId,
        fixture.attendeeB.invitationId,
    ]
    const guestIds = [
        fixture.attendeeA.guestId,
        fixture.attendeeA2.guestId,
        fixture.attendeeB.guestId,
    ]
    const eventIds = [fixture.eventA.id, fixture.eventB.id]
    const userIds = [
        fixture.staffA.id,
        fixture.staffB.id,
        fixture.revokedStaff.id,
        fixture.organizerB.id,
    ]

    await service
        .from('audit_log_entries')
        .delete()
        .in('entity_id', [...attendeeIds, ...eventIds])
    await service.from('checkin_assignments').delete().in('event_id', eventIds)
    await service.from('attendees').delete().in('id', attendeeIds)
    await service.from('invitations').delete().in('id', invitationIds)
    await service.from('events').delete().in('id', eventIds)
    await service.from('guests').delete().in('id', guestIds)
    await service
        .from('organizer_profiles')
        .delete()
        .eq('id', fixture.organizerB.id)

    for (const userId of userIds) {
        await service.auth.admin.deleteUser(userId)
    }
}

async function withStaffPage(
    browser: Browser,
    email: string,
    run: (page: Page) => Promise<void>,
): Promise<void> {
    const storageState = await createStorageStateForCredentials(
        'checkin',
        email,
        TEST_PASSWORD,
    )
    const context = await browser.newContext({
        baseURL: process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
        storageState,
    })
    try {
        await run(await context.newPage())
    } finally {
        await context.close()
    }
}

async function postScanDirect(
    accessToken: string | undefined,
    body: { qr_token: string; event_id?: string },
): Promise<{ status: number; body: Record<string, unknown> }> {
    const { url, anonKey } = getLocalEnv()
    const headers: Record<string, string> = {
        apikey: anonKey,
        'Content-Type': 'application/json',
    }
    if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`
    }
    const response = await fetch(`${url}/functions/v1/checkin/scan`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    })
    const parsed = (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
    >
    return { status: response.status, body: parsed }
}

async function expectSignInPromptVisible(page: Page): Promise<void> {
    await expect(page).toHaveURL(/\/$/)
    await expect(
        page.getByRole('button', { name: /Continue with Google/i }),
    ).toBeVisible()
    await expect(
        page.getByRole('tablist', { name: 'Email sign-in method' }),
    ).toBeVisible()
}

test.describe('Check-in Staff E2E suite (#218)', () => {
    test.setTimeout(90_000)

    test('assigned-event scan, duplicate re-entry, invalid tokens, and reload agreement with Organizer view', async ({
        browser,
        organizerPage,
    }) => {
        const service = createServiceClient()
        let fixture: CheckInFixture | null = null

        try {
            fixture = await setupCheckInFixture(service)

            // Independent Organizer context observes Event A attendance (starts at N = 0)
            await organizerPage.goto(
                `/organizer/events/${fixture.eventA.id}?tab=attendance`,
            )
            const organizerCount = organizerPage.getByTestId(
                'attendance-checked-in-count',
            )
            await expect(organizerCount).toHaveText('0', { timeout: 15_000 })
            const attendeeARow = organizerPage.locator('tr', {
                hasText: fixture.attendeeA.fullName,
            })
            await expect(attendeeARow).toContainText('Not checked in')

            await withStaffPage(
                browser,
                fixture.staffA.email,
                async (staffPage) => {
                    const scanner = new CheckInStaffPage(staffPage)

                    // Step 1: Staff A opens assigned-event scanner; scoped event read returns 200
                    const eventReadPromise = staffPage.waitForResponse(
                        (res) =>
                            res.url().includes('/rest/v1/events') &&
                            res.request().method() === 'GET' &&
                            res.status() === 200,
                    )
                    await scanner.gotoScanner()
                    const eventReadRes = await eventReadPromise
                    expect(eventReadRes.status()).toBe(200)
                    await scanner.expectAssignedEvent(fixture!.eventA.title)
                    await scanner.expectCheckedInCount(0)

                    // Step 2: Scan valid Event A attendee token -> 200 accepted, N -> N+1
                    const acceptedResponse =
                        await scanner.scanTokenAndWaitForResponse(
                            fixture!.attendeeA.qrToken,
                        )
                    expect(acceptedResponse.status()).toBe(200)
                    const acceptedJson = (await acceptedResponse.json()) as {
                        result: string
                        attendee: {
                            id: string
                            checked_in: boolean
                            checked_in_at: string
                            checked_in_by: string
                        }
                        checked_in_at: string
                    }
                    expect(acceptedJson.result).toBe('accepted')
                    expect(acceptedJson.attendee.id).toBe(fixture!.attendeeA.id)
                    expect(acceptedJson.attendee.checked_in).toBe(true)
                    expect(acceptedJson.attendee.checked_in_by).toBe(
                        fixture!.staffA.id,
                    )
                    expect(acceptedJson.checked_in_at).toBeTruthy()
                    const originalCheckedInAt = acceptedJson.checked_in_at

                    await scanner.expectAcceptedOutcome(
                        fixture!.attendeeA.fullName,
                    )
                    await scanner.expectCheckedInCount(1)

                    // Verify persisted DB state after accepted scan
                    const { data: dbAfterAccept } = await service
                        .from('attendees')
                        .select('checked_in, checked_in_at, checked_in_by')
                        .eq('id', fixture!.attendeeA.id)
                        .single()
                    expect(dbAfterAccept?.checked_in).toBe(true)
                    expect(dbAfterAccept?.checked_in_by).toBe(
                        fixture!.staffA.id,
                    )
                    expect(dbAfterAccept?.checked_in_at).toBeTruthy()
                    const persistedTimestamp = dbAfterAccept!.checked_in_at

                    // Step 3: Scan the same token again -> 200 already_checked_in, amber warning with original time, count stays N+1
                    const duplicateResponse =
                        await scanner.scanTokenAndWaitForResponse(
                            fixture!.attendeeA.qrToken,
                        )
                    expect(duplicateResponse.status()).toBe(200)
                    const duplicateJson = (await duplicateResponse.json()) as {
                        result: string
                        checked_in_at: string
                        attendee: {
                            checked_in: boolean
                            checked_in_at: string
                            checked_in_by: string
                        }
                    }
                    expect(duplicateJson.result).toBe('already_checked_in')
                    expect(duplicateJson.checked_in_at).toBe(
                        originalCheckedInAt,
                    )
                    expect(duplicateJson.attendee.checked_in_by).toBe(
                        fixture!.staffA.id,
                    )

                    await scanner.expectAlreadyCheckedInOutcome(
                        fixture!.attendeeA.fullName,
                    )
                    await scanner.expectCheckedInCount(1)

                    // Verify original metadata was NOT overwritten in DB
                    const { data: dbAfterDuplicate } = await service
                        .from('attendees')
                        .select('checked_in, checked_in_at, checked_in_by')
                        .eq('id', fixture!.attendeeA.id)
                        .single()
                    expect(dbAfterDuplicate?.checked_in_at).toBe(
                        persistedTimestamp,
                    )
                    expect(dbAfterDuplicate?.checked_in_by).toBe(
                        fixture!.staffA.id,
                    )

                    // Step 4: Malformed, tampered, expired (422) and unknown signed (200 invalid_token, attendee: null)
                    for (const [label, invalidToken] of [
                        ['malformed', fixture!.tokens.malformed],
                        ['tampered', fixture!.tokens.tampered],
                        ['expired', fixture!.tokens.expired],
                    ] as const) {
                        const res =
                            await scanner.scanTokenAndWaitForResponse(
                                invalidToken,
                            )
                        expect(
                            res.status(),
                            `${label} token must return 422`,
                        ).toBe(422)
                        const bodyText = await res.text()
                        expect(bodyText).not.toContain(
                            fixture!.attendeeA.fullName,
                        )
                        expect(bodyText).not.toContain(
                            fixture!.attendeeB.fullName,
                        )
                        await scanner.expectInvalidTokenOutcome()
                        await scanner.expectCheckedInCount(1)
                    }

                    const unknownRes =
                        await scanner.scanTokenAndWaitForResponse(
                            fixture!.tokens.unknownSigned,
                        )
                    expect(unknownRes.status()).toBe(200)
                    const unknownJson = (await unknownRes.json()) as {
                        result: string
                        attendee: unknown
                    }
                    expect(unknownJson.result).toBe('invalid_token')
                    expect(unknownJson.attendee).toBeNull()
                    await scanner.expectInvalidTokenOutcome()
                    await scanner.expectCheckedInCount(1)

                    // Step 6: Reload scanner and Organizer attendance view -> persisted attendance agrees
                    await staffPage.reload()
                    await scanner.expectAssignedEvent(fixture!.eventA.title)
                    await scanner.expectCheckedInCount(1)
                },
            )

            await organizerPage.reload()
            await expect(organizerCount).toHaveText('1', { timeout: 15_000 })
            await expect(attendeeARow).toContainText('Checked in')

            // Confirm exactly one accepted check-in and preserved metadata in DB
            const { data: finalAttendees } = await service
                .from('attendees')
                .select('id, checked_in, checked_in_by')
                .in('id', [fixture.attendeeA.id, fixture.attendeeA2.id])
            const checkedInRows = (finalAttendees ?? []).filter(
                (row) => row.checked_in,
            )
            expect(checkedInRows).toHaveLength(1)
            expect(checkedInRows[0]?.id).toBe(fixture.attendeeA.id)
            expect(checkedInRows[0]?.checked_in_by).toBe(fixture.staffA.id)
        } finally {
            await cleanupCheckInFixture(service, fixture)
        }
    })

    test('scoped attendee search, Event B rejection, unassigned staff, and assignment revocation', async ({
        browser,
    }) => {
        const service = createServiceClient()
        let fixture: CheckInFixture | null = null

        try {
            fixture = await setupCheckInFixture(service)
            const { url, anonKey } = getLocalEnv()

            // Verify scoped GET /rest/v1/attendees for Staff A returns Event A attendees only, never Event B
            const staffASession = await signInWithPassword(
                fixture.staffA.email,
                TEST_PASSWORD,
                'Staff A',
            )
            const restAttendeesRes = await fetch(
                `${url}/rest/v1/attendees?select=id,full_name,invitation_id`,
                {
                    headers: {
                        apikey: anonKey,
                        Authorization: `Bearer ${staffASession.access_token}`,
                    },
                },
            )
            expect(restAttendeesRes.status).toBe(200)
            const restAttendees = (await restAttendeesRes.json()) as Array<{
                id: string
                full_name: string
            }>
            const visibleIds = new Set(restAttendees.map((a) => a.id))
            expect(visibleIds.has(fixture.attendeeA.id)).toBe(true)
            expect(visibleIds.has(fixture.attendeeB.id)).toBe(false)

            // Staff A UI: manual search shows Event A attendee, never Event B; scanning Event B token returns 422 EVENT_MISMATCH
            await withStaffPage(
                browser,
                fixture.staffA.email,
                async (staffPage) => {
                    const scanner = new CheckInStaffPage(staffPage)

                    await scanner.gotoManualSearch()
                    await expect(
                        staffPage.getByText(fixture!.attendeeA.fullName),
                    ).toBeVisible({ timeout: 15_000 })
                    await expect(
                        staffPage.getByText(fixture!.attendeeB.fullName),
                    ).toHaveCount(0)

                    await scanner.gotoScanner()
                    await scanner.expectAssignedEvent(fixture!.eventA.title)

                    // Step 5a: Scan Event B token in Event A scanner -> 422 EVENT_MISMATCH
                    const wrongEventRes =
                        await scanner.scanTokenAndWaitForResponse(
                            fixture!.attendeeB.qrToken,
                        )
                    expect(wrongEventRes.status()).toBe(422)
                    const wrongEventText = await wrongEventRes.text()
                    expect(wrongEventText).not.toContain(
                        fixture!.attendeeB.fullName,
                    )
                    await scanner.expectWrongEventOutcome()

                    // Step 5b: Direct scan of Event B token without event_id -> 403 FORBIDDEN
                    const directEventB = await postScanDirect(
                        staffASession.access_token,
                        { qr_token: fixture!.attendeeB.qrToken },
                    )
                    expect(directEventB.status).toBe(403)
                    expect(JSON.stringify(directEventB.body)).not.toContain(
                        fixture!.attendeeB.fullName,
                    )

                    // Confirm Event B attendee was never mutated
                    const { data: eventBAttendee } = await service
                        .from('attendees')
                        .select('checked_in')
                        .eq('id', fixture!.attendeeB.id)
                        .single()
                    expect(eventBAttendee?.checked_in).toBe(false)

                    // Step 5c: Revoke Staff A's assignment live, then attempt to scan Event A attendee -> 403 FORBIDDEN
                    const { error: revokeErr } = await service
                        .from('checkin_assignments')
                        .update({ status: 'revoked' })
                        .eq('id', fixture!.staffA.assignmentId)
                    expect(revokeErr).toBeNull()

                    const revokedScanRes =
                        await scanner.scanTokenAndWaitForResponse(
                            fixture!.attendeeA2.qrToken,
                        )
                    expect(revokedScanRes.status()).toBe(403)
                    await scanner.expectUnauthorizedOutcome()

                    const { data: attA2AfterRevoke } = await service
                        .from('attendees')
                        .select('checked_in')
                        .eq('id', fixture!.attendeeA2.id)
                        .single()
                    expect(attA2AfterRevoke?.checked_in).toBe(false)
                },
            )

            // Unassigned Staff B is denied access to /staff (403) and receives 403 on direct scan
            await withStaffPage(
                browser,
                fixture.staffB.email,
                async (staffBPage) => {
                    const scanner = new CheckInStaffPage(staffBPage)
                    await scanner.expectAccessDeniedOnScanner()
                },
            )
            const staffBSession = await signInWithPassword(
                fixture.staffB.email,
                TEST_PASSWORD,
                'Staff B',
            )
            const staffBScan = await postScanDirect(
                staffBSession.access_token,
                { qr_token: fixture.attendeeA.qrToken },
            )
            expect(staffBScan.status).toBe(403)

            // Pre-seeded revoked staff is denied access to /staff (403) and receives 403 on direct scan
            await withStaffPage(
                browser,
                fixture.revokedStaff.email,
                async (revokedPage) => {
                    const scanner = new CheckInStaffPage(revokedPage)
                    await scanner.expectAccessDeniedOnScanner()
                },
            )
            const revokedSession = await signInWithPassword(
                fixture.revokedStaff.email,
                TEST_PASSWORD,
                'Revoked Staff',
            )
            const revokedDirectScan = await postScanDirect(
                revokedSession.access_token,
                { qr_token: fixture.attendeeA.qrToken },
            )
            expect(revokedDirectScan.status).toBe(403)
        } finally {
            await cleanupCheckInFixture(service, fixture)
        }
    })

    test('missing/expired authentication returns 401 and redirects to sign-in; network failure never shows accepted', async ({
        browser,
    }) => {
        const service = createServiceClient()
        let fixture: CheckInFixture | null = null

        try {
            fixture = await setupCheckInFixture(service)

            // 1. Direct scan with missing JWT -> 401, no mutation
            const missingAuth = await postScanDirect(undefined, {
                qr_token: fixture.attendeeA.qrToken,
            })
            expect(missingAuth.status).toBe(401)

            // 2. Direct scan with expired/invalid JWT -> 401, no mutation
            const expiredAuth = await postScanDirect(EXPIRED_AUTH_JWT, {
                qr_token: fixture.attendeeA.qrToken,
            })
            expect(expiredAuth.status).toBe(401)

            // 3. Unauthenticated browser navigation to /staff redirects to sign-in
            const anonContext = await browser.newContext({
                baseURL: process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
            })
            try {
                const anonPage = await anonContext.newPage()
                await anonPage.goto('/staff')
                await expectSignInPromptVisible(anonPage)
            } finally {
                await anonContext.close()
            }

            // 4. Network failure on scan never shows a false accepted state, and in-flight 401 redirects to sign-in
            await withStaffPage(
                browser,
                fixture.staffA.email,
                async (staffPage) => {
                    const scanner = new CheckInStaffPage(staffPage)
                    await scanner.gotoScanner()
                    await scanner.expectAssignedEvent(fixture!.eventA.title)
                    await scanner.expectCheckedInCount(0)

                    // Simulate network outage on checkin/scan
                    await staffPage.route(
                        '**/functions/v1/checkin/scan',
                        (route) => route.abort('failed'),
                    )
                    await scanner.scanToken(fixture!.attendeeA.qrToken)
                    await scanner.expectNetworkErrorOutcome()
                    await scanner.expectCheckedInCount(0)
                    await staffPage.unroute('**/functions/v1/checkin/scan')

                    // Simulate expired session returning 401 mid-scan -> redirects to sign-in
                    await staffPage.route(
                        '**/functions/v1/checkin/scan',
                        (route) =>
                            route.fulfill({
                                status: 401,
                                contentType: 'application/json',
                                body: JSON.stringify({
                                    code: 'UNAUTHORIZED',
                                    message: 'A valid JWT is required.',
                                }),
                            }),
                    )
                    await scanner.scanToken(fixture!.attendeeA.qrToken)
                    await expectSignInPromptVisible(staffPage)
                    await staffPage.unroute('**/functions/v1/checkin/scan')
                },
            )

            // Verify attendee A was never mutated across all 401 and network failure scenarios
            const { data: attAfterErrors } = await service
                .from('attendees')
                .select('checked_in, checked_in_at, checked_in_by')
                .eq('id', fixture.attendeeA.id)
                .single()
            expect(attAfterErrors?.checked_in).toBe(false)
            expect(attAfterErrors?.checked_in_at).toBeNull()
            expect(attAfterErrors?.checked_in_by).toBeNull()
        } finally {
            await cleanupCheckInFixture(service, fixture)
        }
    })
})

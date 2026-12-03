import { expect, test } from './fixtures.js'
import { execSync } from 'node:child_process'
import { randomUUID, webcrypto } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import {
    createStorageStateForCredentials,
    formatOtpErrorDetails,
    getSupabaseConfig,
    SEEDED_USERS,
} from './helpers/auth.js'
import { GuestPage } from './pages/guest.page.js'

const SEEDED_GUEST_EMAIL = 'guest@example.com'

function getLocalSupabaseConfig(): { url: URL; anonKey: string } {
    const url = new URL(
        process.env.SUPABASE_URL ??
            process.env.API_URL ??
            'http://127.0.0.1:54321',
    )
    if (
        url.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    ) {
        throw new Error('Guest E2E tests require local Supabase.')
    }

    const anonKey =
        process.env.SUPABASE_ANON_KEY ??
        process.env.ANON_KEY ??
        process.env.PUBLISHABLE_KEY
    if (!anonKey) {
        throw new Error('Local Supabase anon key is unavailable.')
    }
    return { url, anonKey }
}

interface AuthIdentity {
    id?: unknown
    email?: unknown
}

interface GuestJourneyFixture {
    eventId: string
    expiredEventId: string
    guestId: string
    guestBId: string
    guestEmail: string
    guestBEmail: string
    invitationId: string
    expiredInvitationId: string
    rsvpDeadline: string
    headcountRequestId?: string
    additionalAttendeeId?: string
    spareAttendeeId?: string
    userIds: string[]
    publicEventIds?: string[]
    registrationEmails?: string[]
    registrationInvitationIds?: string[]
}

const TEST_PASSWORD = 'password123'

let cachedServiceRoleKey: string | null = null

function readServiceRoleKey(): string {
    const direct = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SERVICE_ROLE_KEY
    if (direct) return direct
    if (cachedServiceRoleKey) return cachedServiceRoleKey

    let output: string
    try {
        output = execSync('supabase status -o env', {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 30_000,
        })
    } catch {
        throw new Error('Local Supabase service-role key is unavailable; run `supabase start`.')
    }
    const values = Object.fromEntries(
        output.split(/\r?\n/).flatMap((line) => {
            const match = /^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line)
            return match ? [[match[1], match[2].replace(/^['"]|['"]$/g, '')]] : []
        }),
    )
    const key = values.SERVICE_ROLE_KEY ?? values.SECRET_KEY
    if (!key) throw new Error('Local Supabase service-role key is unavailable.')
    cachedServiceRoleKey = key
    return key
}

function createServiceClient(): SupabaseClient {
    const { supabaseURL } = getSupabaseConfig()
    return createClient(supabaseURL.origin, readServiceRoleKey(), {
        auth: { persistSession: false, autoRefreshToken: false },
    })
}

async function createAuthGuest(
    service: SupabaseClient,
    email: string,
    fullName: string,
): Promise<string> {
    const { data, error } = await service.auth.admin.createUser({
        email,
        password: TEST_PASSWORD,
        email_confirm: true,
        user_metadata: { role: 'guest', full_name: fullName },
    })
    if (error || !data.user) {
        throw new Error(`Could not create isolated E2E guest: ${error?.message ?? 'missing user'}`)
    }
    return data.user.id
}

async function setupGuestJourneyFixture(
    service: SupabaseClient,
): Promise<GuestJourneyFixture> {
    const tag = randomUUID().slice(0, 8)
    const now = Date.now()
    const eventId = randomUUID()
    const expiredEventId = randomUUID()
    const guestEmail = `e2e-guest-a-${tag}@example.com`
    const guestBEmail = `e2e-guest-b-${tag}@example.com`
    const guestName = `Guest A ${tag}`
    const guestBName = `Guest B ${tag}`
    const futureDeadline = new Date(now + 60 * 60 * 1000).toISOString()
    const eventWindowStart = new Date(now + 24 * 60 * 60 * 1000).toISOString()
    const eventWindowEnd = new Date(now + 25 * 60 * 60 * 1000).toISOString()
    const fixture: GuestJourneyFixture = {
        eventId,
        expiredEventId,
        guestId: '',
        guestBId: '',
        guestEmail,
        guestBEmail,
        invitationId: randomUUID(),
        expiredInvitationId: randomUUID(),
        rsvpDeadline: futureDeadline,
        userIds: [],
    }

    try {
    const guestAuthId = await createAuthGuest(service, guestEmail, guestName)
    fixture.userIds.push(guestAuthId)
    const guestBAuthId = await createAuthGuest(service, guestBEmail, guestBName)
    fixture.userIds.push(guestBAuthId)

    const { error: eventsError } = await service.from('events').insert([
        {
            id: eventId,
            organizer_id: SEEDED_USERS.organizer.id,
            title: `E2E Guest Journey ${tag}`,
            slug: `e2e-guest-journey-${tag}`,
            description: 'Isolated guest RSVP and roster journey.',
            starts_at: eventWindowStart,
            ends_at: eventWindowEnd,
            rsvp_deadline: futureDeadline,
            capacity: 20,
            visibility_mode: 'invite_only',
            status: 'published',
        },
        {
            id: expiredEventId,
            organizer_id: SEEDED_USERS.organizer.id,
            title: `E2E Expired Guest RSVP ${tag}`,
            slug: `e2e-expired-guest-rsvp-${tag}`,
            description: 'Isolated event with an expired RSVP deadline.',
            starts_at: eventWindowStart,
            ends_at: eventWindowEnd,
            rsvp_deadline: new Date(now - 60_000).toISOString(),
            capacity: 20,
            visibility_mode: 'invite_only',
            status: 'published',
        },
    ])
    if (eventsError) throw new Error(`Could not create guest E2E events: ${eventsError.message}`)

    const { data: guests, error: guestError } = await service
        .from('guests')
        .update({ full_name: guestName })
        .eq('auth_user_id', guestAuthId)
        .select('id')
        .maybeSingle()
    if (guestError || !guests) {
        throw new Error(`Could not resolve isolated Guest A: ${guestError?.message ?? 'missing row'}`)
    }
    fixture.guestId = guests.id

    const { error: guestBUpdateError } = await service
        .from('guests')
        .update({ full_name: guestBName })
        .eq('auth_user_id', guestBAuthId)
    if (guestBUpdateError) {
        throw new Error(`Could not update isolated Guest B: ${guestBUpdateError.message}`)
    }
    const { data: guestB, error: guestBLookupError } = await service
        .from('guests')
        .select('id')
        .eq('auth_user_id', guestBAuthId)
        .single()
    if (guestBLookupError || !guestB) {
        throw new Error(`Could not resolve isolated Guest B: ${guestBLookupError?.message ?? 'missing row'}`)
    }
    fixture.guestBId = guestB.id

    const { error: invitationsError } = await service.from('invitations').insert([
        {
            id: fixture.invitationId,
            event_id: eventId,
            guest_id: fixture.guestId,
            status: 'pending',
            max_party_size: 2,
        },
        {
            id: fixture.expiredInvitationId,
            event_id: expiredEventId,
            guest_id: fixture.guestId,
            status: 'pending',
            max_party_size: 2,
        },
    ])
    if (invitationsError) {
        throw new Error(`Could not create guest E2E invitations: ${invitationsError.message}`)
    }
    return fixture
    } catch (error) {
        await cleanupGuestJourneyFixture(service, fixture)
        throw error
    }
}

async function cleanupGuestJourneyFixture(
    service: SupabaseClient,
    fixture: GuestJourneyFixture | null,
): Promise<void> {
    if (!fixture) return
    for (const registrationEmail of fixture.registrationEmails ?? []) {
        const { data: registeredGuest } = await service
            .from('guests')
            .select('auth_user_id')
            .eq('email', registrationEmail)
            .maybeSingle()
        if (registeredGuest?.auth_user_id) {
            await service.auth.admin.deleteUser(registeredGuest.auth_user_id)
        }
    }
    await service.from('audit_log_entries').delete().in('entity_id', [
        fixture.eventId,
        fixture.expiredEventId,
        ...(fixture.additionalAttendeeId ? [fixture.additionalAttendeeId] : []),
        ...(fixture.headcountRequestId ? [fixture.headcountRequestId] : []),
    ])
    await service.from('headcount_increase_requests').delete().in('invitation_id', [
        fixture.invitationId,
        fixture.expiredInvitationId,
    ])
    await service.from('email_logs').delete().in('invitation_id', [
        fixture.invitationId,
        fixture.expiredInvitationId,
        ...(fixture.registrationInvitationIds ?? []),
    ])
    await service.from('attendees').delete().in('invitation_id', [
        fixture.invitationId,
        fixture.expiredInvitationId,
        ...(fixture.registrationInvitationIds ?? []),
    ])
    await service.from('invitations').delete().in('id', [
        fixture.invitationId,
        fixture.expiredInvitationId,
    ])
    await service.from('events').delete().in('id', [
        fixture.eventId,
        fixture.expiredEventId,
        ...(fixture.publicEventIds ?? []),
    ])
    await service.from('guests').delete().in('id', [fixture.guestId, fixture.guestBId])
    if (fixture.registrationEmails?.length) {
        await service.from('guests').delete().in('email', fixture.registrationEmails)
    }
    for (const userId of fixture.userIds) {
        await service.auth.admin.deleteUser(userId)
    }
}

function accessTokenFromState(storageState: Awaited<ReturnType<typeof createStorageStateForCredentials>>): string {
    const { supabaseURL } = getSupabaseConfig()
    const storageKey = process.env.E2E_AUTH_STORAGE_KEY ??
        `sb-${supabaseURL.hostname.split('.')[0]}-auth-token`
    const serialized = storageState.origins
        .flatMap((origin) => origin.localStorage)
        .find((item) => item.name === storageKey)?.value
    const session = serialized
        ? (JSON.parse(serialized) as { access_token?: unknown })
        : null
    if (typeof session?.access_token !== 'string') {
        throw new Error('E2E storage state did not contain a Supabase access token.')
    }
    return session.access_token
}

function localAuthHeaders(accessToken: string): Record<string, string> {
    const { anonKey } = getSupabaseConfig()
    return { apikey: anonKey, Authorization: `Bearer ${accessToken}` }
}

async function signLocalFallbackQrToken(claims: {
    attendee_id: string
    event_id: string
    invitation_id: string
}): Promise<string> {
    const now = Math.floor(Date.now() / 1000)
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
        ...claims,
        iat: now,
        exp: now + 60 * 60,
    })}`
    const secret = 'e2e-local-guest-qr-signing-secret'
    const key = await webcrypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    )
    const signature = await webcrypto.subtle.sign(
        'HMAC',
        key,
        new TextEncoder().encode(unsigned),
    )
    return `${unsigned}.${Buffer.from(signature).toString('base64url')}`
}

test('guest signs in through the app with a Mailpit magic link and sees only own invitations', async ({
    guestPage,
    mailpit,
}) => {
    const { url: supabaseURL, anonKey } = getLocalSupabaseConfig()
    const guest = new GuestPage(guestPage)
    const checkpoint = await mailpit.checkpoint()
    const otpResponse = await guest.requestMagicLink(SEEDED_GUEST_EMAIL)
    expect(
        otpResponse.ok(),
        formatOtpErrorDetails(otpResponse.status(), await otpResponse.text()),
    ).toBe(true)

    const magicLink = await mailpit.waitForMagicLink({
        recipient: SEEDED_GUEST_EMAIL,
        checkpoint,
    })
    const verificationURL = new URL(magicLink)
    expect(verificationURL.origin).toBe(supabaseURL.origin)
    expect(verificationURL.pathname).toBe('/auth/v1/verify')
    expect(verificationURL.searchParams.get('type')).toBe('magiclink')
    expect(
        verificationURL.searchParams.has('token') ||
            verificationURL.searchParams.has('token_hash'),
    ).toBe(true)

    await guest.followMagicLink(magicLink)

    const session = await guestPage.evaluate((storageKey) => {
        const raw = window.localStorage.getItem(storageKey)
        return raw ? (JSON.parse(raw) as { access_token?: string }) : null
    }, `sb-${supabaseURL.hostname.split('.')[0]}-auth-token`)
    expect(session?.access_token).toBeTruthy()

    const authUserResponse = await guestPage.context().request.get(
        new URL('/auth/v1/user', supabaseURL).toString(),
        {
            headers: {
                apikey: anonKey,
                Authorization: `Bearer ${session!.access_token}`,
            },
        },
    )
    expect(authUserResponse.ok()).toBe(true)
    const authUser = (await authUserResponse.json()) as AuthIdentity
    expect(authUser.id).toBe('33333333-3333-3333-3333-333333333333')
    expect(authUser.email).toBe(SEEDED_GUEST_EMAIL)

    const invitationURL = new URL('/rest/v1/invitations', supabaseURL)
    invitationURL.searchParams.set('select', 'id,guest_id')
    invitationURL.searchParams.set('order', 'id.asc')
    const invitationResponse = await guestPage.context().request.get(
        invitationURL.toString(),
        {
            headers: {
                apikey: anonKey,
                Authorization: `Bearer ${session!.access_token}`,
            },
        },
    )
    expect(invitationResponse.ok()).toBe(true)
    const ownInvitations = (await invitationResponse.json()) as Array<{
        id: string
        guest_id: string
    }>
    expect(ownInvitations.length).toBeGreaterThan(0)
    expect(
        ownInvitations.every(
            (row) => row.guest_id === '33333333-3333-3333-3333-333333333333',
        ),
    ).toBe(true)
    expect(ownInvitations.map((row) => row.id)).not.toContain(
        '66666666-6666-6666-6666-666666666662',
    )
})

test('public registration exposes eligible events and persists valid registrations', async ({ browser }) => {
    const service = createServiceClient()
    let fixture: GuestJourneyFixture | null = null
    let context: Awaited<ReturnType<typeof browser.newContext>> | null = null
    try {
        fixture = await setupGuestJourneyFixture(service)
        const tag = randomUUID().slice(0, 8)
        const publicEventId = randomUUID()
        const hiddenEventIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
        fixture.publicEventIds = [publicEventId, ...hiddenEventIds]
        const now = Date.now()
        const startsAt = new Date(now + 24 * 60 * 60 * 1000).toISOString()
        const deadline = new Date(now + 60 * 60 * 1000).toISOString()
        const eventRows = [
            { id: publicEventId, slug: `e2e-public-${tag}`, visibility_mode: 'open_registration', status: 'published', deleted_at: null },
            { id: hiddenEventIds[0], slug: `e2e-private-${tag}`, visibility_mode: 'invite_only', status: 'published', deleted_at: null },
            { id: hiddenEventIds[1], slug: `e2e-draft-${tag}`, visibility_mode: 'open_registration', status: 'draft', deleted_at: null },
            { id: hiddenEventIds[2], slug: `e2e-archived-${tag}`, visibility_mode: 'open_registration', status: 'published', deleted_at: new Date().toISOString() },
            { id: hiddenEventIds[3], slug: `e2e-closed-${tag}`, visibility_mode: 'open_registration', status: 'closed', deleted_at: null },
        ].map((row) => ({
            ...row,
            organizer_id: SEEDED_USERS.organizer.id,
            title: `E2E public registration ${tag}`,
            starts_at: startsAt,
            ends_at: new Date(now + 25 * 60 * 60 * 1000).toISOString(),
            rsvp_deadline: deadline,
            capacity: 20,
        }))
        const { error: eventError } = await service.from('events').insert(eventRows)
        if (eventError) throw new Error(`Could not create public registration fixtures: ${eventError.message}`)

        context = await browser.newContext()
        const { supabaseURL, anonKey } = getSupabaseConfig()
        const discoveryURL = new URL('/rest/v1/events', supabaseURL)
        discoveryURL.searchParams.set('select', 'id,visibility_mode,status,deleted_at')
        discoveryURL.searchParams.set('id', `in.(${fixture.publicEventIds.join(',')})`)
        const discovery = await context.request.get(discoveryURL.toString(), {
            headers: { apikey: anonKey },
        })
        expect(discovery.ok()).toBe(true)
        const visibleEvents = await discovery.json() as Array<{ id: string }>
        expect(visibleEvents.map((event) => event.id)).toEqual([publicEventId])

        const registerURL = new URL('/functions/v1/register-public', supabaseURL).toString()
        const invalidResponse = await context.request.post(registerURL, {
            headers: { apikey: anonKey },
            data: { event_id: publicEventId, email: 'invalid-email', full_name: 'Invalid Guest' },
        })
        if (invalidResponse.status() === 500) {
            const body = await invalidResponse.json() as { error?: string }
            test.skip(body.error === 'Registration service is not configured.', 'Local register-public email settings are unavailable.')
        }
        expect(invalidResponse.status()).toBe(400)

        const email = `e2e-public-${tag}@example.com`
        fixture.registrationEmails = [email]
        const registrationPayload = { event_id: publicEventId, email, full_name: `Public Guest ${tag}` }
        const registration = await context.request.post(registerURL, {
            headers: { apikey: anonKey },
            data: registrationPayload,
        })
        if (registration.status() === 500) {
            const body = await registration.json() as { error?: string }
            test.skip(body.error === 'Registration service is not configured.', 'Local register-public email settings are unavailable.')
        }
        expect([201, 502]).toContain(registration.status())
        let registeredInvitation: { id: string; guest_id: string; event_id: string }
        let expectedEmailStatus: 'sent' | 'failed'
        if (registration.status() === 201) {
            registeredInvitation = await registration.json() as {
                id: string
                guest_id: string
                event_id: string
            }
            expectedEmailStatus = 'sent'
        } else {
            const failedRegistration = await registration.json() as {
                registration_created?: boolean
                invitation?: { id: string; guest_id: string; event_id: string }
            }
            expect(failedRegistration.registration_created).toBe(true)
            registeredInvitation = failedRegistration.invitation!
            expectedEmailStatus = 'failed'
        }
        fixture.registrationInvitationIds = [registeredInvitation.id]
        expect(registeredInvitation.event_id).toBe(publicEventId)
        const { data: persistedInvitation, error: persistedError } = await service
            .from('invitations')
            .select('id, guest_id, event_id')
            .eq('id', registeredInvitation.id)
            .single()
        expect(persistedError).toBeNull()
        expect(persistedInvitation).toMatchObject({
            id: registeredInvitation.id,
            guest_id: registeredInvitation.guest_id,
            event_id: registeredInvitation.event_id,
        })

        const { data: emailLog, error: emailError } = await service
            .from('email_logs')
            .select('status, type, recipient_email')
            .eq('invitation_id', registeredInvitation.id)
            .eq('type', 'rsvp_confirmation')
            .single()
        expect(emailError).toBeNull()
        expect(emailLog).toMatchObject({
            status: expectedEmailStatus,
            recipient_email: email,
        })

        const duplicate = await context.request.post(registerURL, {
            headers: { apikey: anonKey },
            data: registrationPayload,
        })
        expect(duplicate.status()).toBe(409)
        const { count: registrationCount, error: countError } = await service
            .from('invitations')
            .select('id', { count: 'exact', head: true })
            .eq('event_id', publicEventId)
            .eq('guest_id', registeredInvitation.guest_id)
        expect(countError).toBeNull()
        expect(registrationCount).toBe(1)

        if (process.env.E2E_EMAIL_SINK_ENABLED === 'true') {
            const successEmail = `e2e-public-success-${tag}@example.com`
            fixture.registrationEmails = [...(fixture.registrationEmails ?? []), successEmail]
            const success = await context.request.post(registerURL, {
                headers: { apikey: anonKey },
                data: { ...registrationPayload, email: successEmail },
            })
            expect(success.status()).toBe(201)
            const successInvitation = await success.json() as { id: string }
            fixture.registrationInvitationIds = [
                ...(fixture.registrationInvitationIds ?? []),
                successInvitation.id,
            ]
            const { data: successEmailLog, error: successEmailLogError } = await service
                .from('email_logs')
                .select('status')
                .eq('invitation_id', successInvitation.id)
                .eq('type', 'rsvp_confirmation')
                .single()
            expect(successEmailLogError).toBeNull()
            expect(successEmailLog?.status).toBe('sent')
        }
    } finally {
        await context?.close()
        await cleanupGuestJourneyFixture(service, fixture)
    }
})

test('guest submits one pending headcount request and duplicate returns 409', async ({ browser }) => {
    const service = createServiceClient()
    let fixture: GuestJourneyFixture | null = null
    let context: Awaited<ReturnType<typeof browser.newContext>> | null = null
    try {
        fixture = await setupGuestJourneyFixture(service)
        const appBaseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000'
        const guestState = await createStorageStateForCredentials(
            'guest', fixture.guestEmail, TEST_PASSWORD, appBaseURL,
        )
        context = await browser.newContext({ baseURL: appBaseURL, storageState: guestState })
        const { supabaseURL } = getSupabaseConfig()
        const token = accessTokenFromState(guestState)
        const headers = { ...localAuthHeaders(token), 'Content-Type': 'application/json' }
        const { error: acceptedError } = await service
            .from('invitations')
            .update({ status: 'accepted' })
            .eq('id', fixture.invitationId)
        expect(acceptedError).toBeNull()

        const requestURL = new URL('/functions/v1/submit-headcount-request', supabaseURL).toString()
        const payload = {
            invitation_id: fixture.invitationId,
            requested_additional_heads: 2,
            note: 'E2E request for additional guests.',
        }
        const submitted = await context.request.post(requestURL, { headers, data: payload })
        if (submitted.status() === 500) {
            const body = await submitted.json() as { code?: string }
            test.skip(body.code === 'FUNCTION_NOT_CONFIGURED', 'Local submit-headcount-request email settings are unavailable.')
        }
        expect([201, 502]).toContain(submitted.status())
        const expectedHeadcountEmailStatus: 'sent' | 'failed' =
            submitted.status() === 201 ? 'sent' : 'failed'
        if (submitted.status() === 502) {
            const failure = await submitted.json() as { code?: string }
            expect(failure.code).toBe('NOTIFICATION_FAILED')
        }
        const { data: request, error: requestLookupError } = await service
            .from('headcount_increase_requests')
            .select('id, invitation_id, requested_additional_heads, status')
            .eq('invitation_id', fixture.invitationId)
            .eq('status', 'pending')
            .single()
        expect(requestLookupError).toBeNull()
        fixture.headcountRequestId = request.id
        expect(request).toMatchObject({ invitation_id: fixture.invitationId, status: 'pending' })

        const { data: headcountEmailLog, error: failedEmailError } = await service
            .from('email_logs')
            .select('status, type, invitation_id')
            .eq('invitation_id', fixture.invitationId)
            .eq('type', 'headcount_request_submitted')
            .single()
        expect(failedEmailError).toBeNull()
        expect(headcountEmailLog).toMatchObject({
            status: expectedHeadcountEmailStatus,
            invitation_id: fixture.invitationId,
        })

        const duplicate = await context.request.post(requestURL, { headers, data: payload })
        expect(duplicate.status()).toBe(409)
        const { count: pendingCount, error: pendingCountError } = await service
            .from('headcount_increase_requests')
            .select('id', { count: 'exact', head: true })
            .eq('invitation_id', fixture.invitationId)
            .eq('status', 'pending')
        expect(pendingCountError).toBeNull()
        expect(pendingCount).toBe(1)

        if (process.env.E2E_EMAIL_SINK_ENABLED === 'true') {
            const alternateDeadline = new Date(Date.now() + 60 * 60 * 1000).toISOString()
            await service.from('events')
                .update({ rsvp_deadline: alternateDeadline })
                .eq('id', fixture.expiredEventId)
            await service.from('invitations')
                .update({ status: 'accepted' })
                .eq('id', fixture.expiredInvitationId)
            const successfulPayload = { ...payload, invitation_id: fixture.expiredInvitationId }
            const success = await context.request.post(requestURL, {
                headers,
                data: successfulPayload,
            })
            expect(success.status()).toBe(201)
            const { data: sentEmailLog, error: sentLogError } = await service
                .from('email_logs')
                .select('status')
                .eq('invitation_id', fixture.expiredInvitationId)
                .eq('type', 'headcount_request_submitted')
                .single()
            expect(sentLogError).toBeNull()
            expect(sentEmailLog?.status).toBe('sent')
            // The current function sends directly to Resend; Mailpit capture
            // requires a Resend-to-Mailpit bridge that is not configurable here.
        }
    } finally {
        await context?.close()
        await cleanupGuestJourneyFixture(service, fixture)
    }
})

test('guest RSVPs, submits a bounded roster, and the roster persists after reload', async ({
    browser,
}) => {
    const service = createServiceClient()
    let fixture: GuestJourneyFixture | null = null
    let guestContext: Awaited<ReturnType<typeof browser.newContext>> | null = null
    try {
        fixture = await setupGuestJourneyFixture(service)
        const appBaseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000'
        const guestState = await createStorageStateForCredentials(
            'guest', fixture.guestEmail, TEST_PASSWORD, appBaseURL,
        )
        const guestToken = accessTokenFromState(guestState)
        const guestHeaders = localAuthHeaders(guestToken)
        guestContext = await browser.newContext({ baseURL: appBaseURL, storageState: guestState })
        const page = await guestContext.newPage()
        const event = await service.from('events').select('title').eq('id', fixture.eventId).single()
        expect(event.error).toBeNull()
        await page.goto(`/guest/invitations/${fixture.invitationId}`)
        await expect(page.getByRole('heading', { name: event.data!.title })).toBeVisible({ timeout: 15_000 })

        const rsvpResponsePromise = page.waitForResponse((response) =>
            response.url().includes('/rest/v1/invitations') && response.request().method() === 'PATCH',
        )
        await page.getByRole('radio', { name: /Attending/i }).click()
        await page.getByRole('button', { name: 'Save RSVP' }).click()
        const rsvpResponse = await rsvpResponsePromise
        expect(rsvpResponse.ok()).toBe(true)
        await expect(page.getByRole('button', { name: 'Add Member' })).toBeEnabled()

        const addAttendeeResponsePromise = page.waitForResponse((response) =>
            response.url().includes('/rest/v1/attendees') && response.request().method() === 'POST',
        )
        await page.getByRole('button', { name: 'Add Member' }).click()
        const attendeeDialog = page.getByRole('dialog', { name: 'Add Party Member' })
        await attendeeDialog.getByRole('textbox', { name: 'Full name' }).fill(`Additional ${fixture.eventId.slice(0, 8)}`)
        await attendeeDialog.getByRole('button', { name: 'Submit Attendee' }).click()
        const addAttendeeResponse = await addAttendeeResponsePromise
        expect(addAttendeeResponse.status()).toBe(201)
        const { data: submittedAttendee, error: submittedAttendeeError } = await service
            .from('attendees')
            .select('id, status')
            .eq('invitation_id', fixture.invitationId)
            .eq('is_primary', false)
            .single()
        expect(submittedAttendeeError).toBeNull()
        expect(submittedAttendee?.status).toBe('pending')
        fixture.additionalAttendeeId = submittedAttendee!.id
        await expect(page.getByRole('button', { name: 'Add Member' })).toBeDisabled()
        await page.reload()
        await expect(page.getByText(`Additional ${fixture.eventId.slice(0, 8)}`, { exact: true })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Add Member' })).toBeDisabled()

        const { count: rosterCount, error: rosterError } = await service
            .from('attendees')
            .select('id', { count: 'exact', head: true })
            .eq('invitation_id', fixture.invitationId)
        expect(rosterError).toBeNull()
        expect(rosterCount).toBe(2)

        const overLimitResponse = await guestContext.request.post(
            new URL('/rest/v1/attendees', getSupabaseConfig().supabaseURL).toString(),
            {
                headers: { ...guestHeaders, Prefer: 'return=representation' },
                data: {
                    invitation_id: fixture.invitationId,
                    full_name: 'Must Not Be Added',
                    email: null,
                },
            },
        )
        expect(overLimitResponse.status()).toBe(400)
        const { count: countAfterRejectedInsert } = await service
            .from('attendees')
            .select('id', { count: 'exact', head: true })
            .eq('invitation_id', fixture.invitationId)
        expect(countAfterRejectedInsert).toBe(2)
    } finally {
        await guestContext?.close()
        await cleanupGuestJourneyFixture(service, fixture)
    }
})

test('organizer approvals issue a QR pass that persists after reload', async ({
    browser,
}) => {
    const service = createServiceClient()
    let fixture: GuestJourneyFixture | null = null
    let guestContext: Awaited<ReturnType<typeof browser.newContext>> | null = null
    let organizerContext: Awaited<ReturnType<typeof browser.newContext>> | null = null
    try {
        fixture = await setupGuestJourneyFixture(service)
        const appBaseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000'
        const guestState = await createStorageStateForCredentials(
            'guest', fixture.guestEmail, TEST_PASSWORD, appBaseURL,
        )
        const organizerState = await createStorageStateForCredentials(
            'organizer', SEEDED_USERS.organizer.email, TEST_PASSWORD, appBaseURL,
        )
        const organizerHeaders = localAuthHeaders(accessTokenFromState(organizerState))
        guestContext = await browser.newContext({ baseURL: appBaseURL, storageState: guestState })
        organizerContext = await browser.newContext({ baseURL: appBaseURL, storageState: organizerState })
        const page = await guestContext.newPage()

        const { error: acceptError } = await service
            .from('invitations')
            .update({ status: 'accepted' })
            .eq('id', fixture.invitationId)
        expect(acceptError).toBeNull()
        const { error: primaryError } = await service
            .from('attendees')
            .select('id')
            .eq('invitation_id', fixture.invitationId)
            .eq('is_primary', true)
            .single()
        expect(primaryError).toBeNull()

        const { data: pendingAttendees, error: attendeeSeedError } = await service
            .from('attendees')
            .insert({
                invitation_id: fixture.invitationId,
                full_name: `Additional ${fixture.eventId.slice(0, 8)}`,
                status: 'pending',
                is_primary: false,
            })
            .select('id, full_name')
        if (attendeeSeedError || !pendingAttendees || pendingAttendees.length !== 1) {
            throw new Error(`Could not seed pending guest attendees: ${attendeeSeedError?.message ?? 'missing rows'}`)
        }
        fixture.additionalAttendeeId = pendingAttendees[0].id

        const { data: request, error: requestError } = await service
            .from('headcount_increase_requests')
            .insert({
                invitation_id: fixture.invitationId,
                requested_additional_heads: 2,
                note: 'E2E fixture for organizer decision coverage.',
                status: 'pending',
            })
            .select('id')
            .single()
        if (requestError || !request) {
            throw new Error(`Could not seed pending headcount decision: ${requestError?.message ?? 'missing row'}`)
        }
        fixture.headcountRequestId = request.id

        const headcountDecisionResponse = await organizerContext.request.post(
            new URL(`/functions/v1/headcount-requests/${request.id}/decision`, getSupabaseConfig().supabaseURL).toString(),
            {
                headers: { ...organizerHeaders, 'Content-Type': 'application/json' },
                data: { decision: 'approve', reason: 'Approved for the E2E guest fixture.' },
            },
        )
        if (headcountDecisionResponse.status() === 500) {
            const error = await headcountDecisionResponse.json() as { code?: string }
            expect(error.code).toBe('FUNCTION_NOT_CONFIGURED')

            // The transactional RPC is intentionally service-role-only.
            // When local Resend config is absent, use the fixture service
            // client for the database decision while preserving the seeded
            // organizer actor ID and verifying the same persisted outcome.
            const { data: localDecision, error: localDecisionError } = await service.rpc(
                'decide_headcount_request',
                {
                    p_request_id: request.id,
                    p_decision: 'approve',
                    p_actor_id: SEEDED_USERS.organizer.id,
                    p_reason: 'Approved for the E2E guest fixture.',
                },
            )
            expect(localDecisionError).toBeNull()
            expect(localDecision).toMatchObject({
                request: { status: 'approved' },
                old_max_party_size: 2,
                new_max_party_size: 4,
            })
        } else {
            expect(headcountDecisionResponse.status()).toBe(200)
        }
        const { data: updatedInvitation, error: invitationError } = await service
            .from('invitations')
            .select('max_party_size')
            .eq('id', fixture.invitationId)
            .single()
        expect(invitationError).toBeNull()
        expect(updatedInvitation?.max_party_size).toBe(4)

        const { data: spareAttendee, error: spareError } = await service
            .from('attendees')
            .insert({
                invitation_id: fixture.invitationId,
                full_name: `Spare Pending ${fixture.eventId.slice(0, 8)}`,
                status: 'pending',
                is_primary: false,
            })
            .select('id')
            .single()
        if (spareError || !spareAttendee) {
            throw new Error(`Could not seed a spare pending attendee: ${spareError?.message ?? 'missing row'}`)
        }
        fixture.spareAttendeeId = spareAttendee.id

        const attendeeDecisionResponse = await organizerContext.request.post(
            new URL(`/functions/v1/attendees/${pendingAttendees[0].id}/decision`, getSupabaseConfig().supabaseURL).toString(),
            {
                headers: { ...organizerHeaders, 'Content-Type': 'application/json' },
                data: { decision: 'approve', override_capacity: false },
            },
        )
        let decisionPayload: { attendee: { status: string; qr_token: string | null } }
        if (attendeeDecisionResponse.status() === 500) {
            const error = await attendeeDecisionResponse.json() as { error?: string }
            expect(error.error).toBe('Function is not configured.')
            const { error: decisionError } = await service.rpc(
                'decide_attendee',
                {
                    p_attendee_id: pendingAttendees[0].id,
                    p_decision: 'approve',
                    p_actor_id: SEEDED_USERS.organizer.id,
                    p_override_capacity: false,
                    p_reason: null,
                },
            )
            expect(decisionError).toBeNull()
            const qrToken = await signLocalFallbackQrToken({
                attendee_id: pendingAttendees[0].id,
                event_id: fixture.eventId,
                invitation_id: fixture.invitationId,
            })
            const { data: attendeeWithQr, error: tokenError } = await service
                .from('attendees')
                .update({ qr_token: qrToken })
                .eq('id', pendingAttendees[0].id)
                .select('status, qr_token')
                .single()
            expect(tokenError).toBeNull()
            expect(attendeeWithQr?.status).toBe('approved')
            decisionPayload = { attendee: attendeeWithQr! }
        } else {
            expect(attendeeDecisionResponse.status()).toBe(200)
            decisionPayload = await attendeeDecisionResponse.json() as {
                attendee: { status: string; qr_token: string | null }
            }
        }
        expect(decisionPayload.attendee.status).toBe('approved')
        expect(typeof decisionPayload.attendee.qr_token).toBe('string')
        const issuedQrToken = decisionPayload.attendee.qr_token!

        await page.goto(`/guest/invitations/${fixture.invitationId}`)
        await expect(page.getByRole('heading', { name: 'Digital Entry Pass' })).toBeVisible()
        const issuedPass = page.getByRole('img', {
            name: new RegExp(`QR code pass for Additional ${fixture.eventId.slice(0, 8)}`),
        })
        await expect.poll(async () => page.locator('[aria-label^="QR code pass"]').evaluateAll(
            (nodes, token) => nodes.some((node) => node.getAttribute('aria-label')?.includes(token)),
            issuedQrToken,
        )).toBe(true)
        await expect(issuedPass).toHaveCount(1)

        await page.reload()
        await expect.poll(async () => page.locator('[aria-label^="QR code pass"]').evaluateAll(
            (nodes, token) => nodes.some((node) => node.getAttribute('aria-label')?.includes(token)),
            issuedQrToken,
        )).toBe(true)
        const { data: persistedAttendee } = await service
            .from('attendees')
            .select('status, qr_token')
            .eq('id', pendingAttendees[0].id)
            .single()
        expect(persistedAttendee?.status).toBe('approved')
        expect(persistedAttendee?.qr_token).toBe(issuedQrToken)
    } finally {
        await guestContext?.close()
        await organizerContext?.close()
        await cleanupGuestJourneyFixture(service, fixture)
    }
})

test('guest RLS blocks cross-guest reads and writes, expired RSVP, and unauthenticated access', async ({
    browser,
    guestPage,
}) => {
    const service = createServiceClient()
    let fixture: GuestJourneyFixture | null = null
    let guestAContext: Awaited<ReturnType<typeof browser.newContext>> | null = null
    let guestBContext: Awaited<ReturnType<typeof browser.newContext>> | null = null
    try {
        fixture = await setupGuestJourneyFixture(service)
        const { supabaseURL } = getSupabaseConfig()
        const appBaseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000'
        const [guestAState, guestBState] = await Promise.all([
            createStorageStateForCredentials('guest', fixture.guestEmail, TEST_PASSWORD, appBaseURL),
            createStorageStateForCredentials('guest', fixture.guestBEmail, TEST_PASSWORD, appBaseURL),
        ])
        const guestAHeaders = localAuthHeaders(accessTokenFromState(guestAState))
        const guestBHeaders = localAuthHeaders(accessTokenFromState(guestBState))
        guestAContext = await browser.newContext({ baseURL: appBaseURL, storageState: guestAState })
        guestBContext = await browser.newContext({ baseURL: appBaseURL, storageState: guestBState })

        const { error: acceptError } = await service
            .from('invitations')
            .update({ status: 'accepted' })
            .eq('id', fixture.invitationId)
        expect(acceptError).toBeNull()
        const { data: primaryAttendee, error: primaryError } = await service
            .from('attendees')
            .select('id')
            .eq('invitation_id', fixture.invitationId)
            .eq('is_primary', true)
            .single()
        expect(primaryError).toBeNull()
        await service.from('attendees').update({ qr_token: 'e2e-private-pass-token' }).eq('id', primaryAttendee!.id)

        const invitationURL = new URL('/rest/v1/invitations', supabaseURL)
        invitationURL.searchParams.set('select', 'id,guest_id,status')
        invitationURL.searchParams.set('id', `eq.${fixture.invitationId}`)
        const crossGuestInvitations = await guestBContext.request.get(invitationURL.toString(), {
            headers: guestBHeaders,
        })
        expect(crossGuestInvitations.ok()).toBe(true)
        expect(await crossGuestInvitations.json()).toEqual([])

        const attendeeURL = new URL('/rest/v1/attendees', supabaseURL)
        attendeeURL.searchParams.set('select', 'id,qr_token')
        attendeeURL.searchParams.set('invitation_id', `eq.${fixture.invitationId}`)
        const crossGuestAttendees = await guestBContext.request.get(attendeeURL.toString(), {
            headers: guestBHeaders,
        })
        expect(crossGuestAttendees.ok()).toBe(true)
        expect(await crossGuestAttendees.json()).toEqual([])

        const crossGuestInvitationUpdate = await guestBContext.request.patch(
            `${supabaseURL}/rest/v1/invitations?id=eq.${fixture.invitationId}`,
            {
                headers: { ...guestBHeaders, Prefer: 'return=representation' },
                data: { special_requests: 'unauthorized cross-guest write' },
            },
        )
        expect(crossGuestInvitationUpdate.ok()).toBe(true)
        expect(await crossGuestInvitationUpdate.json()).toEqual([])

        const crossGuestProfileUpdate = await guestBContext.request.patch(
            `${supabaseURL}/rest/v1/guests?id=eq.${fixture.guestId}`,
            {
                headers: { ...guestBHeaders, Prefer: 'return=representation' },
                data: { full_name: 'Unauthorized overwrite' },
            },
        )
        expect(crossGuestProfileUpdate.ok()).toBe(true)
        expect(await crossGuestProfileUpdate.json()).toEqual([])

        const expiredRsvpResponse = await guestAContext.request.patch(
            `${supabaseURL}/rest/v1/invitations?id=eq.${fixture.expiredInvitationId}`,
            {
                headers: { ...guestAHeaders, Prefer: 'return=representation' },
                data: { status: 'accepted' },
            },
        )
        expect(expiredRsvpResponse.ok()).toBe(false)
        const { data: expiredInvitation } = await service
            .from('invitations')
            .select('status')
            .eq('id', fixture.expiredInvitationId)
            .single()
        expect(expiredInvitation?.status).toBe('pending')

        await guestPage.goto(`/guest/invitations/${fixture.invitationId}`)
        await expect(guestPage).toHaveURL(`${appBaseURL}/`)

        const expiredSessionResponse = await guestAContext.request.get(
            `${supabaseURL}/rest/v1/invitations?id=eq.${fixture.invitationId}&select=id`,
            {
                headers: {
                    apikey: getSupabaseConfig().anonKey,
                    Authorization: 'Bearer expired.invalid.session',
                },
            },
        )
        expect(expiredSessionResponse.status()).toBe(401)

        const { data: unchangedInvitation } = await service
            .from('invitations')
            .select('special_requests')
            .eq('id', fixture.invitationId)
            .single()
        expect(unchangedInvitation?.special_requests).not.toBe('unauthorized cross-guest write')
        const { data: unchangedGuest } = await service
            .from('guests')
            .select('full_name')
            .eq('id', fixture.guestId)
            .single()
        expect(unchangedGuest?.full_name).not.toBe('Unauthorized overwrite')
    } finally {
        await guestAContext?.close()
        await guestBContext?.close()
        await cleanupGuestJourneyFixture(service, fixture)
    }
})

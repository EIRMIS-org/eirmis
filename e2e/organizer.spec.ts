import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { test, expect } from './fixtures.js'
import {
    createStorageStateForCredentials,
    getSupabaseConfig,
    SEEDED_USERS,
    signInRole,
} from './helpers/auth.js'
import {
    cleanupEventBySlug,
    dbDelete,
    dbInsert,
    dbSelect,
} from './helpers/db.js'

const pad = (n: number) => String(n).padStart(2, '0')
const dt = (daysFromNow: number, hour: number) => {
    const d = new Date()
    d.setDate(d.getDate() + daysFromNow)
    d.setHours(hour, 0, 0, 0)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`
}

const runId = Date.now()
const tag = randomUUID().slice(0, 8)
const title = `E2E Acquaintance ${runId}`
const slug = `e2e-akwe-${runId}`
const GUEST_A_ID = SEEDED_USERS.guest.id
const PARTY_LIMIT = 2
const EXTRA_HEADS = 2
const TEST_PASSWORD = 'password123'

// Users and rows created by this spec, removed again in afterAll
const createdUserIds: string[] = []
let orgBEventId = ''

function serviceClient() {
    const key = process.env.SERVICE_ROLE_KEY
    if (!key) {
        throw new Error(
            'Missing SERVICE_ROLE_KEY; see `npx supabase status -o env`.',
        )
    }
    const { supabaseURL } = getSupabaseConfig()
    return createClient(supabaseURL.origin, key, {
        auth: { persistSession: false, autoRefreshToken: false },
    })
}

async function createAuthUser(
    email: string,
    role: string,
    fullName: string,
): Promise<string> {
    const { data, error } = await serviceClient().auth.admin.createUser({
        email,
        password: TEST_PASSWORD,
        email_confirm: true,
        user_metadata: { role, full_name: fullName },
    })
    if (error || !data.user) {
        throw new Error(
            `Could not create ${email}: ${error?.message ?? 'missing user'}`,
        )
    }
    createdUserIds.push(data.user.id)
    return data.user.id
}

// The first load of the qr-bundle function (QR + PDF libraries) can exceed the
// local edge runtime CPU limit and answer WORKER_LIMIT. Load it once up front
// so the approval step below runs against a warm function.
test.beforeAll(async () => {
    test.setTimeout(120_000)
    const { supabaseURL, anonKey } = getSupabaseConfig()
    for (let attempt = 0; attempt < 4; attempt++) {
        const response = await fetch(
            new URL('/functions/v1/qr-bundle', supabaseURL),
            {
                method: 'POST',
                headers: {
                    apikey: anonKey,
                    Authorization: `Bearer ${anonKey}`,
                    'Content-Type': 'application/json',
                },
                body: '{}',
            },
        )
        const text = await response.text()
        if (!text.includes('WORKER_LIMIT')) return
    }
})

test.afterAll(async () => {
    await cleanupEventBySlug(slug)
    if (orgBEventId) {
        await dbDelete('events', { id: `eq.${orgBEventId}` })
    }
    const service = serviceClient()
    if (createdUserIds.length > 0) {
        await service
            .from('organizer_profiles')
            .delete()
            .in('id', createdUserIds)
    }
    for (const id of createdUserIds) {
        await service.auth.admin.deleteUser(id)
    }
})

test('organizer journey (#215)', async ({ organizerPage: page, browser }) => {
    test.setTimeout(120_000)

    // Shared between steps
    let eventId = ''
    let invitationId = ''
    let additionalAttendeeId = ''

    // Give the freshly issued login token a moment before first use
    await page.waitForTimeout(3000)

    await test.step('1. Organizer A creates and publishes event', async () => {
        // Retry until the organizer page is usable; the login token can be
        // rejected right after it is issued
        await expect(async () => {
            await page.goto('/organizer')
            await expect(
                page.getByRole('button', { name: 'Create event' }),
            ).toBeVisible({ timeout: 8_000 })
        }).toPass({ timeout: 60_000 })
        await page.getByRole('button', { name: 'Create event' }).click()

        // Screen 1: Basics
        await page.getByRole('textbox', { name: 'Event title *' }).fill(title)
        await page.getByRole('textbox', { name: 'Event slug *' }).fill(slug)
        await page
            .getByRole('textbox', { name: 'Description' })
            .fill('E2E test event')
        await page.getByRole('button', { name: 'Continue' }).click()

        // Screen 2: Schedule and location
        await page.getByRole('textbox', { name: 'Starts *' }).fill(dt(7, 17))
        await page.getByRole('textbox', { name: 'Ends *' }).fill(dt(7, 22))
        await page
            .getByRole('textbox', { name: 'RSVP deadline *' })
            .fill(dt(5, 23))
        await page.getByRole('textbox', { name: 'City' }).fill('Baybay City')
        await page.getByRole('textbox', { name: 'Venue' }).fill('RDE Hall')
        await page.getByRole('button', { name: 'Continue' }).click()

        // Screen 3: Capacity & rules
        await page
            .getByRole('spinbutton', { name: 'Total capacity *' })
            .fill('300')
        await page.getByRole('button', { name: 'Continue' }).click()

        // Screen 4: Review. Create, expect 201
        const [createRes] = await Promise.all([
            page.waitForResponse(
                (r) =>
                    r.url().includes('/rest/v1/events') &&
                    r.request().method() === 'POST',
            ),
            page.getByRole('button', { name: 'Create event' }).click(),
        ])
        expect(createRes.status()).toBe(201)

        // Publish: Edit event -> Status = published -> Save changes
        await page.getByRole('button', { name: 'Edit event' }).click()
        await page.getByLabel('Status').selectOption('published')
        const [patchRes] = await Promise.all([
            page.waitForResponse(
                (r) =>
                    r.url().includes('/rest/v1/events') &&
                    r.request().method() === 'PATCH',
            ),
            page.getByRole('button', { name: 'Save changes' }).click(),
        ])
        expect(patchRes.ok()).toBeTruthy()

        // Persistence: reload, then check the stored row
        await page.reload()
        await expect(page.getByText('published').first()).toBeVisible({
            timeout: 15_000,
        })
        const rows = await dbSelect<{ id: string; status: string }>('events', {
            slug: `eq.${slug}`,
            select: 'id,status',
        })
        expect(rows).toHaveLength(1)
        expect(rows[0].status).toBe('published')
        eventId = rows[0].id
    })

    await test.step('2. Organizer A invites Guest A', async () => {
        await page.getByRole('button', { name: 'Add Invitation' }).click()
        await page.getByLabel('Guest ID').fill(GUEST_A_ID)
        await page
            .getByRole('spinbutton', { name: 'Party size' })
            .fill(String(PARTY_LIMIT))

        const [inviteRes] = await Promise.all([
            page.waitForResponse(
                (r) =>
                    r.url().includes('/rest/v1/invitations') &&
                    r.request().method() === 'POST',
            ),
            page.getByRole('button', { name: 'Save invitation' }).click(),
        ])
        expect(inviteRes.status()).toBe(201)
        await expect(page.getByText('Synthetic Guest').first()).toBeVisible()

        // Stored invitation: right event, right guest, right Party Size Limit
        const invitations = await dbSelect<{
            id: string
            guest_id: string
            status: string
            max_party_size: number
        }>('invitations', {
            event_id: `eq.${eventId}`,
            select: 'id,guest_id,status,max_party_size',
        })
        expect(invitations).toHaveLength(1)
        expect(invitations[0].guest_id).toBe(GUEST_A_ID)
        expect(invitations[0].status).toBe('pending')
        expect(invitations[0].max_party_size).toBe(PARTY_LIMIT)
        invitationId = invitations[0].id
    })

    await test.step('Fixtures: headcount request, Staff A, Organizer B', async () => {
        await dbInsert('headcount_increase_requests', {
            invitation_id: invitationId,
            requested_additional_heads: EXTRA_HEADS,
            note: 'e2e headcount request',
            status: 'pending',
        })

        // Staff A: a fresh user, so the seeded staff row is never touched
        const staffAEmail = `e2e-staff-a-${tag}@example.com`
        const staffAId = await createAuthUser(
            staffAEmail,
            'staff',
            `E2E Staff A ${tag}`,
        )
        await dbInsert('checkin_assignments', {
            event_id: eventId,
            staff_email: staffAEmail,
            auth_user_id: staffAId,
            invited_by: SEEDED_USERS.organizer.id,
            status: 'active',
        })

        // Organizer B: active profile and a separate event
        const orgBEmail = `e2e-org-b-${tag}@example.com`
        const orgBId = await createAuthUser(
            orgBEmail,
            'organizer',
            `E2E Organizer B ${tag}`,
        )
        const { error: profileError } = await serviceClient()
            .from('organizer_profiles')
            .upsert({
                id: orgBId,
                email: orgBEmail,
                full_name: `E2E Organizer B ${tag}`,
                status: 'active',
            })
        if (profileError) {
            throw new Error(
                `Organizer B profile failed: ${profileError.message}`,
            )
        }

        orgBEventId = randomUUID()
        await dbInsert('events', {
            id: orgBEventId,
            organizer_id: orgBId,
            title: `E2E Private Event B ${tag}`,
            slug: `e2e-private-b-${tag}`,
            description: 'Owned by Organizer B',
            starts_at: new Date(Date.now() + 7 * 864e5).toISOString(),
            ends_at: new Date(
                Date.now() + 7 * 864e5 + 5 * 36e5,
            ).toISOString(),
            rsvp_deadline: new Date(Date.now() + 5 * 864e5).toISOString(),
            capacity: 50,
            visibility_mode: 'invite_only',
            status: 'published',
        })
    })

    await test.step('3. Guest A accepts the RSVP and adds an Additional Attendee', async () => {
        const appBaseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000'
        const additionalName = `Additional ${tag}`

        // Separate browser context: Guest A never shares storage with Organizer A
        const guestState = await createStorageStateForCredentials(
            'guest',
            SEEDED_USERS.guest.email,
            TEST_PASSWORD,
            appBaseURL,
        )
        const guestContext = await browser.newContext({
            baseURL: appBaseURL,
            storageState: guestState,
        })
        try {
            const guestPage = await guestContext.newPage()
            await guestPage.goto(`/guest/invitations/${invitationId}`)
            await expect(
                guestPage.getByRole('heading', { name: title }),
            ).toBeVisible({ timeout: 15_000 })

            // Accept the RSVP
            const rsvpResponse = guestPage.waitForResponse(
                (r) =>
                    r.url().includes('/rest/v1/invitations') &&
                    r.request().method() === 'PATCH',
            )
            await guestPage.getByRole('radio', { name: /Attending/i }).click()
            await guestPage.getByRole('button', { name: 'Save RSVP' }).click()
            expect((await rsvpResponse).ok()).toBe(true)
            await expect(
                guestPage.getByRole('button', { name: 'Add Member' }),
            ).toBeEnabled()

            // Submit one Additional Attendee
            const addResponse = guestPage.waitForResponse(
                (r) =>
                    r.url().includes('/rest/v1/attendees') &&
                    r.request().method() === 'POST',
            )
            await guestPage.getByRole('button', { name: 'Add Member' }).click()
            const dialog = guestPage.getByRole('dialog', {
                name: 'Add Party Member',
            })
            await dialog
                .getByRole('textbox', { name: 'Full name' })
                .fill(additionalName)
            await dialog
                .getByRole('button', { name: 'Submit Attendee' })
                .click()
            expect((await addResponse).status()).toBe(201)
        } finally {
            await guestContext.close()
        }

        // Stored state: RSVP accepted, Additional Attendee pending
        const invitations = await dbSelect<{ status: string }>('invitations', {
            id: `eq.${invitationId}`,
            select: 'status',
        })
        expect(invitations[0].status).toBe('accepted')

        const attendees = await dbSelect<{
            id: string
            full_name: string
            status: string
            is_primary: boolean
        }>('attendees', {
            invitation_id: `eq.${invitationId}`,
            select: 'id,full_name,status,is_primary',
        })
        const additional = attendees.find((a) => !a.is_primary)
        expect(additional?.full_name).toBe(additionalName)
        expect(additional?.status).toBe('pending')
        additionalAttendeeId = additional!.id

        // Organizer A reads it back through real RLS (their own token, not
        // the service role) and sees only rows scoped to Event A
        const { supabaseURL, anonKey } = getSupabaseConfig()
        const organizerSession = await signInRole('organizer')
        const visible = await fetch(
            new URL(
                `/rest/v1/attendees?invitation_id=eq.${invitationId}&select=id,full_name,status,invitation_id`,
                supabaseURL,
            ),
            {
                headers: {
                    apikey: anonKey,
                    Authorization: `Bearer ${organizerSession.access_token}`,
                },
            },
        )
        expect(visible.ok).toBe(true)
        const visibleRows = (await visible.json()) as Array<{
            id: string
            invitation_id: string
        }>
        expect(visibleRows.some((r) => r.id === additionalAttendeeId)).toBe(true)
        expect(
            visibleRows.every((r) => r.invitation_id === invitationId),
        ).toBe(true)
    })

    let issuedQrToken = ''

    await test.step('4. Organizer A approves the attendee and the headcount request', async () => {
        const { supabaseURL, anonKey } = getSupabaseConfig()
        const session = await signInRole('organizer')
        const headers = {
            apikey: anonKey,
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
        }

        // Headcount Increase Request: approve it
        const [request] = await dbSelect<{ id: string }>(
            'headcount_increase_requests',
            { invitation_id: `eq.${invitationId}`, select: 'id' },
        )
        expect(request).toBeTruthy()
        const headcountRes = await fetch(
            new URL(
                `/functions/v1/headcount-requests/${request.id}/decision`,
                supabaseURL,
            ),
            {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    decision: 'approve',
                    reason: 'Approved for the E2E run.',
                }),
            },
        )
        expect(
            headcountRes.status,
            `headcount decision: ${await headcountRes.clone().text()}`,
        ).toBe(200)

        // Party Size Limit went up by the requested amount
        const [invitation] = await dbSelect<{ max_party_size: number }>(
            'invitations',
            { id: `eq.${invitationId}`, select: 'max_party_size' },
        )
        expect(invitation.max_party_size).toBe(PARTY_LIMIT + EXTRA_HEADS)

        // Additional Attendee: approve it
        const attendeeRes = await fetch(
            new URL(
                `/functions/v1/attendees/${additionalAttendeeId}/decision`,
                supabaseURL,
            ),
            {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    decision: 'approve',
                    override_capacity: false,
                }),
            },
        )
        expect(
            attendeeRes.status,
            `attendee decision: ${await attendeeRes.clone().text()}`,
        ).toBe(200)
        const payload = (await attendeeRes.json()) as {
            attendee: { status: string; qr_token: string | null }
        }
        expect(payload.attendee.status).toBe('approved')
        expect(typeof payload.attendee.qr_token).toBe('string')

        // Persisted: the stored attendee has the same issued token
        const [stored] = await dbSelect<{
            status: string
            qr_token: string | null
        }>('attendees', {
            id: `eq.${additionalAttendeeId}`,
            select: 'status,qr_token',
        })
        expect(stored.status).toBe('approved')
        expect(stored.qr_token).toBe(payload.attendee.qr_token)
        issuedQrToken = stored.qr_token!
    })
})
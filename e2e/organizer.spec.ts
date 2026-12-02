import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { test, expect } from './fixtures.js'
import { getSupabaseConfig, SEEDED_USERS } from './helpers/auth.js'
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

test('organizer journey (#215)', async ({ organizerPage: page }) => {
    test.setTimeout(120_000)

    // Shared between steps
    let eventId = ''
    let invitationId = ''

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
})

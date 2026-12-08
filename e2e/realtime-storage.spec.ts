import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { test, expect } from './fixtures.js'
import {
    createLocalRoleStorageState,
    getSupabaseConfig,
} from './helpers/auth.js'
import { createServiceClient } from './helpers/db.js'

const SEEDED_EVENT_1_ID = '55555555-5555-5555-5555-555555555551'
const SEEDED_ATTENDEE_JOHN_ID = '77777777-7777-7777-7777-777777777773'
const SEEDED_STAFF_USER_ID = '44444444-4444-4444-4444-444444444444'
const SEEDED_ORGANIZER_1_ID = '11111111-1111-1111-1111-111111111111'
const SEEDED_GUEST_USER_ID = '33333333-3333-3333-3333-333333333333'
const SEEDED_PASSWORD = 'password123'

// Minimal valid 1x1 transparent PNG
const ONE_BY_ONE_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
)

function createAnonClient(): SupabaseClient {
    const { supabaseURL, anonKey } = getSupabaseConfig()
    return createClient(supabaseURL.origin, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
    })
}

async function createSignedInClient(email: string): Promise<SupabaseClient> {
    const client = createAnonClient()
    const { error } = await client.auth.signInWithPassword({
        email,
        password: SEEDED_PASSWORD,
    })
    if (error) {
        throw new Error(`Failed signing in ${email}: ${error.message}`)
    }
    return client
}

test.describe('Supabase Realtime & Storage verification (#213)', () => {
    // Realtime tests share and mutate SEEDED_ATTENDEE_JOHN_ID.
    test.describe.configure({ mode: 'serial', timeout: 60_000 })

    test('live check-in broadcast updates Organizer attendance dashboard without page reload', async ({
        organizerPage,
    }) => {
        const service = createServiceClient()

        // Ensure John Doe starts unchecked-in
        const { error: resetErr } = await service
            .from('attendees')
            .update({
                checked_in: false,
                checked_in_at: null,
                checked_in_by: null,
            })
            .eq('id', SEEDED_ATTENDEE_JOHN_ID)
        expect(resetErr).toBeNull()

        try {
            await organizerPage.goto(
                `/organizer/events/${SEEDED_EVENT_1_ID}?tab=attendance`,
            )

            const checkedInCounter = organizerPage.getByTestId(
                'attendance-checked-in-count',
            )
            await expect(checkedInCounter).toBeVisible({ timeout: 15_000 })
            const initialCountText = (await checkedInCounter.textContent())?.trim()
            const initialCount = Number(initialCountText ?? '0')

            const johnRow = organizerPage.locator('tr', { hasText: 'John Doe' })
            await expect(johnRow).toContainText('Not checked in')

            // Wait for the private Realtime channel to report SUBSCRIBED before triggering check-in
            await expect(checkedInCounter).toHaveAttribute(
                'data-realtime-status',
                'SUBSCRIBED',
                { timeout: 10_000 },
            )

            // Invoke the exact atomic RPC used by POST /functions/v1/checkin/scan
            const { data: rpcData, error: rpcError } = await service.rpc(
                'record_attendee_check_in',
                {
                    p_attendee_id: SEEDED_ATTENDEE_JOHN_ID,
                    p_event_id: SEEDED_EVENT_1_ID,
                    p_auth_user_id: SEEDED_STAFF_USER_ID,
                    p_actor_type: 'check_in_staff',
                    p_actor_id: SEEDED_STAFF_USER_ID,
                },
            )
            expect(rpcError).toBeNull()
            expect(rpcData).toBeTruthy()

            // Must update well before the 30s polling interval without manual reload
            await expect(checkedInCounter).toHaveText(String(initialCount + 1), {
                timeout: 8_000,
            })
            await expect(johnRow).toContainText('Checked in', { timeout: 8_000 })
        } finally {
            await service
                .from('attendees')
                .update({
                    checked_in: false,
                    checked_in_at: null,
                    checked_in_by: null,
                })
                .eq('id', SEEDED_ATTENDEE_JOHN_ID)
        }
    })

    test('Realtime private channel RLS isolates attendance broadcasts to the event organizer', async () => {
        const service = createServiceClient()
        const org1 = await createSignedInClient('organizer@example.com')
        const org2 = await createSignedInClient('organizer2@example.com')

        const topic = `broadcast:attendance:${SEEDED_EVENT_1_ID}`
        const org1Payloads: unknown[] = []
        const org2Payloads: unknown[] = []

        await org1.realtime.setAuth()
        await org2.realtime.setAuth()

        let org1Status = ''
        let org2Status = ''

        const ch1 = org1
            .channel(topic, { config: { private: true } })
            .on('broadcast', { event: 'check-in' }, (msg) => {
                org1Payloads.push(msg.payload)
            })

        const ch2 = org2
            .channel(topic, { config: { private: true } })
            .on('broadcast', { event: 'check-in' }, (msg) => {
                org2Payloads.push(msg.payload)
            })

        try {
            await service
                .from('attendees')
                .update({
                    checked_in: false,
                    checked_in_at: null,
                    checked_in_by: null,
                })
                .eq('id', SEEDED_ATTENDEE_JOHN_ID)

            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(
                    () => reject(new Error(`org1 failed to subscribe (status=${org1Status})`)),
                    10_000,
                )
                ch1.subscribe((status) => {
                    org1Status = status
                    if (status === 'SUBSCRIBED') {
                        clearTimeout(timer)
                        resolve()
                    }
                })
            })

            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(
                    () =>
                        reject(
                            new Error(
                                `org2 did not receive a terminal channel status (status=${org2Status})`,
                            ),
                        ),
                    10_000,
                )
                ch2.subscribe((status) => {
                    org2Status = status
                    if (
                        status === 'SUBSCRIBED' ||
                        status === 'CHANNEL_ERROR' ||
                        status === 'CLOSED' ||
                        status === 'TIMED_OUT'
                    ) {
                        clearTimeout(timer)
                        resolve()
                    }
                })
            })

            expect(org1Status).toBe('SUBSCRIBED')
            expect(['CHANNEL_ERROR', 'CLOSED', 'TIMED_OUT']).toContain(org2Status)

            const { error: rpcError } = await service.rpc(
                'record_attendee_check_in',
                {
                    p_attendee_id: SEEDED_ATTENDEE_JOHN_ID,
                    p_event_id: SEEDED_EVENT_1_ID,
                    p_auth_user_id: SEEDED_STAFF_USER_ID,
                    p_actor_type: 'check_in_staff',
                    p_actor_id: SEEDED_STAFF_USER_ID,
                },
            )
            expect(rpcError).toBeNull()

            await expect
                .poll(() => org1Payloads.length, { timeout: 8_000 })
                .toBeGreaterThanOrEqual(1)
            expect(org2Payloads).toHaveLength(0)
        } finally {
            await org1.removeChannel(ch1)
            await org2.removeChannel(ch2)
            await service
                .from('attendees')
                .update({
                    checked_in: false,
                    checked_in_at: null,
                    checked_in_by: null,
                })
                .eq('id', SEEDED_ATTENDEE_JOHN_ID)
        }
    })

    test('invitation-designs allows public reads and organizer writes while denying cross-organizer and anon writes', async ({
        page,
    }) => {
        const org1 = await createSignedInClient('organizer@example.com')
        const org2 = await createSignedInClient('organizer2@example.com')
        const anon = createAnonClient()

        const objectPath = `${SEEDED_EVENT_1_ID}/e2e-gallery-${Date.now()}.png`
        const forbiddenPath = `${SEEDED_EVENT_1_ID}/e2e-forbidden-${Date.now()}.png`

        try {
            // 1. Event organizer can upload into own <event_id>/ folder
            const { error: uploadErr } = await org1.storage
                .from('invitation-designs')
                .upload(objectPath, ONE_BY_ONE_PNG, {
                    contentType: 'image/png',
                    upsert: true,
                })
            expect(uploadErr).toBeNull()

            // 2. Cross-organizer and unauthenticated uploads are denied by Storage RLS
            const { error: org2Err } = await org2.storage
                .from('invitation-designs')
                .upload(forbiddenPath, ONE_BY_ONE_PNG, {
                    contentType: 'image/png',
                })
            expect(org2Err).not.toBeNull()

            const { error: anonErr } = await anon.storage
                .from('invitation-designs')
                .upload(forbiddenPath, ONE_BY_ONE_PNG, {
                    contentType: 'image/png',
                })
            expect(anonErr).not.toBeNull()

            // 3. Public URL resolves and renders cleanly in a browser <img>
            const { data: publicUrlData } = anon.storage
                .from('invitation-designs')
                .getPublicUrl(objectPath)
            const response = await fetch(publicUrlData.publicUrl)
            expect(response.status).toBe(200)
            expect(response.headers.get('content-type')).toContain('image/png')

            await page.setContent(
                `<img id="gallery-img" src="${publicUrlData.publicUrl}" alt="Gallery" />`,
            )
            const naturalWidth = await page
                .locator('#gallery-img')
                .evaluate((img: HTMLImageElement) => img.naturalWidth)
            expect(naturalWidth).toBe(1)
        } finally {
            await org1.storage.from('invitation-designs').remove([objectPath])
        }
    })

    test('organizer Design tab uploads a gallery image to invitation-designs and renders its thumbnail (#281)', async ({
        organizerPage,
    }) => {
        const service = createServiceClient()
        const caption = `E2E Gallery Upload ${Date.now()}`
        let uploadedStoragePath: string | null = null

        try {
            await organizerPage.goto(
                `/organizer/events/${SEEDED_EVENT_1_ID}?tab=design`,
            )

            await organizerPage
                .getByRole('button', { name: /^add image$/i })
                .click()

            await organizerPage.locator('#add-image-file').setInputFiles({
                name: 'e2e-gallery-upload.png',
                mimeType: 'image/png',
                buffer: ONE_BY_ONE_PNG,
            })
            await organizerPage.getByLabel(/caption/i).fill(caption)

            const dialog = organizerPage.getByRole('dialog')
            await dialog.getByRole('button', { name: /^add image$/i }).click()

            const row = organizerPage.locator('tr', { hasText: caption })
            await expect(row).toBeVisible({ timeout: 15_000 })

            const thumbnail = row.locator('img')
            await expect(thumbnail).toBeVisible({ timeout: 10_000 })
            await expect
                .poll(async () =>
                    thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth),
                )
                .toBeGreaterThan(0)

            const { data: rows } = await service
                .from('invitation_images')
                .select('id, storage_path')
                .eq('event_id', SEEDED_EVENT_1_ID)
                .eq('caption', caption)
            uploadedStoragePath = rows?.[0]?.storage_path ?? null
            expect(uploadedStoragePath).toMatch(
                new RegExp(`^${SEEDED_EVENT_1_ID}/.*e2e-gallery-upload\\.png$`),
            )
        } finally {
            const { data: rowsToClean } = await service
                .from('invitation_images')
                .select('storage_path')
                .eq('event_id', SEEDED_EVENT_1_ID)
                .eq('caption', caption)
            const pathsToRemove = Array.from(
                new Set(
                    [
                        uploadedStoragePath,
                        ...(rowsToClean?.map((row) => row.storage_path) ?? []),
                    ].filter((path): path is string => Boolean(path)),
                ),
            )
            await service
                .from('invitation_images')
                .delete()
                .eq('event_id', SEEDED_EVENT_1_ID)
                .eq('caption', caption)
            if (pathsToRemove.length > 0) {
                await service.storage
                    .from('invitation-designs')
                    .remove(pathsToRemove)
            }
        }
    })

    test('invitation-html signed URLs succeed for authorized roles on passed HTML and fail closed otherwise', async ({
        browser,
        organizerPage,
    }) => {
        const service = createServiceClient()
        const org1 = await createSignedInClient('organizer@example.com')
        const org2 = await createSignedInClient('organizer2@example.com')
        const guest = await createSignedInClient('guest@example.com')
        const staff = await createSignedInClient('staff@example.com')
        const admin = await createSignedInClient('admin@example.com')
        const anon = createAnonClient()

        const suffix = Date.now()
        const passedEventId = crypto.randomUUID()
        const pendingEventId = crypto.randomUUID()
        const passedPath = `${passedEventId}/invitation.html`
        const pendingPath = `${pendingEventId}/pending.html`
        const htmlBody = '<!doctype html><html><body><h1>EIRMIS Verified HTML</h1></body></html>'

        const { data: guestRow, error: guestLookupErr } = await service
            .from('guests')
            .select('id')
            .eq('auth_user_id', SEEDED_GUEST_USER_ID)
            .single()
        expect(guestLookupErr).toBeNull()

        let guestContext: Awaited<ReturnType<typeof browser.newContext>> | null =
            null
        try {
            // Create two isolated events owned by organizer 1
            const startsAt = new Date(Date.now() + 86_400_000 * 2).toISOString()
            const endsAt = new Date(Date.now() + 86_400_000 * 3).toISOString()
            const rsvpDeadline = new Date(Date.now() + 86_400_000).toISOString()

            const { error: eventErr } = await service.from('events').insert([
                {
                    id: passedEventId,
                    organizer_id: SEEDED_ORGANIZER_1_ID,
                    title: `E2E Passed HTML ${suffix}`,
                    slug: `e2e-passed-html-${suffix}`,
                    starts_at: startsAt,
                    ends_at: endsAt,
                    rsvp_deadline: rsvpDeadline,
                    capacity: 20,
                    visibility_mode: 'invite_only',
                    status: 'published',
                },
                {
                    id: pendingEventId,
                    organizer_id: SEEDED_ORGANIZER_1_ID,
                    title: `E2E Pending HTML ${suffix}`,
                    slug: `e2e-pending-html-${suffix}`,
                    starts_at: startsAt,
                    ends_at: endsAt,
                    rsvp_deadline: rsvpDeadline,
                    capacity: 20,
                    visibility_mode: 'invite_only',
                    status: 'published',
                },
            ])
            expect(eventErr).toBeNull()

            // Invite seeded guest to both events
            const { data: insertedInvitations, error: invErr } = await service
                .from('invitations')
                .insert([
                    {
                        event_id: passedEventId,
                        guest_id: guestRow!.id,
                        status: 'accepted',
                        party_size: 1,
                    },
                    {
                        event_id: pendingEventId,
                        guest_id: guestRow!.id,
                        status: 'accepted',
                        party_size: 1,
                    },
                ])
                .select('id, event_id')
            expect(invErr).toBeNull()
            const passedInvitationId = insertedInvitations?.find(
                (item) => item.event_id === passedEventId,
            )?.id
            const pendingInvitationId = insertedInvitations?.find(
                (item) => item.event_id === pendingEventId,
            )?.id
            expect(passedInvitationId).toBeTruthy()
            expect(pendingInvitationId).toBeTruthy()

            // Upload HTML files into private bucket via service_role
            const { error: up1 } = await service.storage
                .from('invitation-html')
                .upload(passedPath, Buffer.from(htmlBody, 'utf8'), {
                    contentType: 'text/html',
                    upsert: true,
                })
            expect(up1).toBeNull()

            const { error: up2 } = await service.storage
                .from('invitation-html')
                .upload(pendingPath, Buffer.from(htmlBody, 'utf8'), {
                    contentType: 'text/html',
                    upsert: true,
                })
            expect(up2).toBeNull()

            // Record invitation_designs rows (one passed, one pending)
            const { error: designErr } = await service
                .from('invitation_designs')
                .insert([
                    {
                        event_id: passedEventId,
                        design_type: 'html',
                        html_storage_path: passedPath,
                        validation_status: 'passed',
                    },
                    {
                        event_id: pendingEventId,
                        design_type: 'html',
                        html_storage_path: pendingPath,
                        validation_status: 'pending',
                    },
                ])
            expect(designErr).toBeNull()

            // 1. Direct unauthenticated access fails closed
            const { supabaseURL } = getSupabaseConfig()
            const url = supabaseURL.origin
            const directPublicRes = await fetch(
                `${url}/storage/v1/object/public/invitation-html/${passedPath}`,
            )
            expect(directPublicRes.ok).toBe(false)

            const directAuthRes = await fetch(
                `${url}/storage/v1/object/authenticated/invitation-html/${passedPath}`,
            )
            expect(directAuthRes.ok).toBe(false)

            // 2. Authorized roles (event organizer & invited guest) can mint signed URLs for passed HTML
            for (const client of [org1, guest]) {
                const { data, error } = await client.storage
                    .from('invitation-html')
                    .createSignedUrl(passedPath, 300)
                expect(error).toBeNull()
                expect(data?.signedUrl).toBeTruthy()

                const htmlRes = await fetch(data!.signedUrl)
                expect(htmlRes.status).toBe(200)
                // Supabase Storage rewrites text/html signed responses to text/plain for XSS protection.
                expect(htmlRes.headers.get('content-type')).toMatch(
                    /^text\/(html|plain)\b/i,
                )
                expect(await htmlRes.text()).toContain('EIRMIS Verified HTML')
            }

            // 3. Unauthorized callers (anon, cross-organizer, check-in staff, admin) are denied
            for (const client of [anon, org2, staff, admin]) {
                const { data, error } = await client.storage
                    .from('invitation-html')
                    .createSignedUrl(passedPath, 300)
                expect(error).not.toBeNull()
                expect(data).toBeNull()
            }

            // 4. Pending (unscanned) HTML is denied even to the event organizer and invited guest
            for (const client of [org1, guest]) {
                const { data, error } = await client.storage
                    .from('invitation-html')
                    .createSignedUrl(pendingPath, 300)
                expect(error).not.toBeNull()
                expect(data).toBeNull()
            }

            // 5. Organizer Design tab renders passed HTML Invitation Design in sandboxed iframe (#281)
            await organizerPage.goto(
                `/organizer/events/${passedEventId}?tab=design`,
            )
            const orgIframe = organizerPage.locator(
                'iframe[title="HTML Invitation Design preview"]',
            )
            await expect(orgIframe).toBeVisible({ timeout: 15_000 })
            await expect(orgIframe).toHaveAttribute('sandbox', '')
            await expect(
                organizerPage
                    .frameLocator('iframe[title="HTML Invitation Design preview"]')
                    .getByRole('heading', { name: 'EIRMIS Verified HTML' }),
            ).toBeVisible({ timeout: 10_000 })

            await organizerPage.goto(
                `/organizer/events/${pendingEventId}?tab=design`,
            )
            await expect(
                organizerPage.getByText(/preview becomes available once structural validation/i),
            ).toBeVisible({ timeout: 15_000 })
            await expect(
                organizerPage.locator('iframe[title="HTML Invitation Design preview"]'),
            ).toHaveCount(0)

            // 6. Invited guest InvitationDetailPage renders passed HTML Invitation Design in sandboxed iframe (#281)
            const guestStorageState = await createLocalRoleStorageState('guest')
            guestContext = await browser.newContext({
                baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000',
                storageState: guestStorageState,
            })
            const guestPage = await guestContext.newPage()
            await guestPage.goto(`/guest/invitations/${passedInvitationId}`)
            const guestIframe = guestPage.locator(
                'iframe[title*="HTML Invitation Design"]',
            )
            await expect(guestIframe).toBeVisible({ timeout: 15_000 })
            await expect(guestIframe).toHaveAttribute('sandbox', '')
            await expect(
                guestPage
                    .frameLocator('iframe[title*="HTML Invitation Design"]')
                    .getByRole('heading', { name: 'EIRMIS Verified HTML' }),
            ).toBeVisible({ timeout: 10_000 })

            await guestPage.goto(`/guest/invitations/${pendingInvitationId}`)
            await expect(
                guestPage.getByRole('heading', { name: /Your RSVP/i }),
            ).toBeVisible({ timeout: 15_000 })
            await expect(
                guestPage.locator('iframe[title*="HTML Invitation Design"]'),
            ).toHaveCount(0)
        } finally {
            await guestContext?.close()
            await service.storage
                .from('invitation-html')
                .remove([passedPath, pendingPath])
            await service
                .from('events')
                .delete()
                .in('id', [passedEventId, pendingEventId])
        }
    })
})

import type { APIRequestContext, APIResponse, Browser, Page } from '@playwright/test'
import { test, expect } from './fixtures.js'
import {
    createStorageStateForCredentials,
    getPendingOrganizerCredentials,
    getSupabaseConfig,
    signInRole,
    type E2ERole,
} from './helpers/auth.js'
import { LOCAL_APP_FALLBACK } from './helpers/env.js'
import { AdminPage } from './pages/admin.page.js'

const ORG_SETTINGS_ID = '00000000-0000-0000-0000-000000000001'
const EXPIRED_ADMIN_JWT =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIyMjIyMjIyMi0yMjIyLTIyMjItMjIyMi0yMjIyMjIyMjIyMjIiwiZXhwIjoxfQ.invalid-signature'

interface OrganizerProfileRow {
    id: string
    email: string
    full_name: string
    status: 'pending' | 'active'
    created_at: string
}

interface OrgSettingsRow {
    id: string
    org_name: string
    default_timezone: string
    default_capacity_ceiling: number
    sender_domain: string
    malware_sandbox_enabled: boolean
    self_registration_gate_enabled: boolean
}

function restHeaders(
    anonKey: string,
    accessToken?: string,
    extra: Record<string, string> = {},
): Record<string, string> {
    return {
        apikey: anonKey,
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...extra,
    }
}

function parseContentRangeTotal(contentRange: string | undefined): number {
    if (!contentRange) {
        throw new Error('Missing Content-Range header on count=exact response.')
    }
    const match = contentRange.match(/\/(\d+)$/)
    if (!match) {
        throw new Error(`Unexpected Content-Range format: ${contentRange}`)
    }
    return Number(match[1])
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

async function expectRlsWriteDenied(response: APIResponse): Promise<void> {
    if (response.status() === 200) {
        const mutated = (await response.json()) as unknown[]
        expect(mutated).toHaveLength(0)
    } else {
        expect([204, 401, 403]).toContain(response.status())
    }
}

async function withUserPage(
    browser: Browser,
    role: E2ERole,
    email: string,
    password: string,
    run: (page: Page) => Promise<void>,
): Promise<void> {
    const storageState = await createStorageStateForCredentials(
        role,
        email,
        password,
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

async function patchOrganizerStatus(
    request: APIRequestContext,
    accessToken: string | undefined,
    organizerId: string,
    status: string,
) {
    const { supabaseURL, anonKey } = getSupabaseConfig()
    return request.patch(
        new URL(
            `/rest/v1/organizer_profiles?id=eq.${organizerId}`,
            supabaseURL,
        ).toString(),
        {
            headers: restHeaders(anonKey, accessToken, {
                'Content-Type': 'application/json',
                Prefer: 'return=representation',
            }),
            data: { status },
        },
    )
}

async function fetchOrgSettings(
    request: APIRequestContext,
    accessToken: string,
): Promise<OrgSettingsRow> {
    const { supabaseURL, anonKey } = getSupabaseConfig()
    const response = await request.get(
        new URL(
            `/rest/v1/org_settings?id=eq.${ORG_SETTINGS_ID}`,
            supabaseURL,
        ).toString(),
        { headers: restHeaders(anonKey, accessToken) },
    )
    expect(response.status()).toBe(200)
    const rows = (await response.json()) as OrgSettingsRow[]
    expect(rows).toHaveLength(1)
    return rows[0]
}

async function patchOrgSettings(
    request: APIRequestContext,
    accessToken: string | undefined,
    payload: Partial<Omit<OrgSettingsRow, 'id'>>,
) {
    const { supabaseURL, anonKey } = getSupabaseConfig()
    return request.patch(
        new URL(
            `/rest/v1/org_settings?id=eq.${ORG_SETTINGS_ID}`,
            supabaseURL,
        ).toString(),
        {
            headers: restHeaders(anonKey, accessToken, {
                'Content-Type': 'application/json',
                Prefer: 'return=representation',
            }),
            data: payload,
        },
    )
}

test.describe('Admin portal E2E', () => {
    test.describe.configure({ mode: 'serial' })

    test('unauthenticated visit to admin routes redirects to sign-in prompt', async ({
        guestPage,
    }) => {
        await guestPage.goto('/admin')
        await expectSignInPromptVisible(guestPage)
        await expect(
            guestPage.getByRole('heading', { name: 'Organizer verification' }),
        ).toHaveCount(0)

        await guestPage.goto('/admin/settings')
        await expectSignInPromptVisible(guestPage)
        await expect(guestPage.locator('#org_name')).toHaveCount(0)
    })

    test('expired admin session in browser storage redirects to sign-in prompt', async ({
        browser,
    }) => {
        const { supabaseURL } = getSupabaseConfig()
        const appURL = new URL(process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK)
        const storageKey =
            process.env.E2E_AUTH_STORAGE_KEY ??
            `sb-${supabaseURL.hostname.split('.')[0]}-auth-token`

        const context = await browser.newContext({
            baseURL: appURL.origin,
            storageState: {
                cookies: [],
                origins: [
                    {
                        origin: appURL.origin,
                        localStorage: [
                            { name: 'eirmis.session.role', value: 'admin' },
                            {
                                name: storageKey,
                                value: JSON.stringify({
                                    access_token: EXPIRED_ADMIN_JWT,
                                    refresh_token: 'invalid-refresh-token',
                                    token_type: 'bearer',
                                    expires_in: 1,
                                    expires_at: 1,
                                    user: {
                                        id: '22222222-2222-2222-2222-222222222222',
                                        email: 'admin@example.com',
                                    },
                                }),
                            },
                        ],
                    },
                ],
            },
        })
        try {
            const page = await context.newPage()
            await page.goto('/admin')
            await expectSignInPromptVisible(page)
            await expect(
                page.getByRole('heading', { name: 'Organizer verification' }),
            ).toHaveCount(0)
        } finally {
            await context.close()
        }
    })

    test('loads admin profile and paginates >=21 pending organizers without duplicates or omissions', async ({
        adminPage,
        request,
    }) => {
        const admin = new AdminPage(adminPage)
        const adminSession = await signInRole('admin')
        const { supabaseURL, anonKey } = getSupabaseConfig()

        // Capture exact total pending organizer count via Content-Range
        const countRes = await request.get(
            new URL(
                '/rest/v1/organizer_profiles?status=eq.pending&select=id&limit=1',
                supabaseURL,
            ).toString(),
            {
                headers: restHeaders(anonKey, adminSession.access_token, {
                    Prefer: 'count=exact',
                }),
            },
        )
        expect([200, 206]).toContain(countRes.status())
        const totalPendingCount = parseContentRangeTotal(
            countRes.headers()['content-range'],
        )
        expect(totalPendingCount).toBeGreaterThanOrEqual(21)

        const adminProfileResponsePromise = adminPage.waitForResponse(
            (res) =>
                res.url().includes('/rest/v1/admin_profiles') &&
                res.request().method() === 'GET',
        )
        const page0ResponsePromise = adminPage.waitForResponse(
            (res) =>
                res.url().includes('/rest/v1/organizer_profiles') &&
                res.url().includes('limit=20') &&
                res.url().includes('offset=0') &&
                res.request().method() === 'GET',
        )

        await admin.gotoVerificationQueue()

        const adminProfileResponse = await adminProfileResponsePromise
        expect(adminProfileResponse.status()).toBe(200)

        const page0Response = await page0ResponsePromise
        expect(page0Response.status()).toBe(200)
        const page0ApiRows = (await page0Response.json()) as OrganizerProfileRow[]
        expect(page0ApiRows).toHaveLength(20)

        // Verify no unrelated event or guest data leaks into the Admin UI
        const pageBodyText = await adminPage.locator('body').innerText()
        expect(pageBodyText).not.toContain('Annual Gala 2026')
        expect(pageBodyText).not.toContain('guest@example.com')
        expect(pageBodyText).not.toContain('Jane Doe')

        // Page 1 UI checks
        await expect(admin.pageIndicator).toHaveText('Page 1')
        await expect(admin.previousButton).toBeDisabled()
        await expect(admin.nextButton).toBeEnabled()
        const page1UiEmails = await admin.getVisibleEmails()
        expect(page1UiEmails).toHaveLength(20)
        expect(new Set(page1UiEmails).size).toBe(20)

        // Navigate to Page 2 (limit=20, offset=20)
        const page1ResponsePromise = adminPage.waitForResponse(
            (res) =>
                res.url().includes('/rest/v1/organizer_profiles') &&
                res.url().includes('limit=20') &&
                res.url().includes('offset=20') &&
                res.request().method() === 'GET',
        )
        await admin.nextButton.click()

        const page1Response = await page1ResponsePromise
        expect(page1Response.status()).toBe(200)
        const page1ApiRows = (await page1Response.json()) as OrganizerProfileRow[]
        const expectedPage2Count = Math.min(20, totalPendingCount - 20)
        expect(page1ApiRows).toHaveLength(expectedPage2Count)

        await expect(adminPage).toHaveURL(/page=1/)
        await expect(admin.pageIndicator).toHaveText('Page 2')
        await expect(admin.previousButton).toBeEnabled()

        const page2UiEmails = await admin.getVisibleEmails()
        expect(page2UiEmails).toHaveLength(expectedPage2Count)

        // No duplicates or omissions across pages
        const page1Set = new Set(page1UiEmails)
        for (const email of page2UiEmails) {
            expect(page1Set.has(email)).toBe(false)
        }
        const combinedUniqueIds = new Set([
            ...page0ApiRows.map((row) => row.id),
            ...page1ApiRows.map((row) => row.id),
        ])
        expect(combinedUniqueIds.size).toBe(20 + expectedPage2Count)
        if (totalPendingCount <= 40) {
            expect(combinedUniqueIds.size).toBe(totalPendingCount)
        }

        // Cross-check deterministic ordering via direct PostgREST queries
        const orderedPage0Res = await request.get(
            new URL(
                '/rest/v1/organizer_profiles?status=eq.pending&limit=20&offset=0&order=created_at.desc,id.asc',
                supabaseURL,
            ).toString(),
            { headers: restHeaders(anonKey, adminSession.access_token) },
        )
        const orderedPage1Res = await request.get(
            new URL(
                '/rest/v1/organizer_profiles?status=eq.pending&limit=20&offset=20&order=created_at.desc,id.asc',
                supabaseURL,
            ).toString(),
            { headers: restHeaders(anonKey, adminSession.access_token) },
        )
        expect(orderedPage0Res.status()).toBe(200)
        expect(orderedPage1Res.status()).toBe(200)
        const ordered0 = (await orderedPage0Res.json()) as OrganizerProfileRow[]
        const ordered1 = (await orderedPage1Res.json()) as OrganizerProfileRow[]
        const orderedUnique = new Set([
            ...ordered0.map((r) => r.id),
            ...ordered1.map((r) => r.id),
        ])
        expect(orderedUnique.size).toBe(20 + expectedPage2Count)
    })

    test('activates a pending organizer and grants Organizer portal access', async ({
        adminPage,
        browser,
        request,
    }) => {
        const admin = new AdminPage(adminPage)
        const pendingOrg = getPendingOrganizerCredentials()
        const adminSession = await signInRole('admin')

        // Before activation: pending organizer is blocked from /organizer
        await withUserPage(
            browser,
            'organizer',
            pendingOrg.email,
            pendingOrg.password,
            async (page) => {
                await page.goto('/organizer')
                await expect(page).toHaveURL(/\/pending-verification/)
                await expect(
                    page.getByText(
                        /Your organizer account is awaiting verification/i,
                    ),
                ).toBeVisible()
            },
        )

        try {
            await admin.gotoVerificationQueue()
            await admin.locateOrganizerRow(pendingOrg.email)

            const patchResponsePromise = adminPage.waitForResponse(
                (res) =>
                    res.url().includes('/rest/v1/organizer_profiles') &&
                    res.url().includes(`id=eq.${pendingOrg.id}`) &&
                    res.request().method() === 'PATCH',
            )

            await admin.approveOrganizerByEmail(pendingOrg.email)

            const patchResponse = await patchResponsePromise
            expect([200, 204]).toContain(patchResponse.status())
            if (patchResponse.status() === 200) {
                const updated = (await patchResponse.json()) as
                    | OrganizerProfileRow
                    | OrganizerProfileRow[]
                const record = Array.isArray(updated) ? updated[0] : updated
                expect(record.status).toBe('active')
            }

            // Item leaves pending queue and appears in active list
            await expect(admin.rowByEmail(pendingOrg.email)).toHaveCount(0)
            await admin.activeFilterButton.click()
            await expect(admin.rowByEmail(pendingOrg.email)).toBeVisible()

            // After activation: organizer can now access /organizer portal
            await withUserPage(
                browser,
                'organizer',
                pendingOrg.email,
                pendingOrg.password,
                async (page) => {
                    await page.goto('/organizer')
                    await expect(page).toHaveURL(/\/organizer/)
                    await expect(
                        page.getByRole('heading', { name: 'Your events' }),
                    ).toBeVisible()
                },
            )
        } finally {
            // Deterministic cleanup: revert activated organizer back to pending
            const revertResponse = await patchOrganizerStatus(
                request,
                adminSession.access_token,
                pendingOrg.id,
                'pending',
            )
            expect([200, 204]).toContain(revertResponse.status())
        }
    })

    test('updates organization settings and persists across reload', async ({
        adminPage,
        request,
    }) => {
        const admin = new AdminPage(adminPage)
        const adminSession = await signInRole('admin')
        const originalSettings = await fetchOrgSettings(
            request,
            adminSession.access_token,
        )

        const updatedOrgName = 'EIRMIS E2E Admin Test Org'
        const updatedCapacity =
            originalSettings.default_capacity_ceiling === 250 ? 275 : 250
        const updatedSenderDomain = 'e2e.invites.eirmis.org'

        try {
            await admin.gotoSettings()
            await expect(admin.orgNameInput).toHaveValue(
                originalSettings.org_name,
            )

            await admin.updateSettings({
                orgName: updatedOrgName,
                senderDomain: updatedSenderDomain,
                defaultCapacityCeiling: String(updatedCapacity),
            })

            const patchResponsePromise = adminPage.waitForResponse(
                (res) =>
                    res.url().includes('/rest/v1/org_settings') &&
                    res.request().method() === 'PATCH',
            )

            await expect(admin.saveSettingsButton).toBeEnabled()
            await admin.saveSettingsButton.click()

            const patchResponse = await patchResponsePromise
            expect([200, 204]).toContain(patchResponse.status())
            await expect(
                adminPage.getByText('You have unsaved changes.'),
            ).toBeHidden()

            // Reload and confirm persistence
            await adminPage.reload()
            await expect(admin.orgNameInput).toHaveValue(updatedOrgName, {
                timeout: 15_000,
            })
            await expect(admin.senderDomainInput).toHaveValue(
                updatedSenderDomain,
            )
            await expect(admin.defaultCapacityInput).toHaveValue(
                String(updatedCapacity),
            )
        } finally {
            // Deterministic cleanup: restore org_settings singleton
            const restoreResponse = await patchOrgSettings(
                request,
                adminSession.access_token,
                {
                    org_name: originalSettings.org_name,
                    default_timezone: originalSettings.default_timezone,
                    default_capacity_ceiling:
                        originalSettings.default_capacity_ceiling,
                    sender_domain: originalSettings.sender_domain,
                    malware_sandbox_enabled:
                        originalSettings.malware_sandbox_enabled,
                    self_registration_gate_enabled:
                        originalSettings.self_registration_gate_enabled,
                },
            )
            expect([200, 204]).toContain(restoreResponse.status())
        }
    })

    test('enforces admin privacy on guest, RSVP, attendee, and private event tables', async ({
        request,
    }) => {
        const { supabaseURL, anonKey } = getSupabaseConfig()
        const adminSession = await signInRole('admin')

        for (const table of [
            'guests',
            'invitations',
            'attendees',
            'headcount_increase_requests',
        ]) {
            const response = await request.get(
                new URL(`/rest/v1/${table}?select=id`, supabaseURL).toString(),
                { headers: restHeaders(anonKey, adminSession.access_token) },
            )
            if (response.status() === 200) {
                const rows = (await response.json()) as unknown[]
                expect(
                    rows,
                    `Admin must not see rows in ${table}`,
                ).toHaveLength(0)
            } else {
                expect([401, 403]).toContain(response.status())
            }
        }

        // Admin gets no privileged event visibility (only publicly listed open-registration published events)
        const adminEventsRes = await request.get(
            new URL(
                '/rest/v1/events?select=id,status,visibility_mode',
                supabaseURL,
            ).toString(),
            { headers: restHeaders(anonKey, adminSession.access_token) },
        )
        if (adminEventsRes.status() === 200) {
            const visibleEvents = (await adminEventsRes.json()) as Array<{
                id: string
                status: string
                visibility_mode: string
            }>
            for (const eventRow of visibleEvents) {
                expect(eventRow.visibility_mode).toBe('open_registration')
                expect(eventRow.status).toBe('published')
            }
        } else {
            expect([401, 403]).toContain(adminEventsRes.status())
        }
    })

    test('denies non-admin writes to organizer_profiles and org_settings and blocks /admin UI', async ({
        organizerPage,
        request,
    }) => {
        const { supabaseURL, anonKey } = getSupabaseConfig()
        const adminSession = await signInRole('admin')
        const organizerSession = await signInRole('organizer')
        const pendingOrg = getPendingOrganizerCredentials()

        // Non-admin write to organizer_profiles.status denied with no mutation
        const nonAdminStatusPatch = await patchOrganizerStatus(
            request,
            organizerSession.access_token,
            pendingOrg.id,
            'active',
        )
        await expectRlsWriteDenied(nonAdminStatusPatch)

        const verifyPendingRes = await request.get(
            new URL(
                `/rest/v1/organizer_profiles?id=eq.${pendingOrg.id}&select=id,status`,
                supabaseURL,
            ).toString(),
            { headers: restHeaders(anonKey, adminSession.access_token) },
        )
        expect(verifyPendingRes.status()).toBe(200)
        const pendingRows =
            (await verifyPendingRes.json()) as OrganizerProfileRow[]
        expect(pendingRows[0]?.status).toBe('pending')

        // Non-admin write to org_settings denied with no mutation
        const beforeSettings = await fetchOrgSettings(
            request,
            adminSession.access_token,
        )
        const nonAdminSettingsPatch = await patchOrgSettings(
            request,
            organizerSession.access_token,
            { org_name: 'Unauthorized Mutation Attempt' },
        )
        await expectRlsWriteDenied(nonAdminSettingsPatch)

        const afterSettings = await fetchOrgSettings(
            request,
            adminSession.access_token,
        )
        expect(afterSettings.org_name).toBe(beforeSettings.org_name)

        // Non-admin UI access to /admin and /admin/settings is forbidden
        await organizerPage.goto('/admin')
        await expect(organizerPage.getByText(/403: Access Denied/i)).toBeVisible()
        await organizerPage.goto('/admin/settings')
        await expect(organizerPage.getByText(/403: Access Denied/i)).toBeVisible()
    })

    test('rejects invalid OrganizerStatus enum values', async ({ request }) => {
        const adminSession = await signInRole('admin')
        const pendingOrg = getPendingOrganizerCredentials()

        const invalidStatusPatch = await patchOrganizerStatus(
            request,
            adminSession.access_token,
            pendingOrg.id,
            'suspended',
        )
        expect(invalidStatusPatch.status()).toBe(400)
    })

    test('rejects expired and missing Admin sessions on protected endpoints', async ({
        request,
    }) => {
        const { supabaseURL, anonKey } = getSupabaseConfig()
        const pendingOrg = getPendingOrganizerCredentials()

        // Expired/malformed Bearer JWT -> 401 on all protected Admin endpoints
        const expiredProfileRes = await request.get(
            new URL('/rest/v1/admin_profiles', supabaseURL).toString(),
            { headers: restHeaders(anonKey, EXPIRED_ADMIN_JWT) },
        )
        expect(expiredProfileRes.status()).toBe(401)

        const expiredOrganizerPatch = await patchOrganizerStatus(
            request,
            EXPIRED_ADMIN_JWT,
            pendingOrg.id,
            'active',
        )
        expect(expiredOrganizerPatch.status()).toBe(401)

        const expiredSettingsPatch = await patchOrgSettings(
            request,
            EXPIRED_ADMIN_JWT,
            { org_name: 'Expired Session Write' },
        )
        expect(expiredSettingsPatch.status()).toBe(401)

        // Missing Authorization header (anon role) reveals no data and cannot mutate
        const anonProfileRes = await request.get(
            new URL('/rest/v1/admin_profiles', supabaseURL).toString(),
            { headers: restHeaders(anonKey) },
        )
        if (anonProfileRes.status() === 200) {
            expect((await anonProfileRes.json()) as unknown[]).toHaveLength(0)
        } else {
            expect([401, 403]).toContain(anonProfileRes.status())
        }

        const anonSettingsPatch = await patchOrgSettings(request, undefined, {
            org_name: 'Unauthenticated Write',
        })
        await expectRlsWriteDenied(anonSettingsPatch)
    })
})

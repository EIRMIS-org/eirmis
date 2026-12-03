import { randomUUID } from 'node:crypto'
import { expect, test } from './fixtures.js'
import {
    createLocalRoleStorageState,
    formatOtpErrorDetails,
    type E2ERole,
} from './helpers/auth.js'
import { createE2EAuthUser, createServiceClient } from './helpers/db.js'

interface SeededRole {
    role: Extract<E2ERole, 'organizer' | 'admin' | 'checkin'>
    label: string
    id: string
    email: string
    table: 'organizer_profiles' | 'admin_profiles' | 'checkin_assignments'
    select: string
    filters: Record<string, string>
}

interface SessionInStorage {
    access_token?: unknown
}

interface AuthIdentity {
    id?: unknown
    email?: unknown
}

interface ProfileRow {
    id?: unknown
    email?: unknown
    auth_user_id?: unknown
    staff_email?: unknown
    status?: unknown
}

const SEEDED_ROLES: SeededRole[] = [
    {
        role: 'organizer',
        label: 'Organizer',
        id: '11111111-1111-1111-1111-111111111111',
        email: 'organizer@example.com',
        table: 'organizer_profiles',
        select: 'id,email',
        filters: { id: '11111111-1111-1111-1111-111111111111' },
    },
    {
        role: 'admin',
        label: 'Admin',
        id: '22222222-2222-2222-2222-222222222222',
        email: 'admin@example.com',
        table: 'admin_profiles',
        select: 'id,email',
        filters: { id: '22222222-2222-2222-2222-222222222222' },
    },
    {
        role: 'checkin',
        label: 'Check-in Staff',
        id: '44444444-4444-4444-4444-444444444444',
        email: 'staff@example.com',
        table: 'checkin_assignments',
        select: 'id,auth_user_id,staff_email,status',
        filters: {
            auth_user_id: '44444444-4444-4444-4444-444444444444',
            status: 'active',
        },
    },
]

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
        throw new Error('Auth helper self-tests require local Supabase.')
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

function getAccessToken(
    storageState: Awaited<ReturnType<typeof createLocalRoleStorageState>>,
    supabaseURL: URL,
): string {
    const authStorageKey =
        process.env.E2E_AUTH_STORAGE_KEY ??
        `sb-${supabaseURL.hostname.split('.')[0]}-auth-token`
    const serializedSession = storageState.origins
        .flatMap((origin) => origin.localStorage)
        .find((entry) => entry.name === authStorageKey)?.value
    if (!serializedSession) {
        throw new Error('Auth helper did not return the expected local session.')
    }

    let session: SessionInStorage
    try {
        session = JSON.parse(serializedSession) as SessionInStorage
    } catch {
        throw new Error('Auth helper returned an unreadable local session.')
    }
    if (typeof session.access_token !== 'string' || !session.access_token) {
        throw new Error('Auth helper returned a session without an access token.')
    }
    return session.access_token
}

async function getJson<T>(
    url: URL,
    headers: Record<string, string>,
    operation: string,
): Promise<T> {
    // Keep bearer headers out of browser traces and assertion output.
    const response = await fetch(url, { headers })
    if (!response.ok) {
        throw new Error(`${operation} failed with HTTP ${response.status}.`)
    }
    try {
        return (await response.json()) as T
    } catch {
        throw new Error(`${operation} returned invalid JSON.`)
    }
}

for (const seededRole of SEEDED_ROLES) {
    test(`${seededRole.label} seeded-user password sign-in is authenticated and RLS-visible`, async () => {
        const { url: supabaseURL, anonKey } = getLocalSupabaseConfig()
        const storageState = await createLocalRoleStorageState(seededRole.role)
        const accessToken = getAccessToken(storageState, supabaseURL)
        const userHeaders = {
            apikey: anonKey,
            Authorization: `Bearer ${accessToken}`,
        }

        const authUser = await getJson<AuthIdentity>(
            new URL('/auth/v1/user', supabaseURL),
            userHeaders,
            `${seededRole.label} Auth identity lookup`,
        )
        expect(authUser.id === seededRole.id).toBe(true)
        expect(authUser.email === seededRole.email).toBe(true)

        const profileURL = new URL(
            `/rest/v1/${seededRole.table}`,
            supabaseURL,
        )
        profileURL.searchParams.set('select', seededRole.select)
        for (const [column, value] of Object.entries(seededRole.filters)) {
            profileURL.searchParams.set(column, `eq.${value}`)
        }
        const rows = await getJson<ProfileRow[]>(
            profileURL,
            userHeaders,
            `${seededRole.label} profile read`,
        )
        if (rows.length !== 1) {
            throw new Error(
                `${seededRole.label} profile row was not visible to its own session (HTTP 200; ${rows.length} rows).`,
            )
        }

        const profile = rows[0]
        const profileMatches =
            seededRole.role === 'checkin'
                ? profile.auth_user_id === seededRole.id &&
                  profile.staff_email === seededRole.email &&
                  profile.status === 'active'
                : profile.id === seededRole.id &&
                  profile.email === seededRole.email
        expect(profileMatches).toBe(true)
    })
}

test(
    'Guest helper captures a local magic link for a synthetic confirmed recipient',
    async ({ guestPage, mailpit }) => {
        await guestPage.goto('/')
        expect(
            await guestPage.evaluate(() => Object.keys(window.localStorage)),
        ).toEqual([])

        const { url: supabaseURL, anonKey } = getLocalSupabaseConfig()
        const service = createServiceClient()
        const syntheticEmail = `e2e-otp-helper-${randomUUID()}@example.com`
        const userId = await createE2EAuthUser(service, {
            email: syntheticEmail,
            password: `E2eOtp!${randomUUID()}`,
            role: 'guest',
            fullName: 'OTP Helper Guest',
        })

        try {
            const checkpoint = await mailpit.checkpoint()
            const otpResponse = await fetch(new URL('/auth/v1/otp', supabaseURL), {
                method: 'POST',
                headers: {
                    apikey: anonKey,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    email: syntheticEmail,
                    create_user: false,
                }),
            })
            if (!otpResponse.ok) {
                throw new Error(
                    `Local Supabase guest OTP request failed: ${formatOtpErrorDetails(
                        otpResponse.status,
                        await otpResponse.text(),
                    )}.`,
                )
            }

            // waitForMagicLink only returns a new message addressed to this exact recipient.
            const magicLink = await mailpit.waitForMagicLink({
                recipient: syntheticEmail,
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
        } finally {
            await service.auth.admin.deleteUser(userId)
        }
    },
)

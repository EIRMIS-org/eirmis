export type E2ERole = 'organizer' | 'admin' | 'guest' | 'checkin'

interface BrowserStorageState {
    cookies: []
    origins: Array<{
        origin: string
        localStorage: Array<{ name: string; value: string }>
    }>
}

interface SeededUser {
    id: string
    email: string
}

interface AuthSession {
    access_token: string
    refresh_token: string
    token_type: string
    expires_in: number
    expires_at?: number
    user: Record<string, unknown>
}

const SEEDED_USERS: Record<E2ERole, SeededUser> = {
    organizer: {
        id: '11111111-1111-1111-1111-111111111111',
        email: 'organizer@example.com',
    },
    admin: {
        id: '22222222-2222-2222-2222-222222222222',
        email: 'admin@example.com',
    },
    guest: {
        id: '33333333-3333-3333-3333-333333333333',
        email: 'guest@example.com',
    },
    checkin: {
        id: '44444444-4444-4444-4444-444444444444',
        email: 'staff@example.com',
    },
}

const SEEDED_PASSWORD = 'password123'
const LOCAL_SUPABASE_FALLBACK = 'http://127.0.0.1:54321'
const LOCAL_APP_FALLBACK = 'http://127.0.0.1:3000'

function requireValue(value: string | undefined, name: string): string {
    if (!value) {
        throw new Error(`Missing ${name}; start local Supabase and use its status output.`)
    }
    return value
}

function localHttpUrl(value: string, label: string): URL {
    const url = new URL(value)
    if (
        url.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    ) {
        throw new Error(`${label} must use a local HTTP URL; received ${url.origin}`)
    }
    return url
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function formatOtpErrorDetails(status: number, body: string): string {
    let parsed: unknown = undefined
    try {
        parsed = JSON.parse(body)
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
    }

    const details = isRecord(parsed) ? parsed : {}
    const errorCode =
        typeof details.error_code === 'string'
            ? details.error_code
            : '<missing>'
    const message = typeof details.msg === 'string' ? details.msg : '<missing>'
    return `HTTP ${status} (error_code: ${errorCode}; msg: ${message})`
}

async function assertResponse(response: Response, operation: string): Promise<void> {
    if (!response.ok) {
        throw new Error(`${operation} failed with HTTP ${response.status}.`)
    }
}

/**
 * Creates a real local Auth session for one synthetic seeded role (#215-#218).
 * The service-role key stays in this Node process; only the user's Auth session
 * is placed in browser storage. The current M4 app still reads its mock role key.
 */
export async function createLocalRoleStorageState(
    role: E2ERole,
    appBaseURL = process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
): Promise<BrowserStorageState> {
    const supabaseURL = localHttpUrl(
        process.env.SUPABASE_URL ??
            process.env.API_URL ??
            LOCAL_SUPABASE_FALLBACK,
        'SUPABASE_URL',
    )
    const appURL = localHttpUrl(appBaseURL, 'E2E_BASE_URL')
    const anonKey = requireValue(
        process.env.SUPABASE_ANON_KEY ?? process.env.ANON_KEY,
        'SUPABASE_ANON_KEY',
    )
    const serviceRoleKey = requireValue(
        process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SERVICE_ROLE_KEY,
        'SUPABASE_SERVICE_ROLE_KEY',
    )
    const user = SEEDED_USERS[role]
    const adminHeaders = {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
    }

    const adminResponse = await fetch(
        new URL(`/auth/v1/admin/users/${user.id}`, supabaseURL),
        { headers: adminHeaders },
    )
    await assertResponse(adminResponse, `Looking up seeded ${role} user`)

    const signInResponse = await fetch(
        new URL('/auth/v1/token?grant_type=password', supabaseURL),
        {
            method: 'POST',
            headers: {
                apikey: anonKey,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ email: user.email, password: SEEDED_PASSWORD }),
        },
    )
    await assertResponse(signInResponse, `Signing in seeded ${role} user`)
    const session = (await signInResponse.json()) as AuthSession
    if (
        !session.access_token ||
        !session.refresh_token ||
        !session.user ||
        typeof session.user !== 'object'
    ) {
        throw new Error(`Local Supabase returned an incomplete ${role} session.`)
    }
    if (!session.expires_at) {
        session.expires_at = Math.floor(Date.now() / 1000) + session.expires_in
    }

    const localStorage: BrowserStorageState['origins'][number]['localStorage'] = [
        { name: 'eirmis.session.role', value: role },
        {
            name:
                process.env.E2E_AUTH_STORAGE_KEY ??
                `sb-${supabaseURL.hostname.split('.')[0]}-auth-token`,
            value: JSON.stringify(session),
        },
    ]

    return {
        cookies: [],
        origins: [{ origin: appURL.origin, localStorage }],
    }
}

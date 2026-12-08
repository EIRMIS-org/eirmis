import {
    getSupabaseAnonKey,
    isRemoteAllowed,
    LOCAL_APP_FALLBACK,
    LOCAL_SUPABASE_FALLBACK,
    resolveAllowedUrl,
} from './env.js'

export type E2ERole = 'organizer' | 'admin' | 'checkin' | 'guest'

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

export interface AuthSession {
    access_token: string
    refresh_token: string
    token_type: string
    expires_in: number
    expires_at?: number
    user: Record<string, unknown>
}

export const SEEDED_USERS: Record<E2ERole, SeededUser> = {
    organizer: {
        id: '11111111-1111-1111-1111-111111111111',
        email: 'organizer@example.com',
    },
    admin: {
        id: '22222222-2222-2222-2222-222222222222',
        email: 'admin@example.com',
    },
    checkin: {
        id: '44444444-4444-4444-4444-444444444444',
        email: 'staff@example.com',
    },
    guest: {
        id: '33333333-3333-3333-3333-333333333333',
        email: 'guest@example.com',
    },
}

export const SEEDED_PENDING_ORGANIZER: SeededUser = {
    id: '11111111-1111-1111-1111-111111111112',
    email: 'organizer2@example.com',
}

// Must match the password assigned to seeded Auth users in supabase/seed.sql.
const SEEDED_PASSWORD = 'password123'

function requireValue(value: string | undefined, name: string): string {
    if (!value) {
        throw new Error(`Missing ${name}; start local Supabase and use its status output.`)
    }
    return value
}

export function getSupabaseConfig(): { supabaseURL: URL; anonKey: string } {
    const rawSupabaseUrl = process.env.SUPABASE_URL ?? process.env.API_URL
    if (isRemoteAllowed() && !rawSupabaseUrl) {
        throw new Error(
            'SUPABASE_URL is required for Supabase-backed E2E tests when E2E_ALLOW_REMOTE=1.',
        )
    }
    const supabaseURL = resolveAllowedUrl(
        rawSupabaseUrl ?? LOCAL_SUPABASE_FALLBACK,
        'SUPABASE_URL',
    )
    const anonKey = requireValue(getSupabaseAnonKey(), 'SUPABASE_ANON_KEY')
    return { supabaseURL, anonKey }
}

function getCredentialsForRole(role: E2ERole): { email: string; password: string } {
    const envPrefix =
        role === 'admin'
            ? 'E2E_ADMIN'
            : role === 'organizer'
              ? 'E2E_ORGANIZER'
              : role === 'guest'
                ? 'E2E_GUEST'
                : 'E2E_STAFF'
    return {
        email: process.env[`${envPrefix}_EMAIL`] ?? SEEDED_USERS[role].email,
        password: process.env[`${envPrefix}_PASSWORD`] ?? SEEDED_PASSWORD,
    }
}

export function getPendingOrganizerCredentials(): {
    id: string
    email: string
    password: string
} {
    return {
        id: process.env.E2E_PENDING_ORGANIZER_ID ?? SEEDED_PENDING_ORGANIZER.id,
        email:
            process.env.E2E_PENDING_ORGANIZER_EMAIL ??
            SEEDED_PENDING_ORGANIZER.email,
        password:
            process.env.E2E_PENDING_ORGANIZER_PASSWORD ?? SEEDED_PASSWORD,
    }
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
 * Signs in with email/password against Supabase Auth using the anon key only.
 */
export async function signInWithPassword(
    email: string,
    password: string,
    label = email,
): Promise<AuthSession> {
    const { supabaseURL, anonKey } = getSupabaseConfig()
    const signInResponse = await fetch(
        new URL('/auth/v1/token?grant_type=password', supabaseURL),
        {
            method: 'POST',
            headers: {
                apikey: anonKey,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ email, password }),
        },
    )
    await assertResponse(signInResponse, `Signing in ${label}`)
    const session = (await signInResponse.json()) as AuthSession
    if (
        !session.access_token ||
        !session.refresh_token ||
        !session.user ||
        typeof session.user !== 'object'
    ) {
        throw new Error(`Supabase returned an incomplete session for ${label}.`)
    }
    if (!session.expires_at) {
        session.expires_at = Math.floor(Date.now() / 1000) + session.expires_in
    }
    return session
}

/** Signs in a seeded role (with optional E2E_* env overrides). */
export async function signInRole(role: E2ERole): Promise<AuthSession> {
    const { email, password } = getCredentialsForRole(role)
    return signInWithPassword(email, password, `seeded ${role} user`)
}

/**
 * Builds Playwright storageState from a live Supabase Auth session so the app's
 * SupabaseSessionProvider hydrates the authenticated role immediately.
 */
export async function createStorageStateForCredentials(
    role: E2ERole,
    email: string,
    password: string,
    appBaseURL = process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
): Promise<BrowserStorageState> {
    const { supabaseURL } = getSupabaseConfig()
    const appURL = resolveAllowedUrl(appBaseURL, 'E2E_BASE_URL')
    const session = await signInWithPassword(email, password, `${role} user`)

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

/**
 * Creates a live Supabase Auth password sign-in storageState for non-Guest role fixtures.
 */
export async function createLocalRoleStorageState(
    role: E2ERole,
    appBaseURL = process.env.E2E_BASE_URL ?? LOCAL_APP_FALLBACK,
): Promise<BrowserStorageState> {
    const { email, password } = getCredentialsForRole(role)
    return createStorageStateForCredentials(role, email, password, appBaseURL)
}

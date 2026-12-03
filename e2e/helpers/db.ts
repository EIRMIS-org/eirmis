import { execSync } from 'node:child_process'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseConfig } from './auth.js'
import { isLoopbackHost } from './env.js'

let cachedServiceRoleKey: string | null = null

function parseEnvLines(output: string): Record<string, string> {
    return Object.fromEntries(
        output.split(/\r?\n/).flatMap((line) => {
            const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(
                line,
            )
            return match
                ? [[match[1], match[2].replace(/^['"]|['"]$/g, '')]]
                : []
        }),
    )
}

/**
 * Resolves the local Supabase service-role key from env vars or `supabase status -o env`.
 * CI deliberately omits SERVICE_ROLE_KEY from GITHUB_ENV, so falling back to the local CLI
 * keeps service-role fixture setup and cleanup working both locally and in CI.
 */
export function readServiceRoleKey(): string {
    const direct =
        process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SERVICE_ROLE_KEY
    if (direct) return direct
    if (cachedServiceRoleKey) return cachedServiceRoleKey

    let stdout: string
    try {
        stdout = execSync('supabase status -o env', {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 30_000,
        })
    } catch {
        throw new Error(
            'Missing local Supabase service-role key; run `supabase start` or set SERVICE_ROLE_KEY.',
        )
    }

    const parsed = parseEnvLines(stdout)
    const key = parsed.SERVICE_ROLE_KEY ?? parsed.SECRET_KEY
    if (!key) {
        throw new Error(
            'Local Supabase service-role key was not found in `supabase status -o env`.',
        )
    }
    cachedServiceRoleKey = key
    return key
}

/**
 * Creates a service-role Supabase client for E2E fixture setup, assertions, and cleanup.
 * Always refuses non-loopback URLs (even when E2E_ALLOW_REMOTE=1) so a misconfigured
 * local run can never mutate a hosted Supabase project with service-role privileges.
 */
export function createServiceClient(): SupabaseClient {
    const { supabaseURL } = getSupabaseConfig()
    if (
        supabaseURL.protocol !== 'http:' ||
        !isLoopbackHost(supabaseURL.hostname)
    ) {
        throw new Error(
            `createServiceClient() refuses non-loopback Supabase URLs (received ${supabaseURL.origin}), even when E2E_ALLOW_REMOTE=1.`,
        )
    }
    return createClient(supabaseURL.origin, readServiceRoleKey(), {
        auth: { persistSession: false, autoRefreshToken: false },
    })
}

export interface CreateE2EUserOptions {
    email: string
    password: string
    role: 'organizer' | 'guest' | 'staff' | 'admin'
    fullName: string
}

/** Creates a confirmed Supabase Auth user for isolated E2E tests. */
export async function createE2EAuthUser(
    service: SupabaseClient,
    options: CreateE2EUserOptions,
): Promise<string> {
    const { data, error } = await service.auth.admin.createUser({
        email: options.email,
        password: options.password,
        email_confirm: true,
        user_metadata: { role: options.role, full_name: options.fullName },
    })
    if (error || !data.user) {
        throw new Error(
            `Could not create E2E auth user ${options.email}: ${error?.message ?? 'missing user'}`,
        )
    }
    return data.user.id
}

/**
 * Deletes one test event and its child records in FK-safe order.
 * Individual table errors are collected without aborting remaining deletes.
 * Attendees are removed via invitation cascade because the DB trigger blocks
 * deleting an accepted invitation's primary attendee directly.
 */
export async function cleanupEventById(
    service: SupabaseClient,
    eventId: string,
): Promise<void> {
    if (!eventId) return

    const failures: string[] = []
    const attempt = async (
        label: string,
        run: () => PromiseLike<{ error: { message: string } | null }>,
    ) => {
        const { error } = await run()
        if (error) {
            failures.push(`${label}: ${error.message}`)
        }
    }

    const { data: invitations } = await service
        .from('invitations')
        .select('id')
        .eq('event_id', eventId)

    const invitationIds = (invitations ?? []).map((row) => row.id as string)
    await attempt('audit_log_entries', () =>
        service.from('audit_log_entries').delete().eq('event_id', eventId),
    )
    if (invitationIds.length > 0) {
        await attempt('headcount_increase_requests', () =>
            service
                .from('headcount_increase_requests')
                .delete()
                .in('invitation_id', invitationIds),
        )
    }

    await attempt('email_logs', () =>
        service.from('email_logs').delete().eq('event_id', eventId),
    )
    await attempt('checkin_assignments', () =>
        service.from('checkin_assignments').delete().eq('event_id', eventId),
    )
    await attempt('invitations', () =>
        service.from('invitations').delete().eq('event_id', eventId),
    )
    await attempt('events', () =>
        service.from('events').delete().eq('id', eventId),
    )

    for (const failure of failures) {
        console.warn(`[e2e cleanup] ${failure}`)
    }
}

/** Looks up a test event by slug and deletes it along with all child records. */
export async function cleanupEventBySlug(
    service: SupabaseClient,
    slug: string,
): Promise<void> {
    const { data: event } = await service
        .from('events')
        .select('id')
        .eq('slug', slug)
        .maybeSingle()

    if (!event?.id) return
    await cleanupEventById(service, event.id as string)
}

/** Removes synthetic organizer/guest rows and auth users created during an E2E test. */
export async function cleanupAuthUsers(
    service: SupabaseClient,
    userIds: readonly string[],
): Promise<void> {
    if (userIds.length === 0) return

    await service.from('organizer_profiles').delete().in('id', [...userIds])
    await service.from('guests').delete().in('auth_user_id', [...userIds])
    for (const userId of userIds) {
        await service.auth.admin.deleteUser(userId)
    }
}

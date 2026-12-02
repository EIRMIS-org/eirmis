import { LOCAL_SUPABASE_FALLBACK, resolveAllowedUrl } from './env.js'

function getServiceConfig(): { url: URL; key: string } {
    const url = resolveAllowedUrl(
        process.env.SUPABASE_URL ?? process.env.API_URL ?? LOCAL_SUPABASE_FALLBACK,
        'SUPABASE_URL',
    )
    const key = process.env.SERVICE_ROLE_KEY
    if (!key) {
        throw new Error('Missing SERVICE_ROLE_KEY; see `npx supabase status -o env`.')
    }
    return { url, key }
}

function buildUrl(table: string, filters: Record<string, string>): URL {
    const { url } = getServiceConfig()
    const target = new URL(`/rest/v1/${table}`, url)
    for (const [column, value] of Object.entries(filters)) {
        target.searchParams.set(column, value) // e.g. { slug: 'eq.my-slug' }
    }
    return target
}

/** Service-role read; bypasses RLS, so use it only for assertions and cleanup. */
export async function dbSelect<T>(
    table: string,
    filters: Record<string, string>,
): Promise<T[]> {
    const { key } = getServiceConfig()
    const response = await fetch(buildUrl(table, filters), {
        headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
    if (!response.ok) {
        throw new Error(`DB read of ${table} failed with HTTP ${response.status}.`)
    }
    return (await response.json()) as T[]
}

/** Service-role delete, for deterministic cleanup. */
export async function dbDelete(
    table: string,
    filters: Record<string, string>,
): Promise<void> {
    const { key } = getServiceConfig()
    const response = await fetch(buildUrl(table, filters), {
        method: 'DELETE',
        headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
    if (!response.ok) {
        throw new Error(`DB cleanup of ${table} failed with HTTP ${response.status}.`)
    }
}
/** Service-role insert; returns the created row. For fixtures only. */
export async function dbInsert<T = Record<string, unknown>>(
    table: string,
    row: Record<string, unknown>,
): Promise<T> {
    const { url, key } = getServiceConfig()
    const response = await fetch(new URL(`/rest/v1/${table}`, url), {
        method: 'POST',
        headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            Prefer: 'return=representation',
        },
        body: JSON.stringify(row),
    })
    if (!response.ok) {
        throw new Error(
            `DB insert into ${table} failed with HTTP ${response.status}: ${await response.text()}`,
        )
    }
    const rows = (await response.json()) as T[]
    return rows[0]
}

/** Deletes one test event and everything hanging off it, children first. */
export async function cleanupEventBySlug(slug: string): Promise<void> {
    const [event] = await dbSelect<{ id: string }>('events', {
        slug: `eq.${slug}`,
        select: 'id',
    })
    if (!event) return

    const invitations = await dbSelect<{ id: string }>('invitations', {
        event_id: `eq.${event.id}`,
        select: 'id',
    })
    if (invitations.length > 0) {
        const ids = `in.(${invitations.map((i) => i.id).join(',')})`
        await dbDelete('headcount_increase_requests', { invitation_id: ids })
        await dbDelete('attendees', { invitation_id: ids })
    }
    await dbDelete('email_logs', { event_id: `eq.${event.id}` })
    await dbDelete('checkin_assignments', { event_id: `eq.${event.id}` })
    await dbDelete('invitations', { event_id: `eq.${event.id}` })
    await dbDelete('events', { id: `eq.${event.id}` })
}
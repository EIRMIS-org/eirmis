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
        throw new Error(
            `DB cleanup of ${table} failed with HTTP ${response.status}: ${await response.text()}`,
        )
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

/**
 * Deletes one test event and everything hanging off it, children first.
 * A failing delete is reported with its real reason but does not stop the
 * remaining deletes, so one stuck table never leaves the rest behind.
 */
export async function cleanupEventBySlug(slug: string): Promise<void> {
    const [event] = await dbSelect<{ id: string }>('events', {
        slug: `eq.${slug}`,
        select: 'id',
    })
    if (!event) return

    const failures: string[] = []
    const attempt = async (run: () => Promise<void>) => {
        try {
            await run()
        } catch (error) {
            failures.push(error instanceof Error ? error.message : String(error))
        }
    }

    const invitations = await dbSelect<{ id: string }>('invitations', {
        event_id: `eq.${event.id}`,
        select: 'id',
    })
    const invitationFilter = `in.(${invitations.map((i) => i.id).join(',')})`

    let attendeeIds: string[] = []
    let requestIds: string[] = []
    if (invitations.length > 0) {
        attendeeIds = (
            await dbSelect<{ id: string }>('attendees', {
                invitation_id: invitationFilter,
                select: 'id',
            })
        ).map((a) => a.id)
        requestIds = (
            await dbSelect<{ id: string }>('headcount_increase_requests', {
                invitation_id: invitationFilter,
                select: 'id',
            })
        ).map((r) => r.id)
    }

    // Audit rows first, the same order the other E2E specs use
    const entityIds = [event.id, ...attendeeIds, ...requestIds]
    await attempt(() =>
        dbDelete('audit_log_entries', {
            entity_id: `in.(${entityIds.join(',')})`,
        }),
    )

    // Attendees are not deleted directly: the database refuses to delete an
    // accepted invitation's primary attendee on its own. They are removed
    // together with their invitation below.
    if (invitations.length > 0) {
        await attempt(() =>
            dbDelete('headcount_increase_requests', {
                invitation_id: invitationFilter,
            }),
        )
    }
    await attempt(() => dbDelete('email_logs', { event_id: `eq.${event.id}` }))
    await attempt(() =>
        dbDelete('checkin_assignments', { event_id: `eq.${event.id}` }),
    )
    await attempt(() => dbDelete('invitations', { event_id: `eq.${event.id}` }))
    await attempt(() => dbDelete('events', { id: `eq.${event.id}` }))

    for (const failure of failures) {
        console.warn(`[e2e cleanup] ${failure}`)
    }
}
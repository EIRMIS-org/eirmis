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
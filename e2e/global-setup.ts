import {
    getSupabaseAnonKey,
    isRemoteAllowed,
    LOCAL_SUPABASE_FALLBACK,
    resolveAllowedUrl,
} from './helpers/env.js'

export default async function globalSetup(): Promise<void> {
    const allowRemote = isRemoteAllowed()
    const rawSupabaseUrl = process.env.SUPABASE_URL ?? process.env.API_URL

    if (allowRemote && !rawSupabaseUrl) {
        const baseURL = process.env.E2E_BASE_URL
        if (!baseURL) {
            throw new Error(
                'E2E_BASE_URL is required when E2E_ALLOW_REMOTE=1 without SUPABASE_URL.',
            )
        }
        const appUrl = resolveAllowedUrl(baseURL, 'E2E_BASE_URL')
        const response = await fetch(appUrl, {
            signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok) {
            throw new Error(
                `Remote app health check failed with HTTP ${response.status}.`,
            )
        }
        return
    }

    const url = resolveAllowedUrl(
        rawSupabaseUrl ?? LOCAL_SUPABASE_FALLBACK,
        'SUPABASE_URL',
    )

    const headers: Record<string, string> = {}
    const anonKey = getSupabaseAnonKey()
    if (anonKey) {
        headers.apikey = anonKey
    }

    try {
        const response = await fetch(new URL('/auth/v1/health', url), {
            headers,
            signal: AbortSignal.timeout(5_000),
        })
        if (!response.ok) throw new Error('Supabase health check failed.')
    } catch {
        throw new Error(
            allowRemote
                ? `Remote Supabase health check failed for ${url.origin}.`
                : 'Local Supabase is not running; run `supabase start` first.',
        )
    }
}

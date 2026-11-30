const LOCAL_SUPABASE_FALLBACK = 'http://127.0.0.1:54321'

export default async function globalSetup(): Promise<void> {
    const url = new URL(
        process.env.SUPABASE_URL ??
            process.env.API_URL ??
            LOCAL_SUPABASE_FALLBACK,
    )
    if (
        url.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    ) {
        throw new Error('E2E Supabase must use a local loopback URL.')
    }

    try {
        const response = await fetch(new URL('/auth/v1/health', url), {
            signal: AbortSignal.timeout(5_000),
        })
        if (!response.ok) throw new Error('Local Supabase health check failed.')
    } catch {
        throw new Error(
            'Local Supabase is not running; run `supabase start` first.',
        )
    }
}

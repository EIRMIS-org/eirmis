export const LOCAL_SUPABASE_FALLBACK = 'http://127.0.0.1:54321'
export const LOCAL_APP_FALLBACK = 'http://127.0.0.1:3000'

export function isLoopbackHost(hostname: string): boolean {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
}

export function isRemoteAllowed(): boolean {
    const requested = process.env.E2E_ALLOW_REMOTE === '1'
    if (requested && process.env.CI) {
        throw new Error(
            'E2E_ALLOW_REMOTE=1 is forbidden in CI; CI must remain loopback-locked to local Supabase.',
        )
    }
    return requested
}

export function resolveAllowedUrl(value: string, label: string): URL {
    const url = new URL(value)
    const allowRemote = isRemoteAllowed()
    const isLocalHttp = url.protocol === 'http:' && isLoopbackHost(url.hostname)

    if (!allowRemote && !isLocalHttp) {
        throw new Error(`${label} must use a local HTTP URL; received ${url.origin}`)
    }
    if (allowRemote && url.protocol !== 'https:' && !isLocalHttp) {
        throw new Error(
            `${label} must use HTTPS (or local HTTP) when E2E_ALLOW_REMOTE=1; received ${url.origin}`,
        )
    }
    return url
}

export function getSupabaseAnonKey(): string | undefined {
    return (
        process.env.SUPABASE_ANON_KEY ??
        process.env.ANON_KEY ??
        process.env.PUBLISHABLE_KEY
    )
}

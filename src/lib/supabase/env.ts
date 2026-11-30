/**
 * src/lib/supabase/env.ts
 *
 * Environment helpers for switching between the M4 MSW mock backend and the
 * live Supabase backend.
 *
 * IMPORTANT: Vite/Rolldown statically replaces direct `import.meta.env.VITE_*`
 * property accesses during build. Always read each key directly from
 * `import.meta.env.<KEY>` rather than indexing a dynamic object alias.
 *
 * Rules:
 * - Production builds (`!import.meta.env.DEV`) NEVER use mock mode.
 * - In development/test, mock mode is the default unless `VITE_USE_MOCK=false`.
 */

function readNodeEnv(key: string): string | undefined {
    return (
        globalThis as unknown as {
            process?: { env?: Record<string, string | undefined> }
        }
    )?.process?.env?.[key]
}

/**
 * Returns true when the app should use the local MSW mock backend and mock
 * role switcher. Always returns false in production builds.
 */
export function isMockMode(): boolean {
    const isDev =
        import.meta.env.DEV === true ||
        import.meta.env.MODE === 'test' ||
        readNodeEnv('NODE_ENV') === 'test'
    if (!isDev) return false
    const flag = import.meta.env.VITE_USE_MOCK ?? readNodeEnv('VITE_USE_MOCK')
    return flag !== 'false'
}

/**
 * Returns the configured Supabase project URL without a trailing slash,
 * or an empty string if unconfigured.
 */
export function getSupabaseUrl(): string {
    const raw =
        import.meta.env.VITE_SUPABASE_URL ?? readNodeEnv('VITE_SUPABASE_URL') ?? ''
    return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : ''
}

/**
 * Returns the configured Supabase public client key.
 * Prefers the new `VITE_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`),
 * falling back to legacy `VITE_SUPABASE_ANON_KEY`.
 */
export function getSupabasePublishableKey(): string {
    const publishable =
        import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ??
        readNodeEnv('VITE_SUPABASE_PUBLISHABLE_KEY') ??
        ''
    const anon =
        import.meta.env.VITE_SUPABASE_ANON_KEY ??
        readNodeEnv('VITE_SUPABASE_ANON_KEY') ??
        ''
    const trimmedPub = typeof publishable === 'string' ? publishable.trim() : ''
    const trimmedAnon = typeof anon === 'string' ? anon.trim() : ''
    return trimmedPub || trimmedAnon
}

/**
 * Resolves the redirect URL for Supabase OAuth and magic-link callbacks.
 * Uses the active browser origin at runtime so localhost, preview deployments,
 * and production each redirect back to themselves; falls back to VITE_SITE_URL.
 */
export function getAuthRedirectUrl(path = '/'): string {
    const rawSiteUrl =
        import.meta.env.VITE_SITE_URL ?? readNodeEnv('VITE_SITE_URL') ?? ''
    const fallbackOrigin =
        typeof rawSiteUrl === 'string'
            ? rawSiteUrl.trim().replace(/\/+$/, '')
            : ''
    const runtimeOrigin =
        typeof window !== 'undefined' && window.location?.origin
            ? window.location.origin.replace(/\/+$/, '')
            : ''
    const origin = runtimeOrigin || fallbackOrigin
    const normalizedPath = path.startsWith('/') ? path : `/${path}`
    return origin ? `${origin}${normalizedPath}` : normalizedPath
}

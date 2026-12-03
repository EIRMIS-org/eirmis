/**
 * src/lib/supabase/client.ts
 *
 * Typed Supabase client singleton for Auth, Realtime, and Storage.
 *
 * Lazily instantiated so mock-mode dev runs and unit tests that do not set
 * `VITE_SUPABASE_URL` can import modules safely without throwing at load time.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from './database.types'
import { getSupabasePublishableKey, getSupabaseUrl } from './env'

export type TypedSupabaseClient = SupabaseClient<Database>

let cachedClient: TypedSupabaseClient | null = null

export function hasSupabaseConfig(): boolean {
    return Boolean(getSupabaseUrl() && getSupabasePublishableKey())
}

/**
 * Returns the lazily created typed Supabase client singleton.
 * Throws a descriptive error if `VITE_SUPABASE_URL` or a public key is missing.
 */
export function getSupabaseClient(): TypedSupabaseClient {
    if (cachedClient) return cachedClient

    const url = getSupabaseUrl()
    const key = getSupabasePublishableKey()

    if (!url || !key) {
        throw new Error(
            'Supabase client is not configured. Set VITE_SUPABASE_URL and ' +
                'VITE_SUPABASE_PUBLISHABLE_KEY (or VITE_SUPABASE_ANON_KEY) in .env.local.',
        )
    }

    cachedClient = createClient<Database>(url, key, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
        },
    })

    return cachedClient
}

/** Test-only helper to clear the cached singleton between test cases. */
export function resetSupabaseClientForTests(): void {
    cachedClient = null
}

/**
 * src/lib/storage/invitation-storage.ts
 *
 * Helpers for resolving public URLs for `invitation-designs` gallery images
 * and minting short-lived signed URLs for private `invitation-html` objects.
 */

import { getSupabaseClient, getSupabaseUrl, hasSupabaseConfig } from '@/lib/supabase'

export const DEFAULT_INVITATION_DESIGNS_BUCKET = 'invitation-designs'
export const INVITATION_HTML_BUCKET = 'invitation-html'
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 300

function readDesignsBucketEnv(): string {
    const raw = import.meta.env.VITE_STORAGE_BUCKET_DESIGNS
    return typeof raw === 'string' && raw.trim().length > 0
        ? raw.trim()
        : DEFAULT_INVITATION_DESIGNS_BUCKET
}

export function getInvitationDesignsBucket(): string {
    return readDesignsBucketEnv()
}

/**
 * Strips leading slashes and any redundant `<bucket>/` prefix so paths stored
 * either as `<event_id>/<file>` or `<bucket>/<event_id>/<file>` resolve cleanly.
 */
export function normalizeStoragePath(storagePath: string, bucket: string): string {
    const trimmed = storagePath.trim().replace(/^\/+/, '')
    const bucketPrefix = `${bucket}/`
    return trimmed.startsWith(bucketPrefix)
        ? trimmed.slice(bucketPrefix.length)
        : trimmed
}

/**
 * Resolves a public read URL for a gallery image in `invitation-designs`.
 * Returns `null` when Supabase is unconfigured or the path is empty.
 */
export function getInvitationDesignPublicUrl(
    storagePath: string,
    bucket = getInvitationDesignsBucket(),
): string | null {
    const normalized = normalizeStoragePath(storagePath, bucket)
    if (!normalized) return null

    if (hasSupabaseConfig()) {
        const { data } = getSupabaseClient()
            .storage.from(bucket)
            .getPublicUrl(normalized)
        return data.publicUrl
    }

    const baseUrl = getSupabaseUrl()
    if (!baseUrl) return null

    const encodedPath = normalized
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/')
    return `${baseUrl}/storage/v1/object/public/${encodeURIComponent(bucket)}/${encodedPath}`
}

/**
 * Mints a short-lived signed URL for a passed HTML Invitation Design in the
 * private `invitation-html` bucket. Enforced server-side by `storage.objects` RLS.
 */
export async function createInvitationHtmlSignedUrl(
    storagePath: string,
    expiresInSeconds = DEFAULT_SIGNED_URL_TTL_SECONDS,
): Promise<string> {
    const normalized = normalizeStoragePath(storagePath, INVITATION_HTML_BUCKET)
    if (!normalized) {
        throw new Error('HTML invitation storage path is required.')
    }

    const { data, error } = await getSupabaseClient()
        .storage.from(INVITATION_HTML_BUCKET)
        .createSignedUrl(normalized, expiresInSeconds)

    if (error || !data?.signedUrl) {
        throw new Error(
            error?.message ?? 'Unable to generate signed URL for HTML invitation design.',
        )
    }

    return data.signedUrl
}

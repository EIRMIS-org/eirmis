/**
 * src/lib/storage/invitation-storage.ts
 *
 * Helpers for resolving public URLs for `invitation-designs` gallery images
 * and minting short-lived signed URLs for private `invitation-html` objects.
 */

import {
    getSupabaseClient,
    getSupabaseUrl,
    hasSupabaseConfig,
    isMockMode,
} from '@/lib/supabase'

export const DEFAULT_INVITATION_DESIGNS_BUCKET = 'invitation-designs'
export const INVITATION_HTML_BUCKET = 'invitation-html'
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 300
export const INVITATION_DESIGN_MAX_BYTES = 5 * 1024 * 1024
export const INVITATION_DESIGN_ALLOWED_MIME_TYPES = [
    'image/jpeg',
    'image/png',
    'image/webp',
] as const
export const INVITATION_DESIGN_ACCEPT =
    INVITATION_DESIGN_ALLOWED_MIME_TYPES.join(',')

function readDesignsBucketEnv(): string {
    const raw = import.meta.env.VITE_STORAGE_BUCKET_DESIGNS
    return typeof raw === 'string' && raw.trim().length > 0
        ? raw.trim()
        : DEFAULT_INVITATION_DESIGNS_BUCKET
}

export function getInvitationDesignsBucket(): string {
    return readDesignsBucketEnv()
}

function generateObjectUuid(): string {
    if (
        typeof crypto !== 'undefined' &&
        typeof crypto.randomUUID === 'function'
    ) {
        return crypto.randomUUID()
    }
    return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function sanitizeStorageFilename(filename: string): string {
    const base = filename.split(/[/\\]/).pop() ?? ''
    const cleaned = base
        .trim()
        .replace(/[^a-zA-Z0-9._-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/-+\./g, '.')
        .replace(/^[-.]+|[-.]+$/g, '')
        .slice(0, 80)

    return cleaned || 'image'
}

export function buildInvitationDesignObjectPath(
    eventId: string,
    filename: string,
): string {
    return `${eventId.trim()}/${generateObjectUuid()}-${sanitizeStorageFilename(filename)}`
}

export function validateInvitationDesignImageFile(file: File): string | null {
    if (
        !INVITATION_DESIGN_ALLOWED_MIME_TYPES.includes(
            file.type as (typeof INVITATION_DESIGN_ALLOWED_MIME_TYPES)[number],
        )
    ) {
        return 'Only JPEG, PNG, and WebP images are supported.'
    }
    if (file.size <= 0) {
        return 'Selected image file is empty.'
    }
    if (file.size > INVITATION_DESIGN_MAX_BYTES) {
        return 'Image must be 5 MB or smaller.'
    }
    return null
}

type AllowedInvitationDesignMimeType =
    (typeof INVITATION_DESIGN_ALLOWED_MIME_TYPES)[number]

function detectImageSignatureMimeType(
    bytes: Uint8Array,
): AllowedInvitationDesignMimeType | null {
    if (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    ) {
        return 'image/png'
    }

    if (
        bytes.length >= 3 &&
        bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[2] === 0xff
    ) {
        return 'image/jpeg'
    }

    if (
        bytes.length >= 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
    ) {
        return 'image/webp'
    }

    return null
}

/**
 * Validates MIME type, size, and leading magic bytes to ensure the file's
 * actual content is a supported JPEG, PNG, or WebP image matching `file.type`.
 */
export async function validateInvitationDesignImageContent(
    file: File,
): Promise<string | null> {
    const basicError = validateInvitationDesignImageFile(file)
    if (basicError) {
        return basicError
    }

    try {
        const headerSlice = file.slice(0, 12)
        const buffer =
            typeof headerSlice.arrayBuffer === 'function'
                ? await headerSlice.arrayBuffer()
                : await new Response(headerSlice).arrayBuffer()
        const detectedMime = detectImageSignatureMimeType(new Uint8Array(buffer))

        if (!detectedMime) {
            return 'Selected file is not a valid JPEG, PNG, or WebP image.'
        }

        if (detectedMime !== file.type) {
            return 'File content does not match its declared image type.'
        }

        return null
    } catch {
        return 'Unable to read the selected image file.'
    }
}

function escapeHtmlText(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function buildMockHtmlPreviewDocument(storagePath: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>HTML Invitation Design Preview</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; display: grid; place-items: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
    article { max-width: 480px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 28px; text-align: center; box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06); }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0; font-size: 14px; color: #475569; }
    code { display: inline-block; margin-top: 12px; font-size: 12px; color: #0f766e; background: #f0fdfa; padding: 4px 8px; border-radius: 6px; }
  </style>
</head>
<body>
  <article>
    <h1>You&rsquo;re Invited</h1>
    <p>Mock HTML Invitation Design preview</p>
    <code>${escapeHtmlText(storagePath)}</code>
  </article>
</body>
</html>`
}

function createMockHtmlPreviewUrl(storagePath: string): string {
    const html = buildMockHtmlPreviewDocument(storagePath)

    if (
        typeof URL !== 'undefined' &&
        typeof URL.createObjectURL === 'function'
    ) {
        return URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    }

    return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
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
 * Uploads a validated gallery image into `<event_id>/<uuid>-<filename>` inside
 * the `invitation-designs` bucket and returns the stored object path.
 */
export async function uploadInvitationDesignImage(
    eventId: string,
    file: File,
    bucket = getInvitationDesignsBucket(),
): Promise<string> {
    const trimmedEventId = eventId.trim()
    if (!trimmedEventId) {
        throw new Error('Event ID is required to upload a gallery image.')
    }

    const validationError = await validateInvitationDesignImageContent(file)
    if (validationError) {
        throw new Error(validationError)
    }

    const objectPath = buildInvitationDesignObjectPath(trimmedEventId, file.name)

    if (isMockMode() || !hasSupabaseConfig()) {
        return objectPath
    }

    const { data, error } = await getSupabaseClient()
        .storage.from(bucket)
        .upload(objectPath, file, {
            cacheControl: '3600',
            contentType: file.type,
            upsert: false,
        })

    if (error || !data?.path) {
        throw new Error(error?.message ?? 'Unable to upload gallery image.')
    }

    return data.path
}

/**
 * Removes a gallery image object from the `invitation-designs` bucket.
 */
export async function deleteInvitationDesignImage(
    storagePath: string,
    bucket = getInvitationDesignsBucket(),
): Promise<void> {
    const normalized = normalizeStoragePath(storagePath, bucket)
    if (!normalized) return

    if (isMockMode() || !hasSupabaseConfig()) {
        return
    }

    const { error } = await getSupabaseClient()
        .storage.from(bucket)
        .remove([normalized])

    if (error) {
        throw new Error(error.message)
    }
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

    if (isMockMode() || !hasSupabaseConfig()) {
        return createMockHtmlPreviewUrl(normalized)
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

/**
 * Mints a short-lived signed URL for a passed HTML Invitation Design and
 * fetches its HTML document so the sandboxed iframe renders HTML even when
 * Supabase Storage serves signed HTML objects as `text/plain`.
 */
export async function loadInvitationHtmlDocument(
    storagePath: string,
    expiresInSeconds = DEFAULT_SIGNED_URL_TTL_SECONDS,
): Promise<string> {
    const normalized = normalizeStoragePath(storagePath, INVITATION_HTML_BUCKET)
    if (!normalized) {
        throw new Error('HTML invitation storage path is required.')
    }

    if (isMockMode() || !hasSupabaseConfig()) {
        return buildMockHtmlPreviewDocument(normalized)
    }

    const signedUrl = await createInvitationHtmlSignedUrl(
        normalized,
        expiresInSeconds,
    )
    const response = await fetch(signedUrl)
    if (!response.ok) {
        throw new Error(
            `Unable to fetch HTML invitation design (${response.status}).`,
        )
    }

    return response.text()
}

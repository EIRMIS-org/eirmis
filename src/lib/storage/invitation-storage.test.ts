import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    createInvitationHtmlSignedUrl,
    DEFAULT_SIGNED_URL_TTL_SECONDS,
    getInvitationDesignPublicUrl,
    INVITATION_HTML_BUCKET,
    normalizeStoragePath,
} from './invitation-storage'

const mockGetPublicUrl = vi.fn()
const mockCreateSignedUrl = vi.fn()
const mockFrom = vi.fn()
const mockHasSupabaseConfig = vi.fn()
const mockGetSupabaseUrl = vi.fn()

vi.mock('@/lib/supabase', () => ({
    hasSupabaseConfig: () => mockHasSupabaseConfig(),
    getSupabaseUrl: () => mockGetSupabaseUrl(),
    getSupabaseClient: () => ({
        storage: {
            from: mockFrom,
        },
    }),
}))

describe('invitation-storage helpers', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mockFrom.mockReturnValue({
            getPublicUrl: mockGetPublicUrl,
            createSignedUrl: mockCreateSignedUrl,
        })
    })

    afterEach(() => {
        vi.clearAllMocks()
    })

    it('normalizes leading slashes and redundant bucket prefixes', () => {
        expect(normalizeStoragePath('/event-1/hero.png', 'invitation-designs')).toBe(
            'event-1/hero.png',
        )
        expect(
            normalizeStoragePath(
                'invitation-designs/event-1/hero.png',
                'invitation-designs',
            ),
        ).toBe('event-1/hero.png')
    })

    it('uses supabase-js getPublicUrl when Supabase is configured', () => {
        mockHasSupabaseConfig.mockReturnValue(true)
        mockGetPublicUrl.mockReturnValue({
            data: {
                publicUrl:
                    'http://127.0.0.1:54321/storage/v1/object/public/invitation-designs/event-1/hero.png',
            },
        })

        const url = getInvitationDesignPublicUrl(
            'invitation-designs/event-1/hero.png',
            'invitation-designs',
        )

        expect(mockFrom).toHaveBeenCalledWith('invitation-designs')
        expect(mockGetPublicUrl).toHaveBeenCalledWith('event-1/hero.png')
        expect(url).toBe(
            'http://127.0.0.1:54321/storage/v1/object/public/invitation-designs/event-1/hero.png',
        )
    })

    it('falls back to null when Supabase URL is not configured', () => {
        mockHasSupabaseConfig.mockReturnValue(false)
        mockGetSupabaseUrl.mockReturnValue('')

        expect(getInvitationDesignPublicUrl('event-1/hero.png')).toBeNull()
    })

    it('mints a signed URL for invitation-html with default 300s TTL', async () => {
        mockCreateSignedUrl.mockResolvedValue({
            data: { signedUrl: 'https://example.supabase.co/storage/v1/object/sign/invitation-html/e1/a.html?token=abc' },
            error: null,
        })

        const url = await createInvitationHtmlSignedUrl('invitation-html/e1/a.html')

        expect(mockFrom).toHaveBeenCalledWith(INVITATION_HTML_BUCKET)
        expect(mockCreateSignedUrl).toHaveBeenCalledWith(
            'e1/a.html',
            DEFAULT_SIGNED_URL_TTL_SECONDS,
        )
        expect(url).toContain('token=abc')
    })

    it('throws when Storage RLS denies signed URL generation', async () => {
        mockCreateSignedUrl.mockResolvedValue({
            data: null,
            error: { message: 'Object not found' },
        })

        await expect(
            createInvitationHtmlSignedUrl('e1/forbidden.html'),
        ).rejects.toThrow('Object not found')
    })
})

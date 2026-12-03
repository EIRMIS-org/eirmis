import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    createInvitationHtmlSignedUrl,
    DEFAULT_INVITATION_DESIGNS_BUCKET,
    DEFAULT_SIGNED_URL_TTL_SECONDS,
    deleteInvitationDesignImage,
    getInvitationDesignPublicUrl,
    INVITATION_DESIGN_MAX_BYTES,
    INVITATION_HTML_BUCKET,
    loadInvitationHtmlDocument,
    normalizeStoragePath,
    uploadInvitationDesignImage,
    validateInvitationDesignImageContent,
    validateInvitationDesignImageFile,
} from './invitation-storage'

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
const WEBP_HEADER = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])

const mockGetPublicUrl = vi.fn()
const mockCreateSignedUrl = vi.fn()
const mockUpload = vi.fn()
const mockRemove = vi.fn()
const mockFrom = vi.fn()
const mockHasSupabaseConfig = vi.fn()
const mockGetSupabaseUrl = vi.fn()
const mockIsMockMode = vi.fn()

vi.mock('@/lib/supabase', () => ({
    hasSupabaseConfig: () => mockHasSupabaseConfig(),
    getSupabaseUrl: () => mockGetSupabaseUrl(),
    isMockMode: () => mockIsMockMode(),
    getSupabaseClient: () => ({
        storage: {
            from: mockFrom,
        },
    }),
}))

describe('invitation-storage helpers', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mockHasSupabaseConfig.mockReturnValue(true)
        mockIsMockMode.mockReturnValue(false)
        mockFrom.mockReturnValue({
            getPublicUrl: mockGetPublicUrl,
            createSignedUrl: mockCreateSignedUrl,
            upload: mockUpload,
            remove: mockRemove,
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

    it('returns a mock preview URL for invitation-html when in mock mode', async () => {
        mockIsMockMode.mockReturnValue(true)

        const url = await createInvitationHtmlSignedUrl('e1/invitation.html')

        expect(mockCreateSignedUrl).not.toHaveBeenCalled()
        expect(url).toMatch(/^(blob:|data:text\/html)/)
        if (url.startsWith('blob:') && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(url)
        }
    })

    it('validates gallery image MIME type and size constraints', () => {
        const validPng = new File(['abc'], 'hero.png', { type: 'image/png' })
        expect(validateInvitationDesignImageFile(validPng)).toBeNull()

        const badType = new File(['abc'], 'doc.pdf', { type: 'application/pdf' })
        expect(validateInvitationDesignImageFile(badType)).toMatch(/JPEG, PNG, and WebP/i)

        const emptyFile = new File([], 'empty.jpg', { type: 'image/jpeg' })
        expect(validateInvitationDesignImageFile(emptyFile)).toMatch(/empty/i)

        const oversized = new File(
            [new Uint8Array(INVITATION_DESIGN_MAX_BYTES + 1)],
            'huge.webp',
            { type: 'image/webp' },
        )
        expect(validateInvitationDesignImageFile(oversized)).toMatch(/5 MB/i)
    })

    it('validates gallery image file signatures against declared MIME types', async () => {
        const validPng = new File([PNG_HEADER], 'hero.png', { type: 'image/png' })
        const validJpeg = new File([JPEG_HEADER], 'hero.jpg', { type: 'image/jpeg' })
        const validWebp = new File([WEBP_HEADER], 'hero.webp', { type: 'image/webp' })

        await expect(validateInvitationDesignImageContent(validPng)).resolves.toBeNull()
        await expect(validateInvitationDesignImageContent(validJpeg)).resolves.toBeNull()
        await expect(validateInvitationDesignImageContent(validWebp)).resolves.toBeNull()

        const spoofedPng = new File(['not a real image'], 'hero.png', {
            type: 'image/png',
        })
        await expect(validateInvitationDesignImageContent(spoofedPng)).resolves.toMatch(
            /valid JPEG, PNG, or WebP/i,
        )

        const mismatchedJpegAsPng = new File([JPEG_HEADER], 'renamed.png', {
            type: 'image/png',
        })
        await expect(
            validateInvitationDesignImageContent(mismatchedJpegAsPng),
        ).resolves.toMatch(/does not match/i)
    })

    it('uploads a validated gallery image under <event_id>/<uuid>-<filename>', async () => {
        const file = new File([PNG_HEADER], 'My Stage Photo!.png', {
            type: 'image/png',
        })
        mockUpload.mockImplementation(async (objectPath: string) => ({
            data: { path: objectPath },
            error: null,
        }))

        const eventId = '55555555-5555-5555-5555-555555555555'
        const storedPath = await uploadInvitationDesignImage(eventId, file)

        expect(mockFrom).toHaveBeenCalledWith(DEFAULT_INVITATION_DESIGNS_BUCKET)
        expect(mockUpload).toHaveBeenCalledWith(
            expect.stringMatching(
                new RegExp(`^${eventId}/[a-zA-Z0-9-]+-My-Stage-Photo\\.png$`),
            ),
            file,
            expect.objectContaining({
                contentType: 'image/png',
                upsert: false,
            }),
        )
        expect(storedPath).toMatch(
            new RegExp(`^${eventId}/[a-zA-Z0-9-]+-My-Stage-Photo\\.png$`),
        )
    })

    it('rejects a spoofed non-image file before uploading to Storage', async () => {
        const spoofed = new File(['plain text pretending to be png'], 'hero.png', {
            type: 'image/png',
        })

        await expect(
            uploadInvitationDesignImage('55555555-5555-5555-5555-555555555555', spoofed),
        ).rejects.toThrow(/valid JPEG, PNG, or WebP/i)
        expect(mockUpload).not.toHaveBeenCalled()
    })

    it('synthesizes a deterministic mock path on upload when in mock mode', async () => {
        mockIsMockMode.mockReturnValue(true)
        const file = new File([JPEG_HEADER], 'banner.jpg', { type: 'image/jpeg' })

        const path = await uploadInvitationDesignImage('event-42', file)

        expect(mockUpload).not.toHaveBeenCalled()
        expect(path).toMatch(/^event-42\/[a-zA-Z0-9-]+-banner\.jpg$/)
    })

    it('removes a gallery image object from invitation-designs Storage', async () => {
        mockRemove.mockResolvedValue({ data: [], error: null })

        await deleteInvitationDesignImage('invitation-designs/event-1/hero.png')

        expect(mockFrom).toHaveBeenCalledWith(DEFAULT_INVITATION_DESIGNS_BUCKET)
        expect(mockRemove).toHaveBeenCalledWith(['event-1/hero.png'])
    })

    it('skips Storage removal in mock mode', async () => {
        mockIsMockMode.mockReturnValue(true)

        await deleteInvitationDesignImage('event-1/hero.png')

        expect(mockRemove).not.toHaveBeenCalled()
    })

    it('loads HTML document via signed URL in live mode', async () => {
        mockCreateSignedUrl.mockResolvedValue({
            data: { signedUrl: 'https://example.supabase.co/storage/v1/object/sign/invitation-html/e1/a.html?token=abc' },
            error: null,
        })
        const fetchSpy = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(
                new Response('<html><body><h1>Hello</h1></body></html>', {
                    status: 200,
                    headers: { 'content-type': 'text/plain' },
                }),
            )

        const html = await loadInvitationHtmlDocument('e1/a.html')

        expect(fetchSpy).toHaveBeenCalledWith(
            'https://example.supabase.co/storage/v1/object/sign/invitation-html/e1/a.html?token=abc',
        )
        expect(html).toContain('<h1>Hello</h1>')
        fetchSpy.mockRestore()
    })
})

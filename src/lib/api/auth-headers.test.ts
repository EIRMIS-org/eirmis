import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    ApiError,
    createEvent,
    getAdminProfile,
    listEvents,
    setAccessTokenProvider,
    setRole,
    updateInvitation,
} from './index'

describe('API auth headers & PostgREST representation unwrapping', () => {
    afterEach(() => {
        vi.unstubAllEnvs()
        vi.restoreAllMocks()
        setAccessTokenProvider(null)
        setRole('organizer')
    })

    it('uses live JWT from accessTokenProvider and ignores per-request role override when VITE_USE_MOCK=false', async () => {
        vi.stubEnv('VITE_USE_MOCK', 'false')
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
        vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_testkey')

        setAccessTokenProvider(() => 'live-jwt-header.payload.sig')

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify([]), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        )

        // getAdminProfile passes `{ role: 'admin' }` internally — in live mode
        // the real JWT must still be used rather than fake-admin-jwt.
        await getAdminProfile()

        expect(fetchSpy).toHaveBeenCalledTimes(1)
        const [url, init] = fetchSpy.mock.calls[0]
        expect(url).toBe('https://example.supabase.co/rest/v1/admin_profiles')
        const headers = init?.headers as Record<string, string>
        expect(headers.apikey).toBe('sb_publishable_testkey')
        expect(headers.Authorization).toBe('Bearer live-jwt-header.payload.sig')
    })

    it('omits Bearer header for anonymous requests when using an opaque sb_publishable_ key', async () => {
        vi.stubEnv('VITE_USE_MOCK', 'false')
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
        vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_testkey')
        setAccessTokenProvider(() => null)

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify([]), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        )

        await listEvents()

        const [, init] = fetchSpy.mock.calls[0]
        const headers = init?.headers as Record<string, string>
        expect(headers.apikey).toBe('sb_publishable_testkey')
        expect(headers.Authorization).toBeUndefined()
    })

    it('attaches legacy anon JWT as Bearer token for anonymous requests in live mode', async () => {
        vi.stubEnv('VITE_USE_MOCK', 'false')
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
        vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', '')
        vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'eyJ.anon.jwt')
        setAccessTokenProvider(() => null)

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify([]), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        )

        await listEvents()

        const [, init] = fetchSpy.mock.calls[0]
        const headers = init?.headers as Record<string, string>
        expect(headers.apikey).toBe('eyJ.anon.jwt')
        expect(headers.Authorization).toBe('Bearer eyJ.anon.jwt')
    })

    it('unwraps single-element PostgREST representation arrays into a bare object', async () => {
        vi.stubEnv('VITE_USE_MOCK', 'false')
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
        vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_testkey')
        setAccessTokenProvider(() => 'live-jwt.payload.sig')

        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify([{ id: 'evt-99', title: 'Live Gala', slug: 'live-gala' }]),
                {
                    status: 201,
                    headers: { 'Content-Type': 'application/json' },
                },
            ),
        )

        const created = await createEvent({
            title: 'Live Gala',
            slug: 'live-gala',
            starts_at: '2026-12-01T10:00:00Z',
            ends_at: '2026-12-01T12:00:00Z',
            event_timezone: 'Asia/Manila',
            capacity: 100,
            rsvp_deadline: '2026-11-30T10:00:00Z',
            visibility_mode: 'open_registration',
        })

        expect(created.id).toBe('evt-99')
        expect(created.title).toBe('Live Gala')
    })

    it('throws a 404 PGRST116 ApiError when a single-row PATCH returns an empty array', async () => {
        vi.stubEnv('VITE_USE_MOCK', 'false')
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
        vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_testkey')
        setAccessTokenProvider(() => 'live-jwt.payload.sig')

        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify([]), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        )

        await expect(
            updateInvitation('inv-missing', { status: 'accepted' }),
        ).rejects.toMatchObject({
            name: 'ApiError',
            code: 'PGRST116',
            status: 404,
        } satisfies Partial<ApiError>)
    })
})

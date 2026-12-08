// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthChangeEvent, Session as SupabaseSession } from '@supabase/supabase-js'
import { listEvents } from '@/lib/api'
import * as supabaseModule from '@/lib/supabase'
import * as resolveModule from './resolve-live-session'
import { SessionProvider } from './session-context'
import { useSession } from './use-session'

function LiveSessionHarness() {
    const {
        mode,
        role,
        userId,
        isLoading,
        sessionError,
        signInWithPassword,
        signOut,
    } = useSession()
    return (
        <div>
            <span data-testid="mode">{mode}</span>
            <span data-testid="role">{role}</span>
            <span data-testid="user-id">{userId ?? 'none'}</span>
            <span data-testid="loading">{String(isLoading)}</span>
            <span data-testid="error">{sessionError ?? 'none'}</span>
            <button
                type="button"
                onClick={() => void signInWithPassword('organizer@example.com', 'password123')}
            >
                Password sign in
            </button>
            <button type="button" onClick={() => void signOut()}>
                Sign out
            </button>
        </div>
    )
}

function makeSupabaseSession(token: string, userId = 'u-org-1'): SupabaseSession {
    return {
        access_token: token,
        refresh_token: 'refresh-token',
        expires_in: 3600,
        token_type: 'bearer',
        user: {
            id: userId,
            email: 'organizer@example.com',
            app_metadata: { provider: 'email' },
            user_metadata: { full_name: 'Maria Santos' },
            aud: 'authenticated',
            created_at: '2026-01-01T00:00:00Z',
        },
    } as SupabaseSession
}

describe('SupabaseSessionProvider', () => {
    afterEach(() => {
        cleanup()
        vi.unstubAllEnvs()
        vi.restoreAllMocks()
        window.localStorage.removeItem('eirmis.session.role')
    })

    function setupMockSupabase(initialSession: SupabaseSession | null) {
        let currentSession = initialSession
        let authCallback:
            | ((event: AuthChangeEvent, session: SupabaseSession | null) => void)
            | null = null
        const signOut = vi.fn(async () => {
            currentSession = null
            return { error: null }
        })
        const signInWithPassword = vi.fn(async () => {
            const next = makeSupabaseSession('jwt-from-password')
            currentSession = next
            authCallback?.('SIGNED_IN', next)
            return { data: { session: next, user: next.user }, error: null }
        })
        const getSession = vi.fn(async () => ({
            data: { session: currentSession },
            error: null,
        }))
        const unsubscribe = vi.fn()

        const mockClient = {
            auth: {
                getSession,
                signInWithPassword,
                onAuthStateChange: vi.fn((cb) => {
                    authCallback = cb
                    return { data: { subscription: { unsubscribe } } }
                }),
                signOut,
            },
        }

        vi.stubEnv('VITE_USE_MOCK', 'false')
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
        vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_testkey')
        vi.spyOn(supabaseModule, 'getSupabaseClient').mockReturnValue(
            mockClient as unknown as supabaseModule.TypedSupabaseClient,
        )

        return {
            getSession,
            signOut,
            unsubscribe,
            setCurrentSession: (next: SupabaseSession | null) => {
                currentSession = next
            },
            emitAuth: (event: AuthChangeEvent, session: SupabaseSession | null) => {
                currentSession = session
                authCallback?.(event, session)
            },
        }
    }

    it('hydrates initial session, always reads fresh JWT from getSession(), and clears on signOut', async () => {
        const user = userEvent.setup()
        const initial = makeSupabaseSession('jwt-initial')
        const { emitAuth, setCurrentSession, signOut } = setupMockSupabase(initial)

        const resolveSpy = vi.spyOn(resolveModule, 'resolveLiveSession').mockResolvedValue({
            role: 'organizer',
            availableRoles: ['organizer'],
            profile: {
                name: 'Maria Santos',
                email: 'organizer@example.com',
                initials: 'MS',
            },
            organizerStatus: 'active',
            userId: 'u-org-1',
        })

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
            async () =>
                new Response(JSON.stringify([]), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                }),
        )

        render(
            <SessionProvider>
                <LiveSessionHarness />
            </SessionProvider>,
        )

        expect(screen.getByTestId('mode')).toHaveTextContent('supabase')
        await waitFor(() => {
            expect(screen.getByTestId('loading')).toHaveTextContent('false')
            expect(screen.getByTestId('role')).toHaveTextContent('organizer')
            expect(screen.getByTestId('user-id')).toHaveTextContent('u-org-1')
        })
        expect(resolveSpy).toHaveBeenCalledTimes(1)

        // Simulate a waking tab where getSession() auto-refreshes the JWT before
        // TOKEN_REFRESHED fires: outgoing API requests must send the refreshed JWT.
        setCurrentSession(makeSupabaseSession('jwt-auto-refreshed'))
        await listEvents()
        const [, init] = fetchSpy.mock.calls[0]
        expect((init?.headers as Record<string, string>).Authorization).toBe(
            'Bearer jwt-auto-refreshed',
        )

        // TOKEN_REFRESHED does not re-run role resolution.
        act(() => {
            emitAuth('TOKEN_REFRESHED', makeSupabaseSession('jwt-auto-refreshed'))
        })
        expect(resolveSpy).toHaveBeenCalledTimes(1)

        // Sign out clears state and calls supabase.auth.signOut().
        await user.click(screen.getByRole('button', { name: /sign out/i }))
        expect(signOut).toHaveBeenCalledTimes(1)
        expect(screen.getByTestId('role')).toHaveTextContent('public')
        expect(screen.getByTestId('user-id')).toHaveTextContent('none')
    })

    it('deduplicates role resolution when signInWithPassword and SIGNED_IN fire together', async () => {
        const user = userEvent.setup()
        setupMockSupabase(null)

        const resolveSpy = vi.spyOn(resolveModule, 'resolveLiveSession').mockResolvedValue({
            role: 'organizer',
            availableRoles: ['organizer'],
            profile: {
                name: 'Maria Santos',
                email: 'organizer@example.com',
                initials: 'MS',
            },
            organizerStatus: 'active',
            userId: 'u-org-1',
        })

        render(
            <SessionProvider>
                <LiveSessionHarness />
            </SessionProvider>,
        )

        await waitFor(() => {
            expect(screen.getByTestId('loading')).toHaveTextContent('false')
        })

        await user.click(screen.getByRole('button', { name: /password sign in/i }))

        await waitFor(() => {
            expect(screen.getByTestId('role')).toHaveTextContent('organizer')
        })
        expect(resolveSpy).toHaveBeenCalledTimes(1)
    })

    it('fails closed with sessionError when onAuthStateChange hydration rejects', async () => {
        const { emitAuth } = setupMockSupabase(null)

        vi.spyOn(resolveModule, 'resolveLiveSession').mockRejectedValue(
            new Error('Network unavailable'),
        )

        render(
            <SessionProvider>
                <LiveSessionHarness />
            </SessionProvider>,
        )

        await waitFor(() => {
            expect(screen.getByTestId('loading')).toHaveTextContent('false')
        })

        act(() => {
            emitAuth('SIGNED_IN', makeSupabaseSession('jwt-signed-in'))
        })

        await waitFor(() => {
            expect(screen.getByTestId('error')).toHaveTextContent('Network unavailable')
            expect(screen.getByTestId('role')).toHaveTextContent('public')
        })
    })

    it('falls back to local signOut when global signOut returns an error', async () => {
        const user = userEvent.setup()
        const { signOut } = setupMockSupabase(makeSupabaseSession('jwt-active'))
        signOut
            .mockResolvedValueOnce({ error: { message: 'Network error' } } as never)
            .mockResolvedValueOnce({ error: null } as never)

        vi.spyOn(resolveModule, 'resolveLiveSession').mockResolvedValue({
            role: 'organizer',
            availableRoles: ['organizer'],
            profile: {
                name: 'Maria Santos',
                email: 'organizer@example.com',
                initials: 'MS',
            },
            organizerStatus: 'active',
            userId: 'u-org-1',
        })

        render(
            <SessionProvider>
                <LiveSessionHarness />
            </SessionProvider>,
        )

        await waitFor(() => {
            expect(screen.getByTestId('role')).toHaveTextContent('organizer')
        })

        await user.click(screen.getByRole('button', { name: /sign out/i }))

        await waitFor(() => {
            expect(signOut).toHaveBeenCalledTimes(2)
        })
        expect(signOut).toHaveBeenNthCalledWith(1)
        expect(signOut).toHaveBeenNthCalledWith(2, { scope: 'local' })
        expect(screen.getByTestId('role')).toHaveTextContent('public')
    })
})

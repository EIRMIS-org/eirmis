/**
 * src/app/providers/session-context.tsx
 *
 * Single source of truth for *who is using the app*.
 *
 * Supports two adapters behind the same `Session` interface, chosen via
 * `isMockMode()`:
 *   - Mock mode (`VITE_USE_MOCK !== 'false'` in dev/test): preserves the M4
 *     localStorage role switcher and static `ROLE_TOKENS` so MSW-backed dev
 *     and Vitest suites work unchanged.
 *   - Live mode (`VITE_USE_MOCK=false` or production builds): wires real
 *     Supabase Auth (`getSession`, `onAuthStateChange`, `signInWithPassword`,
 *     `signInWithOtp`, `signInWithOAuth`, `signOut`), registers a live JWT
 *     provider on `src/lib/api`, and resolves roles/profiles via `src/lib/api`
 *     contract operations.
 */

import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from 'react'
import type { Session as SupabaseSession } from '@supabase/supabase-js'
import {
    setAccessTokenProvider,
    setRole,
    type OrganizerStatus,
    type Role,
} from '@/lib/api'
import {
    getAuthRedirectUrl,
    getSupabaseClient,
    hasSupabaseConfig,
    isMockMode,
} from '@/lib/supabase'
import {
    resolveLiveSession,
    roleForPortalPath,
} from './resolve-live-session'
import {
    SESSION_PROFILES,
    isAuthenticatedRole,
    type AuthenticatedRole,
    type SessionProfile,
} from './session-profiles'
import {
    SessionContext,
    type Session,
    type SessionRoleResolution,
} from './use-session'

export type { Session } from './use-session'

const STORAGE_KEY = 'eirmis.session.role'
const REDIRECT_STORAGE_KEY = 'eirmis.auth.redirect'

function readPersistedRole(): AuthenticatedRole | null {
    try {
        const stored = window.localStorage.getItem(STORAGE_KEY)
        return isAuthenticatedRole(stored) ? stored : null
    } catch {
        return null
    }
}

function persistRole(role: Role): void {
    try {
        if (role === 'public') {
            window.localStorage.removeItem(STORAGE_KEY)
        } else {
            window.localStorage.setItem(STORAGE_KEY, role)
        }
    } catch {
        // Ignore persistence failures; the in-memory session still works.
    }
}

function readPreferredLiveRole(): AuthenticatedRole | null {
    try {
        const savedRedirect = window.sessionStorage.getItem(REDIRECT_STORAGE_KEY)
        const redirectRole = roleForPortalPath(savedRedirect)
        if (redirectRole) return redirectRole
    } catch {
        // Ignore sessionStorage errors.
    }
    const pathnameRole =
        typeof window !== 'undefined'
            ? roleForPortalPath(window.location.pathname)
            : null
    if (pathnameRole) return pathnameRole
    return readPersistedRole()
}

function unavailableInMock(action: string): Promise<never> {
    return Promise.reject(
        new Error(`${action} is only available when VITE_USE_MOCK=false.`),
    )
}

function MockSessionProvider({ children }: { children: ReactNode }) {
    const [role, setSessionRole] = useState<Role>(() => {
        const persisted = readPersistedRole()
        setRole(persisted ?? 'public')
        return persisted ?? 'public'
    })

    const signIn = useCallback((next: AuthenticatedRole) => {
        setRole(next)
        persistRole(next)
        setSessionRole(next)
    }, [])

    const signOut = useCallback(async () => {
        setRole('public')
        persistRole('public')
        setSessionRole('public')
    }, [])

    useEffect(() => {
        setAccessTokenProvider(null)
        setRole(role)
    }, [role])

    const signInWithPassword = useCallback(
        (): Promise<SessionRoleResolution> =>
            unavailableInMock('Email/password sign-in'),
        [],
    )
    const signInWithMagicLink = useCallback(
        () => unavailableInMock('Magic-link sign-in'),
        [],
    )
    const signInWithGoogle = useCallback(
        () => unavailableInMock('Google OAuth sign-in'),
        [],
    )

    const value = useMemo<Session>(
        () => ({
            mode: 'mock',
            role,
            availableRoles: role === 'public' ? [] : [role],
            organizerStatus: role === 'organizer' ? 'active' : null,
            userId: null,
            profile: role === 'public' ? null : SESSION_PROFILES[role],
            isAuthenticated: role !== 'public',
            isLoading: false,
            sessionError: null,
            signIn,
            switchRole: signIn,
            signInWithPassword,
            signInWithMagicLink,
            signInWithGoogle,
            signOut,
        }),
        [role, signIn, signInWithPassword, signInWithMagicLink, signInWithGoogle, signOut],
    )

    return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

interface LiveAuthState {
    role: Role
    availableRoles: AuthenticatedRole[]
    organizerStatus: OrganizerStatus | null
    userId: string | null
    profile: SessionProfile | null
    isLoading: boolean
    sessionError: string | null
}

const SIGNED_OUT_STATE: LiveAuthState = {
    role: 'public',
    availableRoles: [],
    organizerStatus: null,
    userId: null,
    profile: null,
    isLoading: false,
    sessionError: null,
}

function toSessionErrorMessage(err: unknown): string {
    return err instanceof Error && err.message
        ? err.message
        : 'Unable to verify your account permissions. Please try signing in again.'
}

function SupabaseSessionProvider({ children }: { children: ReactNode }) {
    const [state, setState] = useState<LiveAuthState>(() => ({
        ...SIGNED_OUT_STATE,
        isLoading: hasSupabaseConfig(),
    }))
    const resolveSeqRef = useRef(0)
    const inFlightHydrationRef = useRef<{
        key: string
        promise: Promise<SessionRoleResolution>
    } | null>(null)
    const lastHydratedRef = useRef<{
        key: string
        result: SessionRoleResolution
    } | null>(null)

    const hydrateFromSupabaseSession = useCallback(
        (
            supabaseSession: SupabaseSession | null,
            preferredRole?: AuthenticatedRole | null,
        ): Promise<SessionRoleResolution> => {
            if (!supabaseSession?.user) {
                const seq = ++resolveSeqRef.current
                inFlightHydrationRef.current = null
                lastHydratedRef.current = null
                setRole('public')
                persistRole('public')
                if (seq === resolveSeqRef.current) {
                    setState(SIGNED_OUT_STATE)
                }
                return Promise.resolve({ role: 'public', organizerStatus: null })
            }

            const sessionKey = `${supabaseSession.user.id}:${supabaseSession.access_token}`
            if (inFlightHydrationRef.current?.key === sessionKey) {
                return inFlightHydrationRef.current.promise
            }
            if (lastHydratedRef.current?.key === sessionKey) {
                return Promise.resolve(lastHydratedRef.current.result)
            }

            const seq = ++resolveSeqRef.current
            const promise = (async (): Promise<SessionRoleResolution> => {
                try {
                    const resolved = await resolveLiveSession(
                        supabaseSession.user,
                        preferredRole ?? readPreferredLiveRole(),
                    )
                    const result: SessionRoleResolution = {
                        role: resolved.role,
                        organizerStatus: resolved.organizerStatus,
                    }

                    if (seq === resolveSeqRef.current) {
                        lastHydratedRef.current = { key: sessionKey, result }
                        setRole(resolved.role)
                        persistRole(resolved.role)
                        setState({
                            role: resolved.role,
                            availableRoles: resolved.availableRoles,
                            organizerStatus: resolved.organizerStatus,
                            userId: resolved.userId,
                            profile: resolved.profile,
                            isLoading: false,
                            sessionError: null,
                        })
                    }

                    return result
                } catch (err) {
                    // Fail closed: never downgrade an authenticated user to `guest`
                    // when identity lookups fail due to network/auth/RLS errors.
                    // Ignore stale failures so an older lookup cannot overwrite a newer session.
                    if (seq === resolveSeqRef.current) {
                        lastHydratedRef.current = null
                        setRole('public')
                        persistRole('public')
                        setState({
                            ...SIGNED_OUT_STATE,
                            sessionError: toSessionErrorMessage(err),
                        })
                    }
                    throw err
                } finally {
                    if (inFlightHydrationRef.current?.key === sessionKey) {
                        inFlightHydrationRef.current = null
                    }
                }
            })()

            inFlightHydrationRef.current = { key: sessionKey, promise }
            return promise
        },
        [],
    )

    useEffect(() => {
        if (!hasSupabaseConfig()) {
            setAccessTokenProvider(null)
            setRole('public')
            return
        }

        const client = getSupabaseClient()

        // Always delegate to `client.auth.getSession()` so supabase-js can
        // return its cached valid JWT or auto-refresh an expired one after tab sleep.
        setAccessTokenProvider(async () => {
            const { data } = await client.auth.getSession()
            return data.session?.access_token ?? null
        })

        let active = true

        const safeHydrate = (nextSession: SupabaseSession | null) => {
            void hydrateFromSupabaseSession(nextSession).catch(() => {
                // Error state is already recorded inside hydrateFromSupabaseSession.
            })
        }

        void client.auth
            .getSession()
            .then(({ data }) => {
                if (!active) return
                safeHydrate(data.session)
            })
            .catch((err) => {
                if (!active) return
                setRole('public')
                setState({
                    ...SIGNED_OUT_STATE,
                    sessionError: toSessionErrorMessage(err),
                })
            })

        const { data: subscription } = client.auth.onAuthStateChange(
            (event, nextSession) => {
                if (!active) return

                if (event === 'TOKEN_REFRESHED') {
                    return
                }

                if (event === 'SIGNED_OUT' || !nextSession) {
                    safeHydrate(null)
                    return
                }

                // Defer API lookups out of the synchronous auth callback to avoid
                // supabase-js lock contention during token refresh/sign-in.
                queueMicrotask(() => {
                    if (!active) return
                    safeHydrate(nextSession)
                })
            },
        )

        return () => {
            active = false
            subscription.subscription.unsubscribe()
            setAccessTokenProvider(null)
        }
    }, [hydrateFromSupabaseSession])

    const switchRole = useCallback((next: AuthenticatedRole) => {
        setState((prev) => {
            if (!prev.availableRoles.includes(next)) {
                return prev
            }
            setRole(next)
            persistRole(next)
            return { ...prev, role: next }
        })
    }, [])

    const signInWithPassword = useCallback(
        async (email: string, password: string): Promise<SessionRoleResolution> => {
            const client = getSupabaseClient()
            const { data, error } = await client.auth.signInWithPassword({
                email: email.trim(),
                password,
            })
            if (error) {
                throw new Error(error.message)
            }
            return hydrateFromSupabaseSession(data.session)
        },
        [hydrateFromSupabaseSession],
    )

    const signInWithMagicLink = useCallback(
        async (email: string, redirectPath = '/') => {
            const client = getSupabaseClient()
            const { error } = await client.auth.signInWithOtp({
                email: email.trim(),
                options: {
                    emailRedirectTo: getAuthRedirectUrl(redirectPath),
                },
            })
            if (error) {
                throw new Error(error.message)
            }
        },
        [],
    )

    const signInWithGoogle = useCallback(async (redirectPath = '/') => {
        const client = getSupabaseClient()
        const { error } = await client.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: getAuthRedirectUrl(redirectPath),
            },
        })
        if (error) {
            throw new Error(error.message)
        }
    }, [])

    const signOut = useCallback(async () => {
        resolveSeqRef.current += 1
        inFlightHydrationRef.current = null
        lastHydratedRef.current = null
        setRole('public')
        persistRole('public')
        setState(SIGNED_OUT_STATE)
        if (hasSupabaseConfig()) {
            const client = getSupabaseClient()
            try {
                const { error } = await client.auth.signOut()
                if (error) {
                    // Global sign-out failed; remove the local session without relying on network.
                    await client.auth.signOut({ scope: 'local' })
                }
            } catch {
                await client.auth.signOut({ scope: 'local' })
            }
        }
    }, [])

    const value = useMemo<Session>(
        () => ({
            mode: 'supabase',
            role: state.role,
            availableRoles: state.availableRoles,
            organizerStatus: state.organizerStatus,
            userId: state.userId,
            profile: state.profile,
            isAuthenticated: state.role !== 'public',
            isLoading: state.isLoading,
            sessionError: state.sessionError,
            signIn: switchRole,
            switchRole,
            signInWithPassword,
            signInWithMagicLink,
            signInWithGoogle,
            signOut,
        }),
        [
            state,
            switchRole,
            signInWithPassword,
            signInWithMagicLink,
            signInWithGoogle,
            signOut,
        ],
    )

    return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function SessionProvider({ children }: { children: ReactNode }) {
    if (isMockMode()) {
        return <MockSessionProvider>{children}</MockSessionProvider>
    }
    return <SupabaseSessionProvider>{children}</SupabaseSessionProvider>
}

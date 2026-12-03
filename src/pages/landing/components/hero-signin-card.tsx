import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
    AlertCircle,
    ArrowRight,
    CalendarDays,
    CheckCircle2,
    KeyRound,
    Loader2,
    LogOut,
    Mail,
    ScanLine,
    ShieldCheck,
    TicketCheck,
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { defaultRouteForRole } from '@/app/providers/resolve-live-session'
import { useSession } from '@/app/providers/use-session'
import type { AuthenticatedRole } from '@/app/providers/session-profiles'
import { REDIRECT_STORAGE_KEY } from '@/app/routing/role-guard'
import { cn } from '@/lib/utils'

interface RoleOption {
    role: AuthenticatedRole
    title: string
    description: string
    destination: string
    buttonTitle: string
    icon: typeof CalendarDays
    iconClassName: string
}

// Guest first: the landing page's primary audience.
const ROLE_OPTIONS: RoleOption[] = [
    {
        role: 'guest',
        title: 'Event Guest',
        description:
            'Open your invitations, respond to an RSVP, and manage your party.',
        destination: '/guest',
        buttonTitle: 'Continue as Guest',
        icon: TicketCheck,
        iconClassName: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    },
    {
        role: 'organizer',
        title: 'Event Organizer',
        description:
            'Create events, manage invitations, and coordinate every RSVP.',
        destination: '/organizer',
        buttonTitle: 'Continue as Organizer',
        icon: CalendarDays,
        iconClassName: 'border-teal-200 bg-teal-50 text-teal-700',
    },
    {
        role: 'admin',
        title: 'System Administrator',
        description: 'Review organizer access and manage platform-wide settings.',
        destination: '/admin',
        buttonTitle: 'Continue as Admin',
        icon: ShieldCheck,
        iconClassName: 'border-sky-200 bg-sky-50 text-sky-700',
    },
    {
        role: 'checkin',
        title: 'Check-in Staff',
        description: 'Verify guest passes and keep the entrance moving smoothly.',
        destination: '/staff',
        buttonTitle: 'Continue as Staff',
        icon: ScanLine,
        iconClassName: 'border-amber-200 bg-amber-50 text-amber-700',
    },
]

const ROLE_LABELS: Record<AuthenticatedRole, string> = {
    organizer: 'Organizer Portal',
    admin: 'Admin Portal',
    guest: 'Guest Portal',
    checkin: 'Check-in Staff Portal',
}

/** Portal root per role — used to validate saved redirects. */
const ROLE_PORTAL_PREFIXES: Record<AuthenticatedRole, string> = {
    organizer: '/organizer',
    admin: '/admin',
    guest: '/guest',
    checkin: '/staff',
}

const DUMMY_ORIGIN = 'https://eirmis.invalid'

function isPortalRoute(saved: string, portalPrefix: string): boolean {
    if (!saved.startsWith('/') || saved.startsWith('//')) {
        return false
    }
    try {
        const url = new URL(saved, DUMMY_ORIGIN)
        if (url.origin !== DUMMY_ORIGIN) {
            return false
        }
        return (
            url.pathname === portalPrefix ||
            url.pathname.startsWith(`${portalPrefix}/`)
        )
    } catch {
        return false
    }
}

function peekSavedRedirect(): string | null {
    try {
        return window.sessionStorage.getItem(REDIRECT_STORAGE_KEY)
    } catch {
        return null
    }
}

/**
 * Honor the RoleGuard redirect-memory key only when the saved route belongs
 * to the portal being signed into. A stale redirect for a different portal
 * (e.g. an earlier unauthenticated visit to /admin) must not route this
 * sign-in to a guard that rejects it with 403.
 */
function resolveDestination(role: AuthenticatedRole, destination: string): string {
    const portalPrefix = ROLE_PORTAL_PREFIXES[role]
    try {
        const saved = window.sessionStorage.getItem(REDIRECT_STORAGE_KEY)
        if (saved) {
            window.sessionStorage.removeItem(REDIRECT_STORAGE_KEY)
            if (isPortalRoute(saved, portalPrefix)) {
                return saved
            }
        }
    } catch {
        // Ignore sessionStorage errors.
    }
    return destination
}

function hasAuthCallbackParams(): boolean {
    if (typeof window === 'undefined') return false
    const search = new URLSearchParams(window.location.search)
    const hash = window.location.hash
    return (
        search.has('code') ||
        hash.includes('access_token=') ||
        hash.includes('type=magiclink') ||
        hash.includes('type=recovery')
    )
}

function readAuthCallbackError(): string | null {
    if (typeof window === 'undefined') return null
    const search = new URLSearchParams(window.location.search)
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const raw =
        search.get('error_description') ??
        hashParams.get('error_description') ??
        search.get('error') ??
        hashParams.get('error')
    if (!raw) return null
    try {
        return decodeURIComponent(raw.replace(/\+/g, ' '))
    } catch {
        return raw
    }
}

function MockSignInCard() {
    const navigate = useNavigate()
    const { signIn } = useSession()

    function handleSignIn(option: RoleOption) {
        const destination = resolveDestination(option.role, option.destination)
        signIn(option.role)
        navigate(destination)
    }

    return (
        <div
            id="sign-in"
            className="scroll-mt-20 rounded-2xl bg-white p-6 shadow-2xl sm:p-7"
        >
            <h2 className="font-heading text-lg font-extrabold tracking-tight text-slate-900">
                Sign in to EIRMIS
            </h2>
            <p className="mt-1 text-xs text-slate-500">
                Pick a portal to enter &mdash; sign-in is simulated in this preview.
            </p>

            <ul className="mt-4 list-none space-y-2 p-0">
                {ROLE_OPTIONS.map((option) => {
                    const Icon = option.icon

                    return (
                        <li key={option.role}>
                            <button
                                type="button"
                                onClick={() => handleSignIn(option)}
                                className="group flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-left transition-colors hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                            >
                                <span
                                    className={cn(
                                        'flex size-9 shrink-0 items-center justify-center rounded-lg border',
                                        option.iconClassName,
                                    )}
                                >
                                    <Icon className="size-4" aria-hidden="true" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-bold text-slate-900">
                                        {option.buttonTitle}
                                    </span>
                                    <span className="block truncate text-xs text-slate-500">
                                        {option.description}
                                    </span>
                                </span>
                                <ArrowRight
                                    className="size-4 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5"
                                    aria-hidden="true"
                                />
                            </button>
                        </li>
                    )
                })}
            </ul>

            <p className="mt-4 border-t border-slate-100 pt-3 text-[11px] text-slate-400">
                Mock authentication for this preview.
            </p>
        </div>
    )
}

type EmailAuthTab = 'password' | 'magic-link'

function LiveSignInCard() {
    const navigate = useNavigate()
    const {
        role,
        availableRoles,
        organizerStatus,
        profile,
        isAuthenticated,
        isLoading,
        sessionError,
        switchRole,
        signInWithPassword,
        signInWithMagicLink,
        signInWithGoogle,
        signOut,
    } = useSession()

    const [tab, setTab] = useState<EmailAuthTab>('password')
    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const [googleSubmitting, setGoogleSubmitting] = useState(false)
    const [errorMessage, setErrorMessage] = useState<string | null>(() =>
        readAuthCallbackError(),
    )
    const [magicLinkSentTo, setMagicLinkSentTo] = useState<string | null>(null)
    const visibleError = errorMessage ?? sessionError

    const hadCallbackOnMountRef = useRef(hasAuthCallbackParams())
    const handledRedirectRef = useRef(false)

    // Strip OAuth/magic-link error query/hash params from the address bar after
    // surfacing them in the sign-in card.
    useEffect(() => {
        if (errorMessage && readAuthCallbackError()) {
            window.history.replaceState(null, '', window.location.pathname)
        }
    }, [errorMessage])

    // After a magic-link or OAuth callback lands on `/`, route the user to their
    // saved deep link (if authorized) or default portal once hydration finishes.
    useEffect(() => {
        if (isLoading || !isAuthenticated || role === 'public' || handledRedirectRef.current) {
            return
        }
        const saved = peekSavedRedirect()
        const shouldAutoRedirect = hadCallbackOnMountRef.current || Boolean(saved)
        if (!shouldAutoRedirect) {
            return
        }

        handledRedirectRef.current = true
        const fallback = defaultRouteForRole(role, organizerStatus)
        const target =
            role === 'organizer' && organizerStatus !== 'active'
                ? '/pending-verification'
                : resolveDestination(role, fallback)
        navigate(target, { replace: true })
    }, [isAuthenticated, isLoading, navigate, organizerStatus, role])

    async function handlePasswordSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        setErrorMessage(null)
        setMagicLinkSentTo(null)

        if (!email.trim() || !password) {
            setErrorMessage('Enter both your email address and password.')
            return
        }

        setSubmitting(true)
        try {
            const result = await signInWithPassword(email, password)
            if (result.role !== 'public') {
                handledRedirectRef.current = true
                const fallback = defaultRouteForRole(result.role, result.organizerStatus)
                const destination =
                    result.role === 'organizer' && result.organizerStatus !== 'active'
                        ? '/pending-verification'
                        : resolveDestination(result.role, fallback)
                navigate(destination)
            }
        } catch (err) {
            setErrorMessage(
                err instanceof Error ? err.message : 'Unable to sign in. Please try again.',
            )
        } finally {
            setSubmitting(false)
        }
    }

    async function handleMagicLinkSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        setErrorMessage(null)
        setMagicLinkSentTo(null)

        const trimmed = email.trim()
        if (!trimmed) {
            setErrorMessage('Enter your email address to receive a sign-in link.')
            return
        }

        setSubmitting(true)
        try {
            const saved = peekSavedRedirect()
            await signInWithMagicLink(trimmed, saved ?? '/')
            setMagicLinkSentTo(trimmed)
        } catch (err) {
            setErrorMessage(
                err instanceof Error ? err.message : 'Unable to send magic link.',
            )
        } finally {
            setSubmitting(false)
        }
    }

    async function handleGoogleSignIn() {
        setErrorMessage(null)
        setMagicLinkSentTo(null)
        setGoogleSubmitting(true)
        try {
            const saved = peekSavedRedirect()
            await signInWithGoogle(saved ?? '/')
        } catch (err) {
            setErrorMessage(
                err instanceof Error
                    ? err.message
                    : 'Google sign-in is unavailable on this environment.',
            )
            setGoogleSubmitting(false)
        }
    }

    function handleEnterPortal(targetRole: AuthenticatedRole) {
        switchRole(targetRole)
        navigate(defaultRouteForRole(targetRole, organizerStatus))
    }

    if (isLoading) {
        return (
            <div
                id="sign-in"
                className="scroll-mt-20 rounded-2xl bg-white p-6 shadow-2xl sm:p-7"
            >
                <div className="flex items-center gap-2.5 py-6 text-sm text-slate-600">
                    <Loader2 className="size-4 animate-spin text-teal-600" aria-hidden="true" />
                    <span>Checking your session…</span>
                </div>
            </div>
        )
    }

    if (isAuthenticated && role !== 'public' && profile) {
        return (
            <div
                id="sign-in"
                className="scroll-mt-20 rounded-2xl bg-white p-6 shadow-2xl sm:p-7"
            >
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-teal-700">
                    Signed in
                </p>
                <h2 className="mt-1 font-heading text-lg font-extrabold tracking-tight text-slate-900">
                    {profile.name}
                </h2>
                <p className="text-xs text-slate-500">{profile.email}</p>

                <div className="mt-4 space-y-2">
                    {availableRoles.map((availableRole) => (
                        <button
                            key={availableRole}
                            type="button"
                            onClick={() => handleEnterPortal(availableRole)}
                            className="group flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-left text-sm font-bold text-slate-900 transition-colors hover:border-teal-300 hover:bg-teal-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                        >
                            <span>
                                {availableRole === 'organizer' && organizerStatus !== 'active'
                                    ? 'Organizer Verification Status'
                                    : `Open ${ROLE_LABELS[availableRole]}`}
                            </span>
                            <ArrowRight
                                className="size-4 text-slate-400 transition-transform group-hover:translate-x-0.5"
                                aria-hidden="true"
                            />
                        </button>
                    ))}
                </div>

                <button
                    type="button"
                    onClick={() => void signOut()}
                    className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
                >
                    <LogOut className="size-3.5" aria-hidden="true" />
                    Sign out
                </button>
            </div>
        )
    }

    return (
        <div
            id="sign-in"
            className="scroll-mt-20 rounded-2xl bg-white p-6 shadow-2xl sm:p-7"
        >
            <h2 className="font-heading text-lg font-extrabold tracking-tight text-slate-900">
                Sign in to EIRMIS
            </h2>
            <p className="mt-1 text-xs text-slate-500">
                Organizers &amp; Admins sign in with Google or email; Guests &amp; Staff can use a magic link.
            </p>

            <button
                type="button"
                disabled={googleSubmitting || submitting}
                onClick={() => void handleGoogleSignIn()}
                className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 transition-colors hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
                {googleSubmitting ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                    <span className="font-bold text-teal-700" aria-hidden="true">
                        G
                    </span>
                )}
                <span>Continue with Google</span>
            </button>

            <div className="my-4 flex items-center gap-3">
                <span className="h-px flex-1 bg-slate-200" aria-hidden="true" />
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                    or email
                </span>
                <span className="h-px flex-1 bg-slate-200" aria-hidden="true" />
            </div>

            <div
                role="tablist"
                aria-label="Email sign-in method"
                className="grid grid-cols-2 rounded-lg bg-slate-100 p-1 text-xs font-semibold"
            >
                <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'password'}
                    onClick={() => {
                        setTab('password')
                        setErrorMessage(null)
                        setMagicLinkSentTo(null)
                    }}
                    className={cn(
                        'inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors',
                        tab === 'password'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900',
                    )}
                >
                    <KeyRound className="size-3.5" aria-hidden="true" />
                    Password
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'magic-link'}
                    onClick={() => {
                        setTab('magic-link')
                        setErrorMessage(null)
                        setMagicLinkSentTo(null)
                    }}
                    className={cn(
                        'inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors',
                        tab === 'magic-link'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900',
                    )}
                >
                    <Mail className="size-3.5" aria-hidden="true" />
                    Magic link
                </button>
            </div>

            {visibleError && (
                <div
                    role="alert"
                    className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700"
                >
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>{visibleError}</span>
                </div>
            )}

            {magicLinkSentTo && (
                <div
                    role="status"
                    className="mt-3 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-800"
                >
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                        Sign-in link sent to <strong>{magicLinkSentTo}</strong>. Open your
                        inbox and click the link to continue.
                    </span>
                </div>
            )}

            {tab === 'password' ? (
                <form onSubmit={(e) => void handlePasswordSubmit(e)} className="mt-3 space-y-3">
                    <div>
                        <label
                            htmlFor="signin-email"
                            className="block text-xs font-semibold text-slate-700"
                        >
                            Email
                        </label>
                        <input
                            id="signin-email"
                            type="email"
                            autoComplete="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="you@example.com"
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                        />
                    </div>
                    <div>
                        <label
                            htmlFor="signin-password"
                            className="block text-xs font-semibold text-slate-700"
                        >
                            Password
                        </label>
                        <input
                            id="signin-password"
                            type="password"
                            autoComplete="current-password"
                            required
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Enter your password"
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                        />
                    </div>
                    <button
                        type="submit"
                        disabled={submitting || googleSubmitting}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {submitting && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                        <span>Sign in</span>
                    </button>
                </form>
            ) : (
                <form onSubmit={(e) => void handleMagicLinkSubmit(e)} className="mt-3 space-y-3">
                    <div>
                        <label
                            htmlFor="magic-email"
                            className="block text-xs font-semibold text-slate-700"
                        >
                            Email
                        </label>
                        <input
                            id="magic-email"
                            type="email"
                            autoComplete="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="guest@example.com"
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                        />
                    </div>
                    <button
                        type="submit"
                        disabled={submitting || googleSubmitting}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {submitting && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                        <span>Send magic link</span>
                    </button>
                </form>
            )}
        </div>
    )
}

/**
 * Hero sign-in card: renders the 4 mock simulation buttons when `VITE_USE_MOCK`
 * is active, and real Supabase Auth controls (Google OAuth, Email+Password,
 * Magic Link) when running against live Supabase.
 */
export function HeroSignInCard() {
    const { mode } = useSession()
    return mode === 'mock' ? <MockSignInCard /> : <LiveSignInCard />
}

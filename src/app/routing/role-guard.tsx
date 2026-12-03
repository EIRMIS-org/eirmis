/**
 * src/app/routing/role-guard.tsx
 *
 * Declarative authorization for portal routes. Wrap a portal layout in
 * <RoleGuard allow={['organizer']}> and:
 *   - While live Supabase session hydration is in flight (`isLoading`), a
 *     loading indicator renders instead of prematurely bouncing to `/`.
 *   - Unauthenticated visitors are bounced to `/` with redirect memory.
 *   - Pending organizers (`organizerStatus === 'pending'`) are redirected to
 *     `/pending-verification` instead of entering `/organizer/*`.
 *   - Dual-role users (e.g. Check-in Staff who also have a Guest row)
 *     automatically switch active role when navigating to another portal they
 *     are authorized for.
 *   - Wrong-role users see the shared 403 screen.
 */

import { useEffect, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useSession } from '@/app/providers/use-session'
import type { AuthenticatedRole } from '@/app/providers/session-profiles'
import type { Role } from '@/lib/api'
import { ForbiddenPage } from './forbidden-page'

export const REDIRECT_STORAGE_KEY = 'eirmis.auth.redirect'

export interface RoleGuardProps {
    /** Roles allowed to see the wrapped content. */
    allow: Role[]
    /** Portal layout (or any element) rendered when authorized. */
    children: ReactNode
}

function SessionLoadingState() {
    return (
        <div
            role="status"
            aria-label="Restoring session"
            className="flex min-h-[50vh] flex-1 items-center justify-center p-12 text-sm text-muted-foreground"
        >
            <div className="flex items-center gap-2.5">
                <span
                    aria-hidden="true"
                    className="size-4 animate-spin rounded-full border-2 border-primary border-t-transparent"
                />
                <span>Checking session…</span>
            </div>
        </div>
    )
}

function RedirectToLanding({ target }: { target: string }) {
    const navigate = useNavigate()

    useEffect(() => {
        try {
            if (target.startsWith('/') && !target.startsWith('//') && target !== '/') {
                window.sessionStorage.setItem(REDIRECT_STORAGE_KEY, target)
            }
        } catch {
            // Ignore sessionStorage errors (restricted browsing contexts).
        }
        navigate('/', { replace: true })
    }, [navigate, target])

    return null
}

function RedirectToPendingVerification() {
    const navigate = useNavigate()

    useEffect(() => {
        navigate('/pending-verification', { replace: true })
    }, [navigate])

    return null
}

function SwitchActiveRole({ targetRole }: { targetRole: AuthenticatedRole }) {
    const { switchRole } = useSession()

    useEffect(() => {
        switchRole(targetRole)
    }, [switchRole, targetRole])

    return <SessionLoadingState />
}

export function RoleGuard({ allow, children }: RoleGuardProps) {
    const location = useLocation()
    const {
        role,
        availableRoles,
        organizerStatus,
        isAuthenticated,
        isLoading,
    } = useSession()

    if (isLoading) {
        return <SessionLoadingState />
    }

    if (!isAuthenticated) {
        const target = `${location.pathname}${location.search}${location.hash}`
        return <RedirectToLanding target={target} />
    }

    if (!allow.includes(role)) {
        const matchingRole = allow.find(
            (candidate): candidate is AuthenticatedRole =>
                candidate !== 'public' && availableRoles.includes(candidate),
        )
        if (matchingRole) {
            return <SwitchActiveRole targetRole={matchingRole} />
        }
        return <ForbiddenPage allowedRoles={allow} />
    }

    if (
        role === 'organizer' &&
        allow.includes('organizer') &&
        organizerStatus !== 'active'
    ) {
        return <RedirectToPendingVerification />
    }

    return <>{children}</>
}

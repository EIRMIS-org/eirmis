/**
 * src/app/providers/resolve-live-session.ts
 *
 * Resolves a Supabase Auth user into EIRMIS application roles, profile metadata,
 * and organizer verification status using the contract-defined API operations
 * in `src/lib/api` (never `supabase.from(...)`).
 *
 * Precedence order: admin → organizer → checkin → guest.
 * Dual-role users (e.g., Check-in Staff who also have a `guests` row from
 * `handle_new_user()`) receive all matching roles in `availableRoles` so deep
 * links and role switching work without false 403s.
 *
 * Fails closed: if any identity lookup fails with a network/auth/server error,
 * the error propagates instead of silently downgrading the user to `guest`.
 */

import type { User } from '@supabase/supabase-js'
import {
    eq,
    getAdminProfile,
    getOrganizerProfile,
    listCheckInAssignments,
    listGuests,
    type OrganizerStatus,
} from '@/lib/api'
import type { AuthenticatedRole, SessionProfile } from './session-profiles'

export interface ResolvedLiveSession {
    role: AuthenticatedRole
    availableRoles: AuthenticatedRole[]
    profile: SessionProfile
    organizerStatus: OrganizerStatus | null
    userId: string
}

export interface LiveSessionApi {
    getAdminProfile: typeof getAdminProfile
    getOrganizerProfile: typeof getOrganizerProfile
    listCheckInAssignments: typeof listCheckInAssignments
    listGuests: typeof listGuests
}

const DEFAULT_API: LiveSessionApi = {
    getAdminProfile,
    getOrganizerProfile,
    listCheckInAssignments,
    listGuests,
}

/** Single source of truth for authenticated role ↔ portal root path. */
export const ROLE_PORTAL_ROOTS: Record<AuthenticatedRole, string> = {
    admin: '/admin',
    organizer: '/organizer',
    checkin: '/staff',
    guest: '/guest',
}

const ROLE_PORTAL_ENTRIES = Object.entries(ROLE_PORTAL_ROOTS) as Array<
    [AuthenticatedRole, string]
>

/** Infer which role a saved deep-link path targets, if any. */
export function roleForPortalPath(path: string | null | undefined): AuthenticatedRole | null {
    if (!path || !path.startsWith('/')) return null
    for (const [role, prefix] of ROLE_PORTAL_ENTRIES) {
        if (path === prefix || path.startsWith(`${prefix}/`)) {
            return role
        }
    }
    return null
}

/** Default portal root for each authenticated role. */
export function defaultRouteForRole(
    role: AuthenticatedRole,
    organizerStatus?: OrganizerStatus | null,
): string {
    if (role === 'organizer' && organizerStatus !== 'active') {
        return '/pending-verification'
    }
    return ROLE_PORTAL_ROOTS[role]
}

export function deriveInitials(name: string, email: string): string {
    const cleaned = name.trim()
    if (cleaned) {
        const parts = cleaned.split(/\s+/).filter(Boolean)
        if (parts.length >= 2) {
            return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
        }
        return cleaned.slice(0, 2).toUpperCase()
    }
    const local = email.split('@')[0] ?? 'U'
    return local.slice(0, 2).toUpperCase()
}

export async function resolveLiveSession(
    user: User,
    preferredRole?: AuthenticatedRole | null,
    api: LiveSessionApi = DEFAULT_API,
): Promise<ResolvedLiveSession> {
    const [adminProfiles, organizerProfiles, assignments, guests] = await Promise.all([
        api.getAdminProfile({ id: eq(user.id) }),
        api.getOrganizerProfile({ id: eq(user.id) }),
        api.listCheckInAssignments({ auth_user_id: eq(user.id) }),
        api.listGuests({ auth_user_id: eq(user.id) }),
    ])

    const adminRow = adminProfiles.find((p) => p.id === user.id) ?? null
    const organizerRow = organizerProfiles.find((p) => p.id === user.id) ?? null
    const hasActiveStaff = assignments.some(
        (a) => a.auth_user_id === user.id && a.status === 'active',
    )
    const guestRow = guests.find((g) => g.auth_user_id === user.id) ?? null

    const availableRoles: AuthenticatedRole[] = []
    if (adminRow || user.app_metadata?.role === 'admin') {
        availableRoles.push('admin')
    }
    if (organizerRow) {
        availableRoles.push('organizer')
    }
    if (hasActiveStaff) {
        availableRoles.push('checkin')
    }
    if (guestRow) {
        availableRoles.push('guest')
    }
    if (availableRoles.length === 0) {
        availableRoles.push('guest')
    }

    const role: AuthenticatedRole =
        preferredRole && availableRoles.includes(preferredRole)
            ? preferredRole
            : availableRoles[0]

    const email =
        adminRow?.email ??
        organizerRow?.email ??
        guestRow?.email ??
        user.email ??
        ''

    const rawMetaName =
        typeof user.user_metadata?.full_name === 'string'
            ? user.user_metadata.full_name
            : typeof user.user_metadata?.name === 'string'
                ? user.user_metadata.name
                : undefined
    const metaName = rawMetaName?.trim() || undefined

    const name =
        (role === 'admin' ? adminRow?.full_name?.trim() || undefined : undefined) ??
        (role === 'organizer' ? organizerRow?.full_name?.trim() || undefined : undefined) ??
        (role === 'guest' ? guestRow?.full_name?.trim() || undefined : undefined) ??
        (adminRow?.full_name?.trim() || undefined) ??
        (organizerRow?.full_name?.trim() || undefined) ??
        (guestRow?.full_name?.trim() || undefined) ??
        metaName ??
        (email.split('@')[0]?.trim() || undefined) ??
        'User'

    const organizerStatus: OrganizerStatus | null =
        (organizerRow?.status as OrganizerStatus | undefined) ?? null

    return {
        role,
        availableRoles,
        profile: {
            name,
            email,
            initials: deriveInitials(name, email),
        },
        organizerStatus,
        userId: user.id,
    }
}

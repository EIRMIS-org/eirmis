import { createContext, useContext } from 'react'
import type { OrganizerStatus, Role } from '@/lib/api'
import type { AuthenticatedRole, SessionProfile } from './session-profiles'

export interface SessionRoleResolution {
    role: Role
    organizerStatus: OrganizerStatus | null
}

export interface Session {
    /** Whether the session is backed by mock role switching or live Supabase Auth. */
    mode: 'mock' | 'supabase'
    /** Active application role (`public` when signed out). */
    role: Role
    /** All roles available to the signed-in user in precedence order. */
    availableRoles: AuthenticatedRole[]
    /** Organizer verification status when the user has an organizer profile. */
    organizerStatus: OrganizerStatus | null
    /** Authenticated Supabase user UUID (null when signed out or in mock mode). */
    userId: string | null
    /** Name/email/initials for the session pill; null when signed out. */
    profile: SessionProfile | null
    /** True when the role is anything other than `public`. */
    isAuthenticated: boolean
    /** True while initial live Supabase session hydration is in flight. */
    isLoading: boolean
    /** Error message if live session/role hydration failed closed; null otherwise. */
    sessionError: string | null
    /** Mock-mode sign-in (switches active mock role); in live mode switches among `availableRoles`. */
    signIn: (role: AuthenticatedRole) => void
    /** Switch active portal role among `availableRoles` (live) or mock roles. */
    switchRole: (role: AuthenticatedRole) => void
    /** Live Supabase Auth email + password sign-in. */
    signInWithPassword: (
        email: string,
        password: string,
    ) => Promise<SessionRoleResolution>
    /** Live Supabase Auth passwordless magic-link sign-in (Guest / Staff). */
    signInWithMagicLink: (email: string, redirectPath?: string) => Promise<void>
    /** Live Supabase Auth Google OAuth sign-in (Organizer / Admin). */
    signInWithGoogle: (redirectPath?: string) => Promise<void>
    /** Sign out back to `public`; clears session, profile, and persisted state. */
    signOut: () => Promise<void>
}

export const SessionContext = createContext<Session | null>(null)

export function useSession(): Session {
    const session = useContext(SessionContext)
    if (!session) {
        throw new Error(
            'useSession() must be used within a <SessionProvider>. ' +
            'Wrap your component tree with <AppProviders> (which includes SessionProvider) ' +
            'before calling useSession().',
        )
    }
    return session
}

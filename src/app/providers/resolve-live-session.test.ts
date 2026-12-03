import { describe, expect, it, vi } from 'vitest'
import type { User } from '@supabase/supabase-js'
import type { AdminProfile, Guest, OrganizerProfile } from '@/lib/api'
import {
    defaultRouteForRole,
    deriveInitials,
    resolveLiveSession,
    roleForPortalPath,
    type LiveSessionApi,
} from './resolve-live-session'

interface ApiResponses {
    adminProfiles?: AdminProfile[]
    organizerProfiles?: OrganizerProfile[]
    assignments?: Array<{ auth_user_id: string | null; status: string }>
    guests?: Guest[]
}

function makeMockApi(responses: ApiResponses): LiveSessionApi {
    return {
        getAdminProfile: vi.fn(async () => responses.adminProfiles ?? []),
        getOrganizerProfile: vi.fn(async () => responses.organizerProfiles ?? []),
        listCheckInAssignments: vi.fn(
            async () =>
                (responses.assignments ?? []) as Awaited<
                    ReturnType<LiveSessionApi['listCheckInAssignments']>
                >,
        ),
        listGuests: vi.fn(async () => responses.guests ?? []),
    }
}

function makeUser(overrides: Partial<User> = {}): User {
    return {
        id: '11111111-1111-1111-1111-111111111111',
        email: 'user@example.com',
        app_metadata: { provider: 'email' },
        user_metadata: { full_name: 'Test User' },
        aud: 'authenticated',
        created_at: '2026-01-01T00:00:00Z',
        ...overrides,
    } as User
}

describe('resolveLiveSession', () => {
    it('resolves admin with highest precedence and ignores other users organizer rows', async () => {
        const api = makeMockApi({
            adminProfiles: [
                {
                    id: 'u-1',
                    email: 'admin@example.com',
                    full_name: 'Alex Rivera',
                    created_at: '2026-01-01T00:00:00Z',
                },
            ],
            // Admins can read all organizer_profiles via RLS — another user's row must not grant organizer role.
            organizerProfiles: [
                {
                    id: 'other-org-id',
                    email: 'someone@example.com',
                    full_name: 'Other Org',
                    status: 'active',
                    created_at: '2026-01-01T00:00:00Z',
                    updated_at: '2026-01-01T00:00:00Z',
                },
            ],
            guests: [
                {
                    id: 'g-1',
                    auth_user_id: 'u-1',
                    email: 'admin@example.com',
                    full_name: 'Alex Rivera',
                    created_at: '2026-01-01T00:00:00Z',
                    updated_at: '2026-01-01T00:00:00Z',
                },
            ],
        })

        const resolved = await resolveLiveSession(makeUser({ id: 'u-1' }), null, api)
        expect(api.getAdminProfile).toHaveBeenCalledWith({ id: 'eq.u-1' })
        expect(api.getOrganizerProfile).toHaveBeenCalledWith({ id: 'eq.u-1' })
        expect(api.listCheckInAssignments).toHaveBeenCalledWith({ auth_user_id: 'eq.u-1' })
        expect(api.listGuests).toHaveBeenCalledWith({ auth_user_id: 'eq.u-1' })
        expect(resolved.role).toBe('admin')
        expect(resolved.availableRoles).toEqual(['admin', 'guest'])
        expect(resolved.profile).toEqual({
            name: 'Alex Rivera',
            email: 'admin@example.com',
            initials: 'AR',
        })
        expect(resolved.organizerStatus).toBeNull()
    })

    it('resolves pending organizer and routes to /pending-verification', async () => {
        const api = makeMockApi({
            organizerProfiles: [
                {
                    id: 'u-2',
                    email: 'organizer2@example.com',
                    full_name: 'Maria Santos',
                    status: 'pending',
                    created_at: '2026-01-01T00:00:00Z',
                    updated_at: '2026-01-01T00:00:00Z',
                },
            ],
        })

        const resolved = await resolveLiveSession(makeUser({ id: 'u-2' }), null, api)
        expect(resolved.role).toBe('organizer')
        expect(resolved.organizerStatus).toBe('pending')
        expect(defaultRouteForRole(resolved.role, resolved.organizerStatus)).toBe(
            '/pending-verification',
        )
    })

    it('gives Check-in Staff precedence over Guest but honors preferredRole="guest"', async () => {
        const api = makeMockApi({
            assignments: [{ auth_user_id: 'u-4', status: 'active' }],
            guests: [
                {
                    id: 'g-4',
                    auth_user_id: 'u-4',
                    email: 'staff@example.com',
                    full_name: 'Sam Reyes',
                    created_at: '2026-01-01T00:00:00Z',
                    updated_at: '2026-01-01T00:00:00Z',
                },
            ],
        })

        const defaultResolved = await resolveLiveSession(
            makeUser({ id: 'u-4' }),
            null,
            api,
        )
        expect(defaultResolved.role).toBe('checkin')
        expect(defaultResolved.availableRoles).toEqual(['checkin', 'guest'])

        const deepLinkResolved = await resolveLiveSession(
            makeUser({ id: 'u-4' }),
            'guest',
            api,
        )
        expect(deepLinkResolved.role).toBe('guest')
        expect(deepLinkResolved.availableRoles).toEqual(['checkin', 'guest'])
    })

    it('ignores preferredRole when user does not hold that role', async () => {
        const api = makeMockApi({
            guests: [
                {
                    id: 'g-3',
                    auth_user_id: 'u-3',
                    email: 'guest@example.com',
                    full_name: 'Jordan Cruz',
                    created_at: '2026-01-01T00:00:00Z',
                    updated_at: '2026-01-01T00:00:00Z',
                },
            ],
        })

        const resolved = await resolveLiveSession(
            makeUser({ id: 'u-3' }),
            'admin',
            api,
        )
        expect(resolved.role).toBe('guest')
        expect(resolved.availableRoles).toEqual(['guest'])
    })

    it('falls back to email local part when profile and metadata names are missing or blank', async () => {
        const api = makeMockApi({})
        const resolved = await resolveLiveSession(
            makeUser({
                id: 'u-5',
                email: 'fallback.guest@example.com',
                user_metadata: {},
            }),
            null,
            api,
        )
        expect(resolved.profile.name).toBe('fallback.guest')
        expect(resolved.profile.initials).toBe('FA')
    })

    it('fails closed (throws) when any identity lookup fails instead of downgrading to guest', async () => {
        const api = makeMockApi({})
        api.getAdminProfile = vi.fn(async () => {
            throw new Error('503 Service Unavailable')
        })

        await expect(
            resolveLiveSession(makeUser({ id: 'u-1' }), null, api),
        ).rejects.toThrow('503 Service Unavailable')
    })
})

describe('portal path & initials helpers', () => {
    it('maps portal paths to roles', () => {
        expect(roleForPortalPath('/organizer/events/123')).toBe('organizer')
        expect(roleForPortalPath('/admin/settings')).toBe('admin')
        expect(roleForPortalPath('/staff/search')).toBe('checkin')
        expect(roleForPortalPath('/guest/invitations/abc')).toBe('guest')
        expect(roleForPortalPath('/')).toBeNull()
        expect(roleForPortalPath(null)).toBeNull()
    })

    it('derives initials from full name or email', () => {
        expect(deriveInitials('Maria Santos', 'm@example.com')).toBe('MS')
        expect(deriveInitials('Madonna', 'm@example.com')).toBe('MA')
        expect(deriveInitials('', 'guest@example.com')).toBe('GU')
    })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { SessionContext, type Session } from '@/app/providers/use-session'
import { ApiError } from './index'
import { useApiMutation } from './use-api-mutation'

vi.mock('sonner', () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}))

function createMockSession(signOut = vi.fn().mockResolvedValue(undefined)): Session {
    return {
        mode: 'supabase',
        role: 'organizer',
        availableRoles: ['organizer'],
        organizerStatus: 'active',
        userId: '11111111-1111-1111-1111-111111111111',
        isAuthenticated: true,
        isLoading: false,
        sessionError: null,
        profile: {
            name: 'Organizer A',
            email: 'organizer@example.com',
            initials: 'OA',
        },
        signIn: vi.fn(),
        switchRole: vi.fn(),
        signInWithPassword: vi.fn(),
        signInWithMagicLink: vi.fn(),
        signInWithGoogle: vi.fn(),
        signOut,
    }
}

describe('useApiMutation', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('signs out and shows a session-expired toast on 401 ApiError', async () => {
        const signOut = vi.fn().mockResolvedValue(undefined)
        const queryClient = new QueryClient({
            defaultOptions: { mutations: { retry: false } },
        })
        const wrapper = ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
                <SessionContext.Provider value={createMockSession(signOut)}>
                    {children}
                </SessionContext.Provider>
            </QueryClientProvider>
        )

        const { result } = renderHook(
            () =>
                useApiMutation(
                    async () => {
                        throw new ApiError(
                            {
                                code: 'UNAUTHORIZED',
                                message: 'JWT expired',
                                details: null,
                                hint: null,
                            },
                            401,
                        )
                    },
                    [],
                ),
            { wrapper },
        )

        await act(async () => {
            await expect(result.current.mutateAsync(undefined)).rejects.toThrow(
                'JWT expired',
            )
        })

        await waitFor(() => {
            expect(signOut).toHaveBeenCalledTimes(1)
        })
        expect(toast.error).toHaveBeenCalledWith(
            'Your session has expired. Please sign in again.',
        )
    })

    it('does not sign out on non-401 ApiError', async () => {
        const signOut = vi.fn().mockResolvedValue(undefined)
        const queryClient = new QueryClient({
            defaultOptions: { mutations: { retry: false } },
        })
        const wrapper = ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
                <SessionContext.Provider value={createMockSession(signOut)}>
                    {children}
                </SessionContext.Provider>
            </QueryClientProvider>
        )

        const { result } = renderHook(
            () =>
                useApiMutation(
                    async () => {
                        throw new ApiError(
                            {
                                code: 'INTERNAL_ERROR',
                                message: 'Dispatch failed',
                                details: null,
                                hint: null,
                            },
                            500,
                        )
                    },
                    [],
                ),
            { wrapper },
        )

        await act(async () => {
            await expect(result.current.mutateAsync(undefined)).rejects.toThrow(
                'Dispatch failed',
            )
        })

        expect(signOut).not.toHaveBeenCalled()
        expect(toast.error).toHaveBeenCalledWith('Dispatch failed', {
            description: undefined,
        })
    })
})

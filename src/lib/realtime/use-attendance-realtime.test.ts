import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from '@/lib/api'
import { qk } from '@/lib/api/query-keys'
import {
    ATTENDANCE_BROADCAST_EVENT,
    attendanceChannelTopic,
    useAttendanceRealtime,
} from './use-attendance-realtime'

const mockSetAuth = vi.fn()
const mockRemoveChannel = vi.fn()
const mockSubscribe = vi.fn()
const mockOn = vi.fn()
const mockChannel = vi.fn()
const mockIsMockMode = vi.fn()
const mockHasSupabaseConfig = vi.fn()

vi.mock('@/lib/supabase', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/supabase')>()
    return {
        ...actual,
        isMockMode: () => mockIsMockMode(),
        hasSupabaseConfig: () => mockHasSupabaseConfig(),
        getSupabaseClient: () => ({
            realtime: { setAuth: mockSetAuth },
            channel: mockChannel,
            removeChannel: mockRemoveChannel,
        }),
    }
})

function createWrapper(queryClient: QueryClient) {
    return function Wrapper({ children }: { children: ReactNode }) {
        return createElement(QueryClientProvider, { client: queryClient }, children)
    }
}

describe('useAttendanceRealtime', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mockSetAuth.mockResolvedValue(undefined)
        mockRemoveChannel.mockResolvedValue('ok')
    })

    afterEach(() => {
        vi.clearAllMocks()
    })

    it('no-ops in mock mode without touching Supabase client', () => {
        mockIsMockMode.mockReturnValue(true)
        mockHasSupabaseConfig.mockReturnValue(true)
        const queryClient = new QueryClient()

        renderHook(() => useAttendanceRealtime('event-1'), {
            wrapper: createWrapper(queryClient),
        })

        expect(mockSetAuth).not.toHaveBeenCalled()
        expect(mockChannel).not.toHaveBeenCalled()
    })

    it('subscribes to private attendance channel and invalidates attendance queries on check-in broadcast', async () => {
        mockIsMockMode.mockReturnValue(false)
        mockHasSupabaseConfig.mockReturnValue(true)

        let broadcastHandler: (() => void) | undefined
        const fakeChannel = {
            on: mockOn,
            subscribe: mockSubscribe,
        }
        mockOn.mockImplementation(
            (_type: string, _filter: { event: string }, cb: () => void) => {
                broadcastHandler = cb
                return fakeChannel
            },
        )
        mockSubscribe.mockReturnValue(fakeChannel)
        mockChannel.mockReturnValue(fakeChannel)

        const queryClient = new QueryClient()
        const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

        const { unmount } = renderHook(() => useAttendanceRealtime('event-42'), {
            wrapper: createWrapper(queryClient),
        })

        await waitFor(() => {
            expect(mockSetAuth).toHaveBeenCalledTimes(1)
            expect(mockChannel).toHaveBeenCalledWith(
                attendanceChannelTopic('event-42'),
                { config: { private: true } },
            )
        })

        expect(mockOn).toHaveBeenCalledWith(
            'broadcast',
            { event: ATTENDANCE_BROADCAST_EVENT },
            expect.any(Function),
        )
        expect(mockSubscribe).toHaveBeenCalledTimes(1)

        broadcastHandler?.()

        expect(invalidateSpy).toHaveBeenCalledWith({
            queryKey: qk.listInvitations({ event_id: eq('event-42') }),
        })
        expect(invalidateSpy).toHaveBeenCalledWith({
            queryKey: qk.listAttendeesPrefix(),
        })

        unmount()
        expect(mockRemoveChannel).toHaveBeenCalledWith(fakeChannel)
    })
})

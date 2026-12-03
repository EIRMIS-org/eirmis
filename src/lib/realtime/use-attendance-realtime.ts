/**
 * src/lib/realtime/use-attendance-realtime.ts
 *
 * Subscribes to the private Supabase Realtime broadcast channel emitted by
 * `public.record_attendee_check_in` (`broadcast:attendance:<event_id>`,
 * event `check-in`) and invalidates TanStack Query attendance caches so
 * Organizer and Check-in Staff dashboards update immediately without reload.
 */

import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { REALTIME_SUBSCRIBE_STATES, RealtimeChannel } from '@supabase/supabase-js'
import { eq } from '@/lib/api'
import { qk } from '@/lib/api/query-keys'
import { getSupabaseClient, hasSupabaseConfig, isMockMode } from '@/lib/supabase'

export const ATTENDANCE_BROADCAST_EVENT = 'check-in'

export function attendanceChannelTopic(eventId: string): string {
    return `broadcast:attendance:${eventId}`
}

export interface AttendanceCheckInBroadcastPayload {
    attendee_id: string
    attendee_name: string
    scanned_at: string
    scanned_by: string
    total_checked_in: number
}

export type AttendanceRealtimeStatus =
    | 'IDLE'
    | `${REALTIME_SUBSCRIBE_STATES}`

/**
 * Keeps attendance queries fresh via Supabase Realtime private broadcasts.
 * Safely no-ops when `eventId` is absent, in MSW mock mode, or when Supabase
 * env vars are unconfigured. Existing 30s polling remains as a fallback.
 * Returns the latest channel subscription status (`IDLE`, `SUBSCRIBED`, etc.).
 */
export function useAttendanceRealtime(eventId?: string): AttendanceRealtimeStatus {
    const queryClient = useQueryClient()
    const [subscriptionState, setSubscriptionState] = useState<{
        eventId: string | null
        status: AttendanceRealtimeStatus
    }>({ eventId: null, status: 'IDLE' })

    const enabled = Boolean(eventId && !isMockMode() && hasSupabaseConfig())

    useEffect(() => {
        if (!enabled || !eventId) {
            return
        }

        let cancelled = false
        let channel: RealtimeChannel | null = null
        const supabase = getSupabaseClient()

        const subscribe = async () => {
            try {
                await supabase.realtime.setAuth()
            } catch {
                // If session retrieval fails, let subscribe attempt with current auth state
                // and rely on polling fallback.
            }

            if (cancelled) return

            channel = supabase
                .channel(attendanceChannelTopic(eventId), {
                    config: { private: true },
                })
                .on('broadcast', { event: ATTENDANCE_BROADCAST_EVENT }, () => {
                    void queryClient.invalidateQueries({
                        queryKey: qk.listInvitations({ event_id: eq(eventId) }),
                    })
                    void queryClient.invalidateQueries({
                        queryKey: qk.listAttendeesPrefix(),
                    })
                })
                .subscribe((nextStatus) => {
                    if (!cancelled) {
                        setSubscriptionState({ eventId, status: nextStatus })
                    }
                })
        }

        void subscribe()

        return () => {
            cancelled = true
            if (channel) {
                void supabase.removeChannel(channel)
            }
        }
    }, [enabled, eventId, queryClient])

    return enabled && subscriptionState.eventId === eventId
        ? subscriptionState.status
        : 'IDLE'
}

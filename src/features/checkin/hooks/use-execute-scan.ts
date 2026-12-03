import { useCallback, useContext } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { SessionContext } from '@/app/providers/use-session'
import { ApiError } from '@/lib/api'
import { useScanCheckIn } from '@/features/checkin/hooks/use-scan-check-in'
import type { ScanMachineAction } from '../lib/scan-result-machine'

export interface UseExecuteScanOptions {
    dispatch: (action: ScanMachineAction) => void
    assignedEventId?: string
    onScanSuccess?: () => void
}

/**
 * Shared scan execution hook used by both camera QR scanning and manual token entry.
 * Submits a QR token to `POST /functions/v1/checkin/scan` and dispatches the
 * resulting state machine transition.
 */
export function useExecuteScan({
    dispatch,
    assignedEventId,
    onScanSuccess,
}: UseExecuteScanOptions) {
    const scanMutation = useScanCheckIn()
    const session = useContext(SessionContext)
    const navigate = useNavigate()

    const executeScan = useCallback(
        async (tokenToScan: string) => {
            const trimmed = tokenToScan.trim()
            if (!trimmed) return

            dispatch({ type: 'SCAN_START', token: trimmed })

            try {
                const response = await scanMutation.mutateAsync({
                    qrToken: trimmed,
                    eventId: assignedEventId,
                })

                if (response.result === 'accepted') {
                    toast.success('Check-in recorded')
                    dispatch({ type: 'SCAN_RESOLVED_SUCCESS', payload: response })
                    onScanSuccess?.()
                } else if (response.result === 'already_checked_in') {
                    dispatch({
                        type: 'SCAN_RESOLVED_ALREADY_CHECKED_IN',
                        payload: response,
                    })
                } else {
                    dispatch({
                        type: 'SCAN_FAILED_INVALID_TOKEN',
                        message: response.message || 'Invalid token response',
                    })
                }
            } catch (error) {
                if (error instanceof ApiError) {
                    if (error.status === 401) {
                        dispatch({ type: 'SCAN_RESET' })
                        toast.error('Your session has expired. Please sign in again.')
                        try {
                            await session?.signOut()
                        } catch {
                            // Ignore sign-out errors when session is already expired.
                        }
                        navigate('/', { replace: true })
                        return
                    } else if (error.status === 422) {
                        if (error.code === 'EVENT_MISMATCH') {
                            dispatch({
                                type: 'SCAN_FAILED_WRONG_EVENT',
                                message: error.message,
                            })
                        } else {
                            dispatch({
                                type: 'SCAN_FAILED_INVALID_TOKEN',
                                message: error.message,
                            })
                        }
                    } else if (error.status === 403) {
                        dispatch({
                            type: 'SCAN_FAILED_UNAUTHORIZED',
                            message: error.message || "You're not assigned to this event.",
                        })
                    } else {
                        dispatch({
                            type: 'SCAN_FAILED_INVALID_TOKEN',
                            message: error.message,
                        })
                    }
                } else {
                    dispatch({
                        type: 'SCAN_FAILED_NETWORK',
                        message:
                            (error as Error).message ||
                            'Network error scanning QR token. Check your connection and try again.',
                    })
                }
            }
        },
        [assignedEventId, dispatch, navigate, onScanSuccess, scanMutation, session],
    )

    return {
        executeScan,
        isPending: scanMutation.isPending,
    }
}

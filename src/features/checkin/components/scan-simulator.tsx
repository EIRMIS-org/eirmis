/**
 * Check-in staff scanner with manual token entry and development-only scan presets.
 *
 * Scans are submitted through `useScanCheckIn` to
 * `POST /functions/v1/checkin/scan`.
 */

import { useContext, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { QrCodeIcon, SendIcon } from 'lucide-react'
import { toast } from 'sonner'
import { SessionContext } from '@/app/providers/use-session'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { ApiError } from '@/lib/api'
import { useScanCheckIn } from '@/features/checkin/hooks/use-scan-check-in'
import type { ScanMachineAction } from '../lib/scan-result-machine'

interface ScanSimulatorProps {
    dispatch: (action: ScanMachineAction) => void
    isResolving: boolean
    assignedEventId?: string
    onScanSuccess?: () => void
}

export function ScanSimulator({
    dispatch,
    isResolving,
    assignedEventId,
    onScanSuccess,
}: ScanSimulatorProps) {
    const [tokenInput, setTokenInput] = useState('')
    const scanMutation = useScanCheckIn()
    const session = useContext(SessionContext)
    const navigate = useNavigate()

    /**
     * Submits a QR token and dispatches the resulting scan state.
     *
     * @param tokenToScan Signed QR token to scan.
     * @returns Resolves after the result is dispatched, including handled failures.
     */
    async function executeScan(tokenToScan: string) {
        if (!tokenToScan.trim()) return

        dispatch({ type: 'SCAN_START', token: tokenToScan })

        try {
            const response = await scanMutation.mutateAsync({
                qrToken: tokenToScan,
                eventId: assignedEventId,
            })

            if (response.result === 'accepted') {
                toast.success('Check-in recorded')
                dispatch({ type: 'SCAN_RESOLVED_SUCCESS', payload: response })
                onScanSuccess?.()
            } else if (response.result === 'already_checked_in') {
                dispatch({ type: 'SCAN_RESOLVED_ALREADY_CHECKED_IN', payload: response })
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
    }

    function handleSubmit(e: React.FormEvent) {
        e.preventDefault()
        executeScan(tokenInput)
    }

    return (
        <Card className="mb-4 border border-border/80 p-4 shadow-xs">
            {/* Direct input for pasted QR code token */}
            <form onSubmit={handleSubmit} className="flex gap-2">
                <div className="relative flex-1">
                    <QrCodeIcon className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        type="text"
                        placeholder="Paste or enter signed QR token (e.g. eyJhbGci...)"
                        value={tokenInput}
                        onChange={(e) => setTokenInput(e.target.value)}
                        className="pl-9 font-mono text-xs"
                        disabled={isResolving}
                    />
                </div>
                <Button type="submit" size="sm" disabled={isResolving || !tokenInput.trim()}>
                    <SendIcon className="mr-1.5 size-3.5" />
                    Scan
                </Button>
            </form>

            {/* Dev-only scan seeds: tree-shaken out of production builds (A-17). */}
            {import.meta.env.DEV && (
                <div className="mt-4 border-t border-dashed border-border pt-3">
                    <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
                        <span className="font-semibold text-foreground">Dev Scan Presets</span>
                        <span className="text-[11px]">Dev-only scan seeds</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isResolving}
                            onClick={() => executeScan('signed-qr-token-sample')}
                            className="text-xs text-success border-success-border hover:bg-success-bg/30"
                        >
                            1. Valid QR
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isResolving}
                            onClick={() => executeScan('simulate-duplicate')}
                            className="text-xs text-warning border-warning-border hover:bg-warning-bg/30"
                        >
                            2. Duplicate
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isResolving}
                            onClick={() => executeScan('invalid.token')}
                            className="text-xs text-error border-error-border hover:bg-error-bg/30"
                        >
                            3. Bad Token
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isResolving}
                            onClick={() => executeScan('simulate-wrong-event')}
                            className="text-xs text-warning border-warning-border hover:bg-warning-bg/30"
                        >
                            4. Wrong Event
                        </Button>
                    </div>
                </div>
            )}
        </Card>
    )
}

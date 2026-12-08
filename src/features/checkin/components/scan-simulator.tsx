/**
 * Check-in staff scanner with manual token entry and development-only scan presets.
 *
 * Scans are submitted through `useScanCheckIn` to
 * `POST /functions/v1/checkin/scan`.
 */

import { useState } from 'react'
import { QrCodeIcon, SendIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { useExecuteScan } from '@/features/checkin/hooks/use-execute-scan'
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
    const { executeScan } = useExecuteScan({
        dispatch,
        assignedEventId,
        onScanSuccess,
    })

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

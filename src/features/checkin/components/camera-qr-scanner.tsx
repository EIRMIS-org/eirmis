/**
 * Live camera QR code scanner for the Check-in Staff Portal.
 *
 * Uses `navigator.mediaDevices.getUserMedia` with a rear-camera preference
 * (`facingMode: 'environment'`), decodes QR frames via `BarcodeDetector`
 * (falling back to `jsQR`), and emits detected tokens through `onTokenDetected`.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
    AlertCircleIcon,
    CameraIcon,
    CameraOffIcon,
    RefreshCwIcon,
    SwitchCameraIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
    createQrFrameDecoder,
    DEFAULT_SAME_TOKEN_COOLDOWN_MS,
    shouldAcceptDetectedToken,
    type QrFrameDecoder,
} from '../lib/qr-frame-decoder'

type CameraState = 'idle' | 'starting' | 'active' | 'error'
type FacingMode = 'environment' | 'user'

/** Throttle frame decoding to ~10 fps to preserve mobile battery. */
const SCAN_FRAME_INTERVAL_MS = 100

export interface CameraQrScannerProps {
    isResolving: boolean
    onTokenDetected: (token: string) => void | Promise<void>
    cooldownMs?: number
    /** Injectable decoder factory for deterministic unit tests. */
    decoderFactory?: () => Promise<QrFrameDecoder>
}

function formatCameraError(error: unknown): string {
    if (error instanceof DOMException || (error instanceof Error && 'name' in error)) {
        switch (error.name) {
            case 'NotAllowedError':
            case 'PermissionDeniedError':
                return 'Camera permission was denied. Allow camera access in your browser settings and try again.'
            case 'NotFoundError':
            case 'DevicesNotFoundError':
                return 'No camera was found on this device. You can paste a QR token below.'
            case 'NotReadableError':
            case 'TrackStartError':
                return 'Camera is already in use by another app or browser tab.'
            case 'SecurityError':
                return 'Camera access requires a secure (HTTPS) connection.'
        }
    }

    if (error instanceof Error && error.message) {
        return error.message
    }

    return 'Could not start the camera. You can still paste a QR token below.'
}

function stopMediaStream(stream: MediaStream | null): void {
    if (!stream) return
    for (const track of stream.getTracks()) {
        track.stop()
    }
}

export function CameraQrScanner({
    isResolving,
    onTokenDetected,
    cooldownMs = DEFAULT_SAME_TOKEN_COOLDOWN_MS,
    decoderFactory = createQrFrameDecoder,
}: CameraQrScannerProps) {
    const [cameraState, setCameraState] = useState<CameraState>('idle')
    const [facingMode, setFacingMode] = useState<FacingMode>('environment')
    const [errorMessage, setErrorMessage] = useState<string | null>(null)

    const videoRef = useRef<HTMLVideoElement | null>(null)
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const streamRef = useRef<MediaStream | null>(null)
    const rafIdRef = useRef<number | null>(null)
    const startRequestIdRef = useRef(0)
    const isResolvingRef = useRef(isResolving)
    const onTokenDetectedRef = useRef(onTokenDetected)
    const lastDetectedRef = useRef<{ token: string | null; at: number }>({
        token: null,
        at: 0,
    })

    useEffect(() => {
        isResolvingRef.current = isResolving
    }, [isResolving])

    useEffect(() => {
        onTokenDetectedRef.current = onTokenDetected
    }, [onTokenDetected])

    const stopScanLoop = useCallback(() => {
        if (rafIdRef.current !== null) {
            cancelAnimationFrame(rafIdRef.current)
            rafIdRef.current = null
        }
    }, [])

    const stopCamera = useCallback(() => {
        startRequestIdRef.current += 1
        stopScanLoop()
        stopMediaStream(streamRef.current)
        streamRef.current = null

        const video = videoRef.current
        if (video) {
            video.srcObject = null
        }

        setCameraState('idle')
        setErrorMessage(null)
    }, [stopScanLoop])

    const startCamera = useCallback(
        async (requestedFacingMode: FacingMode) => {
            const requestId = ++startRequestIdRef.current
            stopScanLoop()
            stopMediaStream(streamRef.current)
            streamRef.current = null

            if (
                typeof navigator === 'undefined' ||
                !navigator.mediaDevices ||
                typeof navigator.mediaDevices.getUserMedia !== 'function'
            ) {
                setErrorMessage(
                    'Camera access is not supported in this browser or requires HTTPS. You can still paste a QR token below.',
                )
                setCameraState('error')
                return
            }

            setCameraState('starting')
            setErrorMessage(null)

            try {
                let stream: MediaStream
                try {
                    stream = await navigator.mediaDevices.getUserMedia({
                        video: { facingMode: { ideal: requestedFacingMode } },
                        audio: false,
                    })
                } catch (constraintError) {
                    if (
                        constraintError instanceof Error &&
                        constraintError.name === 'OverconstrainedError'
                    ) {
                        stream = await navigator.mediaDevices.getUserMedia({
                            video: true,
                            audio: false,
                        })
                    } else {
                        throw constraintError
                    }
                }

                // If the user stopped the camera or unmounted while getUserMedia was pending.
                if (requestId !== startRequestIdRef.current) {
                    stopMediaStream(stream)
                    return
                }

                streamRef.current = stream
                const video = videoRef.current
                if (video) {
                    video.srcObject = stream
                    try {
                        await video.play()
                    } catch {
                        // Some browsers resolve autoPlay without explicit play().
                    }
                }

                const decoder = await decoderFactory()
                if (requestId !== startRequestIdRef.current) {
                    stopMediaStream(stream)
                    streamRef.current = null
                    return
                }

                setCameraState('active')

                let lastFrameAt = 0
                let decoding = false

                const tick = (timestamp: number) => {
                    if (requestId !== startRequestIdRef.current) return

                    if (
                        !decoding &&
                        !isResolvingRef.current &&
                        timestamp - lastFrameAt >= SCAN_FRAME_INTERVAL_MS
                    ) {
                        const currentVideo = videoRef.current
                        const currentCanvas = canvasRef.current
                        if (
                            currentVideo &&
                            currentCanvas &&
                            currentVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
                        ) {
                            lastFrameAt = timestamp
                            decoding = true
                            void decoder
                                .decode(currentVideo, currentCanvas)
                                .then((detectedToken) => {
                                    if (
                                        requestId !== startRequestIdRef.current ||
                                        !detectedToken ||
                                        isResolvingRef.current
                                    ) {
                                        return
                                    }

                                    const now = Date.now()
                                    const accepted = shouldAcceptDetectedToken({
                                        token: detectedToken,
                                        now,
                                        lastToken: lastDetectedRef.current.token,
                                        lastScannedAt: lastDetectedRef.current.at,
                                        cooldownMs,
                                    })

                                    if (accepted) {
                                        lastDetectedRef.current = {
                                            token: detectedToken.trim(),
                                            at: now,
                                        }
                                        void onTokenDetectedRef.current(detectedToken.trim())
                                    }
                                })
                                .finally(() => {
                                    decoding = false
                                })
                        }
                    }

                    rafIdRef.current = requestAnimationFrame(tick)
                }

                rafIdRef.current = requestAnimationFrame(tick)
            } catch (error) {
                if (requestId !== startRequestIdRef.current) return
                setErrorMessage(formatCameraError(error))
                setCameraState('error')
            }
        },
        [cooldownMs, decoderFactory, stopScanLoop],
    )

    // Clean up media tracks and animation frames on unmount.
    useEffect(() => {
        return () => {
            startRequestIdRef.current += 1
            if (rafIdRef.current !== null) {
                cancelAnimationFrame(rafIdRef.current)
                rafIdRef.current = null
            }
            stopMediaStream(streamRef.current)
            streamRef.current = null
        }
    }, [])

    function handleSwitchCamera() {
        const nextFacingMode: FacingMode =
            facingMode === 'environment' ? 'user' : 'environment'
        setFacingMode(nextFacingMode)
        if (cameraState === 'active') {
            void startCamera(nextFacingMode)
        }
    }

    const isActive = cameraState === 'active'

    return (
        <Card className="mb-4 overflow-hidden border-border bg-slate-950 text-white shadow-card">
            <CardContent className="relative p-0">
                {/* Hidden canvas used for jsQR frame extraction */}
                <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

                {/* Video feed — kept mounted so srcObject can be bound reliably */}
                <div
                    className={
                        isActive
                            ? 'relative aspect-[4/3] w-full overflow-hidden bg-slate-950 sm:aspect-[16/10]'
                            : 'hidden'
                    }
                >
                    <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        aria-label="Live QR scanner camera feed"
                        className="size-full object-cover"
                    />

                    {/* Viewfinder reticle overlay */}
                    <div
                        className="pointer-events-none absolute inset-0 flex items-center justify-center"
                        aria-hidden="true"
                    >
                        <div className="size-48 rounded-2xl border-2 border-dashed border-sky-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] sm:size-56" />
                    </div>

                    {/* Top status pill */}
                    <div className="absolute inset-x-0 top-3 flex justify-center px-3">
                        <span
                            aria-live="polite"
                            className="rounded-full bg-slate-950/80 px-3 py-1 font-mono text-[11px] text-slate-200 backdrop-blur-xs"
                        >
                            {isResolving
                                ? 'Verifying ticket…'
                                : 'Point camera at attendee QR code'}
                        </span>
                    </div>

                    {/* Bottom camera controls */}
                    <div className="absolute inset-x-0 bottom-3 flex items-center justify-center gap-2 px-3">
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={handleSwitchCamera}
                            className="bg-slate-900/85 text-white hover:bg-slate-800"
                        >
                            <SwitchCameraIcon className="mr-1.5 size-3.5" aria-hidden="true" />
                            Switch Camera
                        </Button>
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={stopCamera}
                            className="bg-slate-900/85 text-white hover:bg-slate-800"
                        >
                            <CameraOffIcon className="mr-1.5 size-3.5" aria-hidden="true" />
                            Stop Camera
                        </Button>
                    </div>
                </div>

                {/* Idle / Starting / Error viewfinder state */}
                {!isActive && (
                    <div className="flex flex-col items-center justify-center px-6 py-8">
                        <div className="relative mb-6 flex size-36 items-center justify-center rounded-xl border-2 border-dashed border-sky-400/80 bg-slate-900/60">
                            {cameraState === 'starting' ? (
                                <div className="size-8 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                            ) : cameraState === 'error' ? (
                                <AlertCircleIcon
                                    className="size-10 text-amber-400"
                                    aria-hidden="true"
                                />
                            ) : (
                                <CameraIcon
                                    className="size-10 text-sky-400/80"
                                    aria-hidden="true"
                                />
                            )}
                            <span
                                aria-live="polite"
                                className="absolute -bottom-6 whitespace-nowrap font-mono text-[11px] text-slate-400"
                            >
                                {isResolving
                                    ? 'Verifying ticket…'
                                    : cameraState === 'starting'
                                      ? 'Starting camera…'
                                      : cameraState === 'error'
                                        ? 'Camera unavailable'
                                        : 'Camera ready'}
                            </span>
                        </div>

                        {cameraState === 'error' && errorMessage && (
                            <p
                                role="alert"
                                className="mt-3 max-w-md text-center text-xs text-amber-300"
                            >
                                {errorMessage}
                            </p>
                        )}

                        <div className="mt-4 flex gap-2">
                            {cameraState === 'error' ? (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => void startCamera(facingMode)}
                                >
                                    <RefreshCwIcon
                                        className="mr-1.5 size-3.5"
                                        aria-hidden="true"
                                    />
                                    Try Again
                                </Button>
                            ) : (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    disabled={cameraState === 'starting'}
                                    onClick={() => void startCamera(facingMode)}
                                >
                                    <CameraIcon
                                        className="mr-1.5 size-3.5"
                                        aria-hidden="true"
                                    />
                                    {cameraState === 'starting'
                                        ? 'Starting…'
                                        : 'Start Camera'}
                                </Button>
                            )}
                        </div>
                    </div>
                )}
            </CardContent>
        </Card>
    )
}

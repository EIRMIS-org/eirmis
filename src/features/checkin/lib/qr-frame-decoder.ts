import jsQR from 'jsqr'

interface DetectedBarcode {
    rawValue?: string
}

interface NativeBarcodeDetector {
    detect(source: ImageBitmapSource): Promise<DetectedBarcode[]>
}

interface NativeBarcodeDetectorConstructor {
    new (options?: { formats?: string[] }): NativeBarcodeDetector
    getSupportedFormats?: () => Promise<string[]>
}

export interface QrFrameDecoder {
    decode(video: HTMLVideoElement, canvas: HTMLCanvasElement): Promise<string | null>
}

export interface DuplicateGuardInput {
    token: string
    now: number
    lastToken: string | null
    lastScannedAt: number
    cooldownMs?: number
}

/** Minimum interval before the exact same QR token is re-submitted by the camera. */
export const DEFAULT_SAME_TOKEN_COOLDOWN_MS = 3_000

/**
 * Prevents the camera loop from firing repeated check-in requests while the
 * same QR pass remains held in front of the lens.
 */
export function shouldAcceptDetectedToken({
    token,
    now,
    lastToken,
    lastScannedAt,
    cooldownMs = DEFAULT_SAME_TOKEN_COOLDOWN_MS,
}: DuplicateGuardInput): boolean {
    const trimmed = token.trim()
    if (!trimmed) return false
    if (lastToken === trimmed && now - lastScannedAt < cooldownMs) {
        return false
    }
    return true
}

function decodeWithJsQr(
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
): string | null {
    const width = video.videoWidth
    const height = video.videoHeight
    if (!width || !height) return null

    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height

    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return null

    context.drawImage(video, 0, 0, width, height)
    const imageData = context.getImageData(0, 0, width, height)
    const result = jsQR(imageData.data, width, height, {
        inversionAttempts: 'dontInvert',
    })

    const value = result?.data?.trim()
    return value ? value : null
}

/**
 * Creates a frame decoder that prefers the browser's hardware-accelerated
 * `BarcodeDetector` API when available and falls back to `jsQR`.
 */
export async function createQrFrameDecoder(): Promise<QrFrameDecoder> {
    const detectorCtor = (
        globalThis as typeof globalThis & {
            BarcodeDetector?: NativeBarcodeDetectorConstructor
        }
    ).BarcodeDetector

    if (detectorCtor) {
        try {
            const supported =
                typeof detectorCtor.getSupportedFormats === 'function'
                    ? await detectorCtor.getSupportedFormats()
                    : ['qr_code']

            if (supported.includes('qr_code')) {
                const detector = new detectorCtor({ formats: ['qr_code'] })
                return {
                    async decode(video, canvas) {
                        if (!video.videoWidth || !video.videoHeight) return null
                        try {
                            const barcodes = await detector.detect(video)
                            const value = barcodes[0]?.rawValue?.trim()
                            return value ? value : null
                        } catch {
                            return decodeWithJsQr(video, canvas)
                        }
                    },
                }
            }
        } catch {
            // Fall back to jsQR if BarcodeDetector initialization fails.
        }
    }

    return {
        async decode(video, canvas) {
            return decodeWithJsQr(video, canvas)
        },
    }
}

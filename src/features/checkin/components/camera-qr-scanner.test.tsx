// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    DEFAULT_SAME_TOKEN_COOLDOWN_MS,
    shouldAcceptDetectedToken,
    type QrFrameDecoder,
} from '../lib/qr-frame-decoder'
import { CameraQrScanner } from './camera-qr-scanner'

function createMockMediaStream() {
    const stop = vi.fn()
    const track = { stop } as unknown as MediaStreamTrack
    const stream = {
        getTracks: () => [track],
    } as unknown as MediaStream
    return { stream, stop }
}

describe('shouldAcceptDetectedToken', () => {
    it('rejects blank tokens', () => {
        expect(
            shouldAcceptDetectedToken({
                token: '   ',
                now: 5_000,
                lastToken: null,
                lastScannedAt: 0,
            }),
        ).toBe(false)
    })

    it('suppresses the same token within the cooldown window and allows it afterward', () => {
        expect(
            shouldAcceptDetectedToken({
                token: 'tok-1',
                now: 1_000,
                lastToken: null,
                lastScannedAt: 0,
            }),
        ).toBe(true)

        expect(
            shouldAcceptDetectedToken({
                token: 'tok-1',
                now: 1_000 + DEFAULT_SAME_TOKEN_COOLDOWN_MS - 1,
                lastToken: 'tok-1',
                lastScannedAt: 1_000,
            }),
        ).toBe(false)

        expect(
            shouldAcceptDetectedToken({
                token: 'tok-1',
                now: 1_000 + DEFAULT_SAME_TOKEN_COOLDOWN_MS,
                lastToken: 'tok-1',
                lastScannedAt: 1_000,
            }),
        ).toBe(true)
    })

    it('accepts a different token immediately even inside the cooldown window', () => {
        expect(
            shouldAcceptDetectedToken({
                token: 'tok-2',
                now: 1_200,
                lastToken: 'tok-1',
                lastScannedAt: 1_000,
            }),
        ).toBe(true)
    })
})

describe('CameraQrScanner', () => {
    const originalMediaDevices = navigator.mediaDevices
    const originalPlay = HTMLMediaElement.prototype.play

    beforeEach(() => {
        HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined)
    })

    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
        HTMLMediaElement.prototype.play = originalPlay
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: originalMediaDevices,
        })
    })

    it('starts in idle state and shows an actionable error when mediaDevices is unavailable', async () => {
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: undefined,
        })
        const user = userEvent.setup()

        render(
            <CameraQrScanner
                isResolving={false}
                onTokenDetected={vi.fn()}
            />,
        )

        expect(screen.getByText('Camera ready')).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: /start camera/i }))

        expect(await screen.findByRole('alert')).toHaveTextContent(
            /camera access is not supported/i,
        )
        expect(
            screen.getByRole('button', { name: /try again/i }),
        ).toBeInTheDocument()
    })

    it('shows a clear permission-denied message when getUserMedia rejects with NotAllowedError', async () => {
        const permissionError = new DOMException(
            'Permission denied',
            'NotAllowedError',
        )
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: {
                getUserMedia: vi.fn().mockRejectedValue(permissionError),
            },
        })
        const user = userEvent.setup()

        render(
            <CameraQrScanner
                isResolving={false}
                onTokenDetected={vi.fn()}
            />,
        )

        await user.click(screen.getByRole('button', { name: /start camera/i }))

        expect(await screen.findByRole('alert')).toHaveTextContent(
            /camera permission was denied/i,
        )
    })

    it('starts the camera, emits a detected QR token once per cooldown, switches camera, and stops tracks cleanly', async () => {
        const first = createMockMediaStream()
        const second = createMockMediaStream()
        const getUserMedia = vi
            .fn()
            .mockResolvedValueOnce(first.stream)
            .mockResolvedValueOnce(second.stream)

        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: { getUserMedia },
        })

        // Trigger two animation frames separated by >100ms to verify cooldown deduping.
        let frameCount = 0
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
            frameCount += 1
            if (frameCount <= 2) {
                const ts = frameCount * 200
                queueMicrotask(() => cb(ts))
            }
            return frameCount
        })
        vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

        const decode = vi.fn().mockResolvedValue('signed-qr-token-sample')
        const decoderFactory = vi.fn(async (): Promise<QrFrameDecoder> => ({
            decode,
        }))
        const onTokenDetected = vi.fn()
        const user = userEvent.setup()

        const { container } = render(
            <CameraQrScanner
                isResolving={false}
                onTokenDetected={onTokenDetected}
                decoderFactory={decoderFactory}
            />,
        )

        const video = container.querySelector('video')
        expect(video).not.toBeNull()
        Object.defineProperty(video, 'readyState', {
            configurable: true,
            value: HTMLMediaElement.HAVE_CURRENT_DATA,
        })

        await user.click(screen.getByRole('button', { name: /start camera/i }))

        await waitFor(() => {
            expect(onTokenDetected).toHaveBeenCalledTimes(1)
            expect(onTokenDetected).toHaveBeenCalledWith('signed-qr-token-sample')
        })

        expect(getUserMedia).toHaveBeenCalledWith({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
        })

        // Switch camera toggles to front-facing ('user') and stops the previous stream.
        await user.click(screen.getByRole('button', { name: /switch camera/i }))
        await waitFor(() => {
            expect(first.stop).toHaveBeenCalledTimes(1)
            expect(getUserMedia).toHaveBeenLastCalledWith({
                video: { facingMode: { ideal: 'user' } },
                audio: false,
            })
        })

        // Stop camera releases the active track and returns to idle.
        await user.click(screen.getByRole('button', { name: /stop camera/i }))
        expect(second.stop).toHaveBeenCalledTimes(1)
        expect(
            screen.getByRole('button', { name: /start camera/i }),
        ).toBeInTheDocument()
    })
})

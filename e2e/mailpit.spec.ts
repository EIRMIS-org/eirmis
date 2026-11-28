import { test, expect } from './fixtures.js'
import type { APIRequestContext } from '@playwright/test'
import type { MailpitCheckpoint } from './helpers/mailpit.js'

const RECIPIENT = 'guest@example.com'
const WRONG_RECIPIENT = 'nobody-e2e@example.com'
const MAILPIT_URL = 'http://127.0.0.1:54324'

let firstEmailCheckpoint: MailpitCheckpoint | undefined
let firstMagicLink: string | undefined

function getLocalSupabaseCredentials(): { url: URL; anonKey: string } {
    const url = new URL(
        process.env.SUPABASE_URL ??
            process.env.API_URL ??
            'http://127.0.0.1:54321',
    )
    if (
        url.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    ) {
        throw new Error('E2E Supabase must use a local loopback URL.')
    }

    const anonKey =
        process.env.SUPABASE_ANON_KEY ??
        process.env.ANON_KEY ??
        process.env.PUBLISHABLE_KEY
    if (!anonKey) {
        throw new Error(
            'Local Supabase anon key is unavailable; run `supabase start` first.',
        )
    }
    return { url, anonKey }
}

async function triggerMagicLink(
    request: APIRequestContext,
    recipient: string,
): Promise<void> {
    const { url, anonKey } = getLocalSupabaseCredentials()
    const response = await request.post(
        new URL('/auth/v1/otp', url).toString(),
        {
            headers: { apikey: anonKey },
            data: { email: recipient, create_user: false },
        },
    )
    if (!response.ok()) {
        throw new Error(
            `Local Supabase OTP request failed with HTTP ${response.status()}.`,
        )
    }
}

function assertLocalVerificationLink(link: string): URL {
    const parsed = new URL(link)
    expect(['127.0.0.1', 'localhost'].includes(parsed.hostname)).toBe(true)
    expect(parsed.pathname).toBe('/auth/v1/verify')
    expect(
        parsed.searchParams.has('token') ||
            parsed.searchParams.has('token_hash'),
    ).toBe(true)
    return parsed
}

test.describe('Mailpit magic-link capture', () => {
    test.describe.configure({ mode: 'serial' })

    test('captures a local verification link for the exact recipient', async ({
        request,
        mailpit,
    }) => {
        const checkpoint = await mailpit.checkpoint()
        firstEmailCheckpoint = checkpoint
        await triggerMagicLink(request, RECIPIENT)
        firstMagicLink = await mailpit.waitForMagicLink({
            recipient: RECIPIENT,
            after: checkpoint,
        })

        const parsed = assertLocalVerificationLink(firstMagicLink)
        const token =
            parsed.searchParams.get('token') ??
            parsed.searchParams.get('token_hash')
        expect(Boolean(token)).toBe(true)

        const messagesResponse = await request.get(
            new URL('/api/v1/messages', MAILPIT_URL).toString(),
        )
        if (!messagesResponse.ok()) {
            throw new Error(
                `Mailpit message list failed with HTTP ${messagesResponse.status()}.`,
            )
        }
        const messages = (await messagesResponse.json()) as {
            messages: Array<{
                ID: string
                To?: Array<{ Address?: string } | string>
            }>
        }
        const matchingMessage = messages.messages.find(
            (message) =>
                !firstEmailCheckpoint?.messageIds.has(message.ID) &&
                message.To?.some((to) => {
                    const address = typeof to === 'string' ? to : to.Address
                    return address?.trim().toLowerCase() === RECIPIENT
                }),
        )
        expect(Boolean(matchingMessage)).toBe(true)
        if (!matchingMessage) {
            throw new Error('Mailpit did not retain the expected recipient message.')
        }

        const detailResponse = await request.get(
            new URL(
                `/api/v1/message/${encodeURIComponent(matchingMessage.ID)}`,
                MAILPIT_URL,
            ).toString(),
        )
        if (!detailResponse.ok()) {
            throw new Error(
                `Mailpit message lookup failed with HTTP ${detailResponse.status()}.`,
            )
        }
        const message = (await detailResponse.json()) as {
            Text?: string
            HTML?: string
        }
        const messageBody = `${message.Text ?? ''}\n${message.HTML ?? ''}`
        expect(Boolean(token && messageBody.includes(token))).toBe(true)
    })

    test('does not return another recipient\'s link', async ({ mailpit }) => {
        if (!firstEmailCheckpoint) {
            throw new Error('The preceding Mailpit capture test did not run.')
        }
        await expect(
            mailpit.waitForMagicLink({
                recipient: WRONG_RECIPIENT,
                after: firstEmailCheckpoint,
                timeoutMs: 350,
                pollIntervalMs: 50,
            }),
        ).rejects.toThrow(
            `No new magic-link email for ${WRONG_RECIPIENT} arrived in Mailpit within 350ms.`,
        )
    })

    test('ignores old messages when capturing a second link', async ({
        request,
        mailpit,
    }) => {
        if (!firstMagicLink) {
            throw new Error('The preceding Mailpit capture test did not run.')
        }
        await new Promise((resolve) => setTimeout(resolve, 1_100))
        const afterSecond = await mailpit.checkpoint()
        await triggerMagicLink(request, RECIPIENT)
        const secondMagicLink = await mailpit.waitForMagicLink({
            recipient: RECIPIENT,
            after: afterSecond,
        })

        assertLocalVerificationLink(secondMagicLink)
        expect(secondMagicLink !== firstMagicLink).toBe(true)
    })
})

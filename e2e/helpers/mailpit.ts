import type { APIRequestContext } from '@playwright/test'

const DEFAULT_MAILPIT_URL = 'http://127.0.0.1:54324'

interface MailpitRecipient {
    Address?: string
}

interface MailpitSummary {
    ID: string
    To?: Array<MailpitRecipient | string>
}

interface MailpitMessage extends MailpitSummary {
    Text?: string
    HTML?: string
    Message?: {
        Text?: string
        HTML?: string
    }
}

export interface MailpitCheckpoint {
    messageIds: ReadonlySet<string>
}

export type MagicLinkWaitOptions = {
    recipient: string
    timeoutMs?: number
    pollIntervalMs?: number
} & (
    | { after: MailpitCheckpoint; checkpoint?: never }
    | { checkpoint: MailpitCheckpoint; after?: never }
)

function getLocalMailpitURL(): URL {
    const url = new URL(process.env.E2E_MAILPIT_URL ?? DEFAULT_MAILPIT_URL)
    if (
        url.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    ) {
        throw new Error('E2E_MAILPIT_URL must point to local Mailpit over HTTP.')
    }
    return url
}

async function getJson<T>(request: APIRequestContext, url: URL): Promise<T> {
    const response = await request.get(url.toString())
    if (!response.ok()) {
        throw new Error(`Mailpit request failed with HTTP ${response.status()}.`)
    }
    return (await response.json()) as T
}

function includesRecipient(message: MailpitSummary, recipient: string): boolean {
    const target = recipient.trim().toLowerCase()
    return (message.To ?? []).some((to) => {
        const address = typeof to === 'string' ? to : to.Address
        return address?.trim().toLowerCase() === target
    })
}

function decodeHtml(value: string): string {
    return value
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#x3d;/gi, '=')
}

function extractMagicLink(message: MailpitMessage): string | undefined {
    const body = [
        message.Text,
        message.HTML,
        message.Message?.Text,
        message.Message?.HTML,
    ]
        .filter((part): part is string => Boolean(part))
        .map(decodeHtml)
        .join('\n')
    const candidates = [
        ...Array.from(body.matchAll(/href=["']([^"']+)["']/gi), (match) => match[1]),
        ...Array.from(body.matchAll(/https?:\/\/[^\s"'<>]+/gi), (match) => match[0]),
    ]

    for (const candidate of candidates) {
        try {
            const link = new URL(candidate.replace(/[).,;]+$/, ''))
            if (
                link.protocol === 'http:' &&
                ['127.0.0.1', 'localhost', '[::1]'].includes(link.hostname) &&
                link.pathname.includes('/auth/v1/verify') &&
                (link.searchParams.has('token') || link.searchParams.has('token_hash'))
            ) {
                return link.toString()
            }
        } catch {
            // Ignore non-URL email content and keep looking for the local Auth link.
        }
    }
    return undefined
}

/**
 * Mailpit polling utility for app-triggered guest magic links (#215-#218).
 * Use a unique synthetic recipient per parallel test and keep the returned link
 * in memory; do not log it or save it as an artifact.
 */
export class MailpitHelper {
    private readonly baseURL = getLocalMailpitURL()

    constructor(private readonly request: APIRequestContext) {}

    private async listMessages(): Promise<MailpitSummary[]> {
        const url = new URL('/api/v1/messages', this.baseURL)
        const result = await getJson<{ messages?: MailpitSummary[] }>(
            this.request,
            url,
        )
        return result.messages ?? []
    }

    async checkpoint(): Promise<MailpitCheckpoint> {
        const messages = await this.listMessages()
        return {
            messageIds: new Set(messages.map((message) => message.ID)),
        }
    }

    async waitForMagicLink(options: MagicLinkWaitOptions): Promise<string> {
        const {
            recipient,
            timeoutMs = 30_000,
            pollIntervalMs = 500,
        } = options
        const after = options.after ?? options.checkpoint
        if (!after) {
            throw new Error('Provide a Mailpit checkpoint with the "after" option.')
        }
        if (!recipient.trim()) {
            throw new Error('A synthetic recipient email is required.')
        }
        if (timeoutMs <= 0 || pollIntervalMs <= 0) {
            throw new Error('Mailpit timeout and polling interval must be positive.')
        }

        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
            const messages = await this.listMessages()
            for (const summary of messages) {
                if (
                    after.messageIds.has(summary.ID) ||
                    !includesRecipient(summary, recipient)
                ) {
                    continue
                }

                const detailURL = new URL(
                    `/api/v1/message/${encodeURIComponent(summary.ID)}`,
                    this.baseURL,
                )
                const message = await getJson<MailpitMessage>(
                    this.request,
                    detailURL,
                )
                const link = extractMagicLink(message)
                if (link) return link
            }
            await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
        }
        throw new Error(
            `No new magic-link email for ${recipient} arrived in Mailpit within ${timeoutMs}ms.`,
        )
    }

    /** Deletes Mailpit messages for a synthetic recipient received after a checkpoint. */
    async deleteMessagesAfter(options: {
        recipient: string
        after: MailpitCheckpoint
    }): Promise<void> {
        const messages = await this.listMessages()
        const idsToDelete = messages
            .filter(
                (summary) =>
                    !options.after.messageIds.has(summary.ID) &&
                    includesRecipient(summary, options.recipient),
            )
            .map((summary) => summary.ID)

        if (idsToDelete.length === 0) return

        const url = new URL('/api/v1/messages', this.baseURL)
        const response = await this.request.delete(url.toString(), {
            data: { IDs: idsToDelete },
        })
        if (!response.ok()) {
            throw new Error(
                `Mailpit cleanup failed with HTTP ${response.status()}.`,
            )
        }
    }
}

// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HtmlInvitationViewer } from './html-invitation-viewer'

const mockLoadHtmlDocument = vi.fn()

vi.mock('@/lib/storage', () => ({
    loadInvitationHtmlDocument: (...args: unknown[]) =>
        mockLoadHtmlDocument(...args),
}))

function renderViewer(props?: Partial<Parameters<typeof HtmlInvitationViewer>[0]>) {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
        },
    })

    return render(
        <QueryClientProvider client={queryClient}>
            <HtmlInvitationViewer
                storagePath="event-1/invite.html"
                {...props}
            />
        </QueryClientProvider>,
    )
}

describe('HtmlInvitationViewer', () => {
    afterEach(() => {
        cleanup()
        vi.clearAllMocks()
    })

    it('renders a loading skeleton and then a strictly sandboxed srcDoc iframe', async () => {
        mockLoadHtmlDocument.mockResolvedValueOnce(
            '<!doctype html><html><body><h1>Annual Gala</h1></body></html>',
        )

        renderViewer({ title: 'Annual Gala HTML Invitation Design' })

        expect(
            screen.getByLabelText('Loading HTML Invitation Design'),
        ).toBeInTheDocument()

        const iframe = await screen.findByTitle('Annual Gala HTML Invitation Design')
        expect(iframe.tagName).toBe('IFRAME')
        expect(iframe).toHaveAttribute(
            'srcdoc',
            '<!doctype html><html><body><h1>Annual Gala</h1></body></html>',
        )
        expect(iframe).toHaveAttribute('sandbox', '')
        expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer')
    })

    it('renders an error alert with retry when loading fails', async () => {
        mockLoadHtmlDocument
            .mockRejectedValueOnce(new Error('Storage RLS denied'))
            .mockResolvedValueOnce('<html><body>Recovered</body></html>')

        const user = userEvent.setup()
        renderViewer()

        expect(
            await screen.findByText('Unable to load HTML Invitation Design.'),
        ).toBeInTheDocument()

        await user.click(screen.getByRole('button', { name: /retry/i }))

        const iframe = await screen.findByTitle('HTML Invitation Design')
        expect(iframe).toHaveAttribute(
            'srcdoc',
            '<html><body>Recovered</body></html>',
        )
    })
})

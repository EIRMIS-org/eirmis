import { expect, type Locator, type Page, type Response } from '@playwright/test'

export class GuestPage {
    readonly page: Page
    readonly magicLinkTab: Locator
    readonly emailInput: Locator
    readonly sendMagicLinkButton: Locator
    readonly invitationsHeading: Locator

    constructor(page: Page) {
        this.page = page
        this.magicLinkTab = page.getByRole('tab', { name: 'Magic link' })
        this.emailInput = page.getByRole('textbox', { name: 'Email' })
        this.sendMagicLinkButton = page.getByRole('button', {
            name: 'Send magic link',
        })
        this.invitationsHeading = page.getByRole('heading', {
            name: 'My invitations',
        })
    }

    async requestMagicLink(email: string): Promise<Response> {
        await this.page.goto('/')
        await this.magicLinkTab.click()
        await this.emailInput.fill(email)
        const response = this.page.waitForResponse(
            (candidate) =>
                candidate.url().includes('/auth/v1/otp') &&
                candidate.request().method() === 'POST',
        )
        await this.sendMagicLinkButton.click()
        return await response
    }

    async followMagicLink(link: string): Promise<void> {
        await this.page.goto(link)
        await expect(this.invitationsHeading).toBeVisible({ timeout: 15_000 })
    }
}

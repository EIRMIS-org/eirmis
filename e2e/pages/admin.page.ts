import { expect, type Locator, type Page } from '@playwright/test'

export interface OrgSettingsFormValues {
    orgName?: string
    senderDomain?: string
    defaultCapacityCeiling?: string
}

export class AdminPage {
    readonly page: Page

    // Verification queue locators
    readonly verificationHeading: Locator
    readonly pendingFilterButton: Locator
    readonly activeFilterButton: Locator
    readonly tableRows: Locator
    readonly pageIndicator: Locator
    readonly nextButton: Locator
    readonly previousButton: Locator

    // Organization settings locators
    readonly orgNameInput: Locator
    readonly senderDomainInput: Locator
    readonly defaultCapacityInput: Locator
    readonly saveSettingsButton: Locator

    constructor(page: Page) {
        this.page = page

        this.verificationHeading = page.getByRole('heading', {
            name: 'Organizer verification',
        })
        const statusFilterGroup = page.getByRole('group', {
            name: 'Filter by organizer status',
        })
        this.pendingFilterButton = statusFilterGroup.getByRole('button', {
            name: 'Pending',
        })
        this.activeFilterButton = statusFilterGroup.getByRole('button', {
            name: 'Active',
        })
        this.tableRows = page.locator('tbody tr')
        this.pageIndicator = page.getByText(/^Page \d+$/)
        this.nextButton = page.getByRole('button', { name: 'Next' })
        this.previousButton = page.getByRole('button', { name: 'Previous' })

        this.orgNameInput = page.locator('#org_name')
        this.senderDomainInput = page.locator('#sender_domain')
        this.defaultCapacityInput = page.locator('#default_capacity_ceiling')
        this.saveSettingsButton = page.getByRole('button', {
            name: 'Save Organization Settings',
        })
    }

    async gotoVerificationQueue(query = ''): Promise<void> {
        await this.page.goto(`/admin${query}`)
        await expect(this.verificationHeading).toBeVisible({ timeout: 15_000 })
    }

    async gotoSettings(): Promise<void> {
        await this.page.goto('/admin/settings')
        await expect(this.orgNameInput).toBeVisible({ timeout: 15_000 })
    }

    rowByEmail(email: string): Locator {
        return this.tableRows.filter({ hasText: email })
    }

    async locateOrganizerRow(email: string, maxPages = 10): Promise<Locator> {
        const row = this.rowByEmail(email)
        for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
            await expect(this.tableRows.first()).toBeVisible()
            if ((await row.count()) > 0) {
                await expect(row).toBeVisible()
                return row
            }
            if (!(await this.nextButton.isEnabled())) {
                break
            }
            await this.nextButton.click()
            await expect(this.pageIndicator).toHaveText(`Page ${pageIndex + 2}`)
        }
        await expect(row).toBeVisible()
        return row
    }

    async getVisibleEmails(): Promise<string[]> {
        await expect(this.tableRows.first()).toBeVisible()
        const texts = await this.tableRows.locator('td:first-child').allInnerTexts()
        return texts.map((cell) => {
            const match = cell.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)
            if (!match) {
                throw new Error(`Could not extract organizer email from cell: ${cell}`)
            }
            return match[0].toLowerCase()
        })
    }

    async approveOrganizerByEmail(email: string): Promise<void> {
        const row = this.rowByEmail(email)
        await expect(row).toBeVisible()
        await row.getByRole('button', { name: 'Approve' }).click()
        const dialog = this.page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        await dialog.getByRole('button', { name: 'Confirm change' }).click()
        await expect(dialog).toBeHidden()
    }

    async updateSettings(values: OrgSettingsFormValues): Promise<void> {
        if (values.orgName !== undefined) {
            await this.orgNameInput.fill(values.orgName)
        }
        if (values.senderDomain !== undefined) {
            await this.senderDomainInput.fill(values.senderDomain)
        }
        if (values.defaultCapacityCeiling !== undefined) {
            await this.defaultCapacityInput.fill(values.defaultCapacityCeiling)
        }
    }
}

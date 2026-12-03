import { expect, type Locator, type Page, type Response } from '@playwright/test'

export class CheckInStaffPage {
    readonly page: Page

    readonly scannerHeading: Locator
    readonly manualSearchHeading: Locator
    readonly manualSearchLink: Locator
    readonly tokenInput: Locator
    readonly scanButton: Locator
    readonly attendanceSummary: Locator
    readonly checkedInCountValue: Locator
    readonly noAssignedEventHeading: Locator
    readonly searchInput: Locator
    readonly searchTableRows: Locator

    constructor(page: Page) {
        this.page = page

        this.scannerHeading = page.getByRole('heading', {
            name: 'Entrance Scanner',
        })
        this.manualSearchHeading = page.getByRole('heading', {
            name: 'Manual Check-in',
        })
        this.manualSearchLink = page.getByRole('link', {
            name: /Manual Search/i,
        })
        this.tokenInput = page.getByPlaceholder(
            /Paste or enter signed QR token/i,
        )
        this.scanButton = page.getByRole('button', { name: /^Scan$/i })
        this.attendanceSummary = page.getByRole('region', {
            name: 'Attendance summary',
        })
        this.checkedInCountValue = this.attendanceSummary
            .locator('dt', { hasText: 'Checked-in' })
            .locator('xpath=following-sibling::dd[1]')
        this.noAssignedEventHeading = page.getByRole('heading', {
            name: 'No assigned event',
        })
        this.searchInput = page.getByRole('searchbox', {
            name: 'Search attendees by name or email',
        })
        this.searchTableRows = page.locator('tbody tr')
    }

    async gotoScanner(): Promise<void> {
        await this.page.goto('/staff')
        await expect(this.scannerHeading).toBeVisible({ timeout: 15_000 })
    }

    async gotoManualSearch(): Promise<void> {
        await this.page.goto('/staff/search')
        await expect(this.manualSearchHeading).toBeVisible({ timeout: 15_000 })
    }

    async expectAssignedEvent(eventTitle: string): Promise<void> {
        await expect(
            this.page.getByRole('heading', { name: eventTitle }),
        ).toBeVisible({ timeout: 15_000 })
    }

    async expectNoAssignment(): Promise<void> {
        await expect(this.noAssignedEventHeading).toBeVisible()
    }

    async expectAccessDeniedOnScanner(): Promise<void> {
        await this.page.goto('/staff')
        await expect(
            this.page.getByRole('heading', { name: '403: Access Denied' }),
        ).toBeVisible({ timeout: 15_000 })
        await expect(this.scannerHeading).toHaveCount(0)
        await expect(this.tokenInput).toHaveCount(0)
    }

    async expectCheckedInCount(expected: number): Promise<void> {
        await expect(this.checkedInCountValue).toHaveText(String(expected))
    }

    async scanToken(token: string): Promise<void> {
        await this.tokenInput.fill(token)
        await this.scanButton.click()
    }

    async scanTokenAndWaitForResponse(token: string): Promise<Response> {
        const responsePromise = this.page.waitForResponse(
            (response) =>
                response.url().includes('/functions/v1/checkin/scan') &&
                response.request().method() === 'POST',
        )
        await this.scanToken(token)
        return responsePromise
    }

    async expectAcceptedOutcome(attendeeName: string): Promise<void> {
        const outcome = this.page.locator('[role="status"]', {
            hasText: 'Check-in Verified',
        })
        await expect(outcome).toBeVisible()
        await expect(outcome).toContainText('Verified Entry')
        await expect(outcome).toContainText(attendeeName)
    }

    async expectAlreadyCheckedInOutcome(
        attendeeName: string,
        expectedOriginalTime?: string,
    ): Promise<void> {
        const outcome = this.page.locator('[role="status"]', {
            hasText: 'Duplicate Scan Detected',
        })
        await expect(outcome).toBeVisible()
        await expect(outcome).toContainText('Already Checked In')
        await expect(outcome).toContainText(attendeeName)
        await expect(outcome).toContainText(/Original check-in:/i)
        await expect(outcome).not.toContainText('Just now')
        if (expectedOriginalTime) {
            await expect(outcome).toContainText(expectedOriginalTime)
        }
    }

    async expectInvalidTokenOutcome(): Promise<void> {
        const outcome = this.page.locator('[role="alert"]', {
            hasText: 'Invalid Token Signature',
        })
        await expect(outcome).toBeVisible()
        await expect(outcome).toContainText('Invalid Credential')
    }

    async expectWrongEventOutcome(): Promise<void> {
        const outcome = this.page.locator('[role="status"]', {
            hasText: 'Wrong Event Assignment',
        })
        await expect(outcome).toBeVisible()
        await expect(outcome).toContainText('Attention Needed')
    }

    async expectUnauthorizedOutcome(): Promise<void> {
        const outcome = this.page.locator('[role="alert"]', {
            hasText: 'Not Assigned to Event',
        })
        await expect(outcome).toBeVisible()
        await expect(outcome).toContainText('Invalid Credential')
    }

    async expectNetworkErrorOutcome(): Promise<void> {
        const outcome = this.page.locator('[role="alert"]', {
            hasText: 'Network Error',
        })
        await expect(outcome).toBeVisible()
        await expect(
            this.page.getByText('Check-in Verified'),
        ).toHaveCount(0)
    }

    async clickNextScan(): Promise<void> {
        await this.page.getByRole('button', { name: 'Next Scan' }).click()
    }
}

import { expect, type Locator, type Page } from '@playwright/test'

export type OrganizerTab =
    | 'guests'
    | 'attendance'
    | 'approvals'
    | 'qr'
    | 'reminders'
    | 'design'
    | 'checkin'
    | 'activity'

export interface CreateDraftEventInput {
    title: string
    slug: string
    description?: string
    startsAtLocal: string
    endsAtLocal: string
    rsvpDeadlineLocal: string
    timeZone?: string
    venueName?: string
    city?: string
    address?: string
    capacity: number
    visibilityMode?: 'open_registration' | 'invite_only'
}

export class OrganizerPage {
    constructor(readonly page: Page) {}

    async gotoEvents(): Promise<void> {
        await this.page.goto('/organizer')
        await expect(
            this.page.getByRole('heading', { name: /your events/i }),
        ).toBeVisible({ timeout: 15_000 })
    }

    async gotoCreateEvent(): Promise<void> {
        await this.page.goto('/organizer/events/new')
        await expect(
            this.page.getByRole('heading', { name: /event basics/i }),
        ).toBeVisible({ timeout: 15_000 })
    }

    async gotoEvent(eventId: string, tab?: OrganizerTab): Promise<void> {
        const query = tab ? `?tab=${tab}` : ''
        await this.page.goto(`/organizer/events/${eventId}${query}`)
    }

    async createDraftEvent(
        input: CreateDraftEventInput,
    ): Promise<{ eventId: string; status: number }> {
        await this.gotoCreateEvent()

        // Step 1: Basics
        await this.page.locator('#event-title').fill(input.title)
        await this.page.locator('#event-slug').fill(input.slug)
        if (input.description) {
            await this.page.locator('#event-description').fill(input.description)
        }
        await this.page.getByRole('button', { name: /^continue$/i }).click()

        // Step 2: Schedule & location
        await expect(
            this.page.getByRole('heading', { name: /schedule and location/i }),
        ).toBeVisible()
        if (input.timeZone) {
            await this.page.locator('#event-timezone').fill(input.timeZone)
        }
        await this.page.locator('#event-start').fill(input.startsAtLocal)
        await this.page.locator('#event-end').fill(input.endsAtLocal)
        await this.page.locator('#event-deadline').fill(input.rsvpDeadlineLocal)
        if (input.venueName) {
            await this.page.locator('#event-venue').fill(input.venueName)
        }
        if (input.city) {
            await this.page.locator('#event-city').fill(input.city)
        }
        if (input.address) {
            await this.page.locator('#event-address').fill(input.address)
        }
        await this.page.getByRole('button', { name: /^continue$/i }).click()

        // Step 3: Capacity & rules
        await expect(
            this.page.getByRole('heading', { name: /capacity and registration/i }),
        ).toBeVisible()
        await this.page.locator('#event-capacity').fill(String(input.capacity))
        if (input.visibilityMode === 'invite_only') {
            await this.page
                .locator('input[type="radio"][value="invite_only"]')
                .check()
        }
        await this.page.getByRole('button', { name: /^continue$/i }).click()

        // Step 4: Review & submit
        await expect(
            this.page.getByRole('heading', { name: /review your event/i }),
        ).toBeVisible()

        const [response] = await Promise.all([
            this.page.waitForResponse(
                (res) =>
                    res.url().includes('/rest/v1/events') &&
                    res.request().method() === 'POST',
            ),
            this.page.getByRole('button', { name: /^create event$/i }).click(),
        ])

        const payload = (await response.json()) as
            | { id?: string }
            | Array<{ id?: string }>
        const created = Array.isArray(payload) ? payload[0] : payload
        if (!created?.id) {
            throw new Error('POST /rest/v1/events did not return an event id.')
        }

        await expect(this.page).toHaveURL(
            new RegExp(`/organizer/events/${created.id}`),
        )
        return { eventId: created.id, status: response.status() }
    }

    async publishEvent(): Promise<{ status: number }> {
        await this.page.getByRole('button', { name: /edit event/i }).click()
        const dialog = this.page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        await dialog.locator('#edit-event-status').selectOption('published')

        const [response] = await Promise.all([
            this.page.waitForResponse(
                (res) =>
                    res.url().includes('/rest/v1/events') &&
                    res.request().method() === 'PATCH',
            ),
            dialog.getByRole('button', { name: /save changes/i }).click(),
        ])

        await expect(dialog).toBeHidden()
        return { status: response.status() }
    }

    async addInvitation(params: {
        guestId: string
        maxPartySize: number
    }): Promise<{ invitationId: string; status: number }> {
        await this.page
            .getByRole('button', { name: /add invitation/i })
            .click()
        const dialog = this.page.getByRole('dialog')
        await expect(dialog).toBeVisible()
        await dialog.locator('#guest_id').fill(params.guestId)
        await dialog
            .locator('#max_party_size')
            .fill(String(params.maxPartySize))

        const [response] = await Promise.all([
            this.page.waitForResponse(
                (res) =>
                    res.url().includes('/rest/v1/invitations') &&
                    res.request().method() === 'POST',
            ),
            dialog.getByRole('button', { name: /save invitation/i }).click(),
        ])

        const payload = (await response.json()) as
            | { id?: string }
            | Array<{ id?: string }>
        const created = Array.isArray(payload) ? payload[0] : payload
        if (!created?.id) {
            throw new Error(
                'POST /rest/v1/invitations did not return an invitation id.',
            )
        }
        await expect(dialog).toBeHidden()
        return { invitationId: created.id, status: response.status() }
    }

    attendeeApprovalCard(fullName: string): Locator {
        return this.page
            .locator('[data-slot="card"]')
            .filter({
                has: this.page.locator('[data-slot="card-title"]', {
                    hasText: fullName,
                }),
            })
            .last()
    }

    headcountRequestCard(additionalHeads: number): Locator {
        return this.page
            .locator('[data-slot="card"]')
            .filter({
                has: this.page.locator('[data-slot="card-title"]', {
                    hasText: new RegExp(
                        `\\+${additionalHeads} additional heads`,
                        'i',
                    ),
                }),
            })
            .last()
    }

    async approveAttendee(fullName: string): Promise<{ status: number }> {
        const card = this.attendeeApprovalCard(fullName)
        await expect(card).toBeVisible()
        const [response] = await Promise.all([
            this.page.waitForResponse(
                (res) =>
                    res.url().includes('/functions/v1/attendees/') &&
                    res.url().includes('/decision') &&
                    res.request().method() === 'POST',
            ),
            card.getByRole('button', { name: /^approve$/i }).click(),
        ])
        return { status: response.status() }
    }

    async approveHeadcountRequest(
        additionalHeads: number,
    ): Promise<{ status: number }> {
        const card = this.headcountRequestCard(additionalHeads)
        await expect(card).toBeVisible()
        const [response] = await Promise.all([
            this.page.waitForResponse(
                (res) =>
                    res.url().includes('/functions/v1/headcount-requests/') &&
                    res.url().includes('/decision') &&
                    res.request().method() === 'POST',
            ),
            card.getByRole('button', { name: /^approve$/i }).click(),
        ])
        return { status: response.status() }
    }

    async dispatchQrBundleForInvitation(
        invitationId: string,
    ): Promise<{ status: number }> {
        const checkbox = this.page.getByRole('checkbox', {
            name: `Select invitation ${invitationId}`,
        })
        await expect(checkbox).toBeVisible()
        await checkbox.click()

        const [response] = await Promise.all([
            this.page.waitForResponse(
                (res) =>
                    res.url().includes('/functions/v1/qr-bundle') &&
                    res.request().method() === 'POST',
            ),
            this.page.getByRole('button', { name: /dispatch qr/i }).click(),
        ])
        return { status: response.status() }
    }

    checkedInCount(): Locator {
        return this.page.getByTestId('attendance-checked-in-count')
    }

    expectedCount(): Locator {
        return this.page.getByTestId('attendance-expected-count')
    }
}

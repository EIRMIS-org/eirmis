import { test, expect } from './fixtures.js'
import { SEEDED_USERS } from './helpers/auth.js'
import { dbDelete, dbSelect } from './helpers/db.js'

const pad = (n: number) => String(n).padStart(2, '0')
const dt = (daysFromNow: number, hour: number) => {
    const d = new Date()
    d.setDate(d.getDate() + daysFromNow)
    d.setHours(hour, 0, 0, 0)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`
}

const runId = Date.now()
const title = `E2E Acquaintance ${runId}`
const slug = `e2e-akwe-${runId}`
const GUEST_A_ID = SEEDED_USERS.guest.id

test.afterAll(async () => {
    await dbDelete('events', { slug: `eq.${slug}` })
})

test('organizer journey (#215)', async ({ organizerPage: page }) => {
    test.setTimeout(120_000)
    
    await test.step('1. Organizer A creates and publishes event', async () => {
        await page.goto('/organizer')
        await page.getByRole('button', { name: 'Create event' }).click()

        // Screen 1: Basics
        await page.getByRole('textbox', { name: 'Event title *' }).fill(title)
        await page.getByRole('textbox', { name: 'Event slug *' }).fill(slug)
        await page.getByRole('textbox', { name: 'Description' }).fill('E2E test event')
        await page.getByRole('button', { name: 'Continue' }).click()

        // Screen 2: Schedule and location
        await page.getByRole('textbox', { name: 'Starts *' }).fill(dt(7, 17))
        await page.getByRole('textbox', { name: 'Ends *' }).fill(dt(7, 22))
        await page.getByRole('textbox', { name: 'RSVP deadline *' }).fill(dt(5, 23))
        await page.getByRole('textbox', { name: 'City' }).fill('Baybay City')
        await page.getByRole('textbox', { name: 'Venue' }).fill('RDE Hall')
        await page.getByRole('button', { name: 'Continue' }).click()

        // Screen 3: Capacity & rules
        await page.getByRole('spinbutton', { name: 'Total capacity *' }).fill('300')
        await page.getByRole('button', { name: 'Continue' }).click()

        // Screen 4: Review. Click Create and check the API answer
        const [createRes] = await Promise.all([
            page.waitForResponse(
                (r) =>
                    r.url().includes('/rest/v1/events') &&
                    r.request().method() === 'POST',
            ),
            page.getByRole('button', { name: 'Create event' }).click(),
        ])
        expect(createRes.status()).toBe(201)

        // Publish: Edit event -> Status = published -> Save changes
        await page.getByRole('button', { name: 'Edit event' }).click()
        await page.getByLabel('Status').selectOption('published')
        const [patchRes] = await Promise.all([
            page.waitForResponse(
                (r) =>
                    r.url().includes('/rest/v1/events') &&
                    r.request().method() === 'PATCH',
            ),
            page.getByRole('button', { name: 'Save changes' }).click(),
        ])
        expect(patchRes.ok()).toBeTruthy()

        // Proof it persisted: reload and check the status is still published
                // Proof it persisted: reload the page...
        await page.reload()
        await expect(page.getByText('published').first()).toBeVisible({
            timeout: 15_000,
        })

        // ...and also check the stored row itself in the database
        const rows = await dbSelect<{ status: string }>('events', {
            slug: `eq.${slug}`,
            select: 'status',
        })
        expect(rows).toHaveLength(1)
        expect(rows[0].status).toBe('published')
    })
        await test.step('2. Organizer A invites Guest A', async () => {
        await page.getByRole('button', { name: 'Add Invitation' }).click()
        await page.getByLabel('Guest ID').fill(GUEST_A_ID)
        await page.getByRole('spinbutton', { name: 'Party size' }).fill('2')

        const [inviteRes] = await Promise.all([
            page.waitForResponse(
                (r) =>
                    r.url().includes('/rest/v1/') &&
                    r.request().method() === 'POST',
            ),
            page.getByRole('button', { name: 'Save invitation' }).click(),
        ])
        expect(inviteRes.ok()).toBeTruthy()

        await expect(page.getByText('Synthetic Guest').first()).toBeVisible()
        await expect(page.getByText('pending').first()).toBeVisible()
    })
})
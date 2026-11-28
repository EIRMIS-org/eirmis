import { test, expect } from './fixtures.js'

test('organizer mock-role fixture reaches the events dashboard', async ({
    organizerPage,
}) => {
    await organizerPage.goto('/organizer')
    await expect(organizerPage).toHaveURL(/\/organizer\/?$/)
    await expect(
        organizerPage.getByRole('heading', { name: 'Your events' }),
    ).toBeVisible()
})

test.fixme(
    'captures a guest magic link from Mailpit after the app exposes its email sign-in flow',
    async ({ guestPage, mailpit }) => {
        const checkpoint = await mailpit.checkpoint()
        await guestPage.goto('/')
        // The current app has mock role buttons, not a magic-link request flow.
        await mailpit.waitForMagicLink({
            recipient: 'guest-e2e@example.com',
            checkpoint,
        })
    },
)

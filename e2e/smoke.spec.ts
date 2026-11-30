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
    'captures a guest magic link from Mailpit after the app implements its email sign-in flow',
    async ({ guestPage, mailpit }) => {
        const checkpoint = await mailpit.checkpoint()
        await guestPage.goto('/')
        // Blocked: the app has mock role buttons but no guest email sign-in request flow.
        await mailpit.waitForMagicLink({
            recipient: 'guest-e2e@example.com',
            checkpoint,
        })
    },
)

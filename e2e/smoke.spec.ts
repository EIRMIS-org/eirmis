import { test, expect } from './fixtures.js'

test('organizer live-session fixture reaches the events dashboard', async ({
    organizerPage,
}) => {
    const profileResponse = organizerPage.waitForResponse(
        (response) =>
            response.url().includes('/rest/v1/organizer_profiles') &&
            response.request().method() === 'GET',
    )
    await organizerPage.goto('/')
    const profile = await profileResponse
    expect(profile.ok()).toBe(true)
    expect(await profile.json()).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                id: '11111111-1111-1111-1111-111111111111',
            }),
        ]),
    )

    await organizerPage.goto('/organizer')
    await expect(organizerPage).toHaveURL(/\/organizer\/?$/)
    await expect(
        organizerPage.getByRole('heading', { name: 'Your events' }),
    ).toBeVisible()
})

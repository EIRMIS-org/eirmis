import { test, expect } from './fixtures.js'

// TEMPORARY: deliberately fails so CI produces a failure trace and artifact.
// Revert this commit after checking the artifact.
test('ci failure demo: organizer page expects text that does not exist', async ({
    organizerPage,
}) => {
    await organizerPage.goto('/organizer')
    await expect(organizerPage).toHaveURL(/\/organizer\/?$/)
    await expect(
        organizerPage.getByRole('heading', { name: 'Your events' }),
    ).toBeVisible()

    // Intentional failure: this heading does not exist on the page.
    await expect(
        organizerPage.getByRole('heading', { name: 'This heading does not exist' }),
    ).toBeVisible({ timeout: 3000 })
})
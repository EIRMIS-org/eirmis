import { test as base, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { createLocalRoleStorageState, type E2ERole } from './helpers/auth.js'
import { MailpitHelper } from './helpers/mailpit.js'

interface E2EFixtures {
    organizerPage: Page
    adminPage: Page
    staffPage: Page
    guestPage: Page
    mailpit: MailpitHelper
}

async function createRoleContext(
    browser: Browser,
    role: E2ERole,
): Promise<BrowserContext> {
    const storageState = await createLocalRoleStorageState(role)
    return browser.newContext({
        baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000',
        storageState,
    })
}

/** Isolated role contexts for #215-#218; no fixture shares cookies or storage. */
export const test = base.extend<E2EFixtures>({
    organizerPage: async ({ browser }, provideFixture) => {
        const context = await createRoleContext(browser, 'organizer')
        try {
            await provideFixture(await context.newPage())
        } finally {
            await context.close()
        }
    },
    adminPage: async ({ browser }, provideFixture) => {
        const context = await createRoleContext(browser, 'admin')
        try {
            await provideFixture(await context.newPage())
        } finally {
            await context.close()
        }
    },
    staffPage: async ({ browser }, provideFixture) => {
        const context = await createRoleContext(browser, 'checkin')
        try {
            await provideFixture(await context.newPage())
        } finally {
            await context.close()
        }
    },
    guestPage: async ({ browser }, provideFixture) => {
        // Guests start without a password session; they authenticate via a
        // magic link captured by the Mailpit helper.
        const context = await browser.newContext({
            baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000',
        })
        try {
            await provideFixture(await context.newPage())
        } finally {
            await context.close()
        }
    },
    mailpit: async ({ request }, provideFixture) => {
        await provideFixture(new MailpitHelper(request))
    },
})

export { expect } from '@playwright/test'

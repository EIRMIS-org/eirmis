import { defineConfig, devices } from '@playwright/test'
import { execSync } from 'node:child_process'

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000'
const LOCAL_SUPABASE_FALLBACK = 'http://127.0.0.1:54321'
const LOCAL_SUPABASE_STATUS_KEYS = new Set([
    'SUPABASE_URL',
    'API_URL',
    'SUPABASE_ANON_KEY',
    'ANON_KEY',
    'PUBLISHABLE_KEY',
])
const WEB_SERVER_BLOCKED_ENV_KEYS = new Set([
    'SUPABASE_SERVICE_ROLE_KEY',
    'SERVICE_ROLE_KEY',
    'SUPABASE_SECRET_KEY',
    'SECRET_KEY',
    'JWT_SECRET',
])

function assertLoopback(url: string, label: string): void {
    const parsed = new URL(url)
    if (
        parsed.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
    ) {
        throw new Error(`${label} must use a local HTTP URL; received ${parsed.origin}`)
    }
}

function parseSupabaseStatus(output: string): Record<string, string> {
    try {
        const parsed: unknown = JSON.parse(output)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return Object.fromEntries(
                Object.entries(parsed).filter(
                    (entry): entry is [string, string] =>
                        LOCAL_SUPABASE_STATUS_KEYS.has(entry[0]) &&
                        typeof entry[1] === 'string',
                ),
            )
        }
    } catch {
        // `-o env` normally returns shell assignments rather than JSON.
    }

    const values: Record<string, string> = {}
    for (const line of output.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$/)
        if (!match) continue
        if (!LOCAL_SUPABASE_STATUS_KEYS.has(match[1])) continue

        const rawValue = match[2]
        if (rawValue.startsWith('"') && rawValue.endsWith('"')) {
            try {
                values[match[1]] = JSON.parse(rawValue) as string
                continue
            } catch {
                // Fall back to removing the surrounding quotes.
            }
        }
        values[match[1]] = rawValue.replace(/^['"]|['"]$/g, '')
    }
    return values
}

function mapSupabaseEnvironmentAliases(
    status: Record<string, string> = {},
): void {
    if (!process.env.SUPABASE_URL) {
        const url = process.env.API_URL ?? status.SUPABASE_URL ?? status.API_URL
        if (url) process.env.SUPABASE_URL = url
    }
    if (!process.env.SUPABASE_ANON_KEY) {
        const anonKey =
            process.env.ANON_KEY ??
            process.env.PUBLISHABLE_KEY ??
            status.SUPABASE_ANON_KEY ??
            status.ANON_KEY ??
            status.PUBLISHABLE_KEY
        if (anonKey) process.env.SUPABASE_ANON_KEY = anonKey
    }
}

function loadLocalSupabaseEnvironment(): string {
    mapSupabaseEnvironmentAliases()
    const configuredURL =
        process.env.SUPABASE_URL ??
        process.env.API_URL ??
        LOCAL_SUPABASE_FALLBACK
    assertLoopback(configuredURL, 'SUPABASE_URL')

    const hasAnonKey = Boolean(
        process.env.SUPABASE_ANON_KEY ??
            process.env.ANON_KEY ??
            process.env.PUBLISHABLE_KEY,
    )

    if (!hasAnonKey) {
        let output: string
        try {
            output = execSync('supabase status -o env', {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                maxBuffer: 1024 * 1024,
                timeout: 10_000,
            })
        } catch {
            throw new Error(
                'Local Supabase is not running or its CLI is unavailable; run `supabase start` first.',
            )
        }

        const status = parseSupabaseStatus(output)
        const statusURL = status.SUPABASE_URL ?? status.API_URL
        if (statusURL) assertLoopback(statusURL, 'Local Supabase URL')
        mapSupabaseEnvironmentAliases(status)
    }

    const supabaseURL =
        process.env.SUPABASE_URL ??
        process.env.API_URL ??
        LOCAL_SUPABASE_FALLBACK
    assertLoopback(supabaseURL, 'SUPABASE_URL')

    if (!(process.env.SUPABASE_ANON_KEY ?? process.env.ANON_KEY ?? process.env.PUBLISHABLE_KEY)) {
        throw new Error(
            'Local Supabase anon key is unavailable; run `supabase start` first.',
        )
    }
    return supabaseURL
}

assertLoopback(baseURL, 'E2E_BASE_URL')
const supabaseURL = loadLocalSupabaseEnvironment()

const webServerEnv: Record<string, string> = {}
for (const key of Object.keys(process.env)) {
    if (!WEB_SERVER_BLOCKED_ENV_KEYS.has(key)) {
        const value = process.env[key]
        if (value !== undefined) webServerEnv[key] = value
    }
}
for (const secretKey of WEB_SERVER_BLOCKED_ENV_KEYS) {
    webServerEnv[secretKey] = ''
}
webServerEnv.VITE_SITE_URL = baseURL
webServerEnv.VITE_API_URL = supabaseURL
webServerEnv.VITE_SUPABASE_URL = supabaseURL
webServerEnv.VITE_SUPABASE_ANON_KEY =
    process.env.SUPABASE_ANON_KEY ?? process.env.ANON_KEY ?? ''
webServerEnv.VITE_SUPABASE_PUBLISHABLE_KEY = ''
webServerEnv.VITE_STORAGE_BUCKET_DESIGNS =
    process.env.VITE_STORAGE_BUCKET_DESIGNS ?? 'invitation-designs'

export default defineConfig({
    testDir: './e2e',
    globalSetup: './e2e/global-setup.ts',
    fullyParallel: true,
    retries: process.env.CI ? 2 : 0,
    reporter: process.env.CI
        ? [['github'], ['json', { outputFile: 'test-results/report.json' }]]
        : [['list'], ['json', { outputFile: 'test-results/report.json' }]],
    use: {
        baseURL,
        trace: 'retain-on-failure',
        screenshot: 'off',
        ...devices['Desktop Chrome'],
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
    webServer: {
        // MSW is off because E2E serves a production build through vite preview.
        command:
            'npm run build && npm run preview -- --host 127.0.0.1 --port 3000 --strictPort',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: webServerEnv,
    },
})

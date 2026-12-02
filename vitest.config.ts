import react from '@vitejs/plugin-react'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [react()],
        resolve: {
          alias: {
            '@': path.resolve(import.meta.dirname, './src'),
          },
        },
        test: {
          name: 'frontend',
          environment: 'jsdom',
          setupFiles: ['src/test/setup.ts'],
          testTimeout: 15_000,
          css: false,
          include: ['src/**/*.test.{ts,tsx}'],
          globals: false,
          env: {
            VITE_USE_MOCK: 'true',
            VITE_API_URL: '',
            VITE_SUPABASE_URL: '',
            VITE_SUPABASE_PUBLISHABLE_KEY: '',
            VITE_SUPABASE_ANON_KEY: '',
          },
        },
      },
      {
        test: {
          name: 'supabase-functions',
          environment: 'node',
          include: ['supabase/functions/**/*.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**', '**/*_test.ts'],
          globals: false,
        },
      },
    ],
  },
})

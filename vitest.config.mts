import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // The suites boot a real Strapi on SQLite, one database file per worker (test/strapi.ts).
    pool: 'threads',
    // Booting Strapi takes a few seconds, more on a cold CI runner.
    hookTimeout: 120_000,
    testTimeout: 60_000,
    // The floor of `npm run test:coverage`: what the suites measured, rounded down. It only goes up
    // (section 8 of the standard).
    coverage: {
      provider: 'v8',
      reporter: ['text-summary'],
      thresholds: { lines: 84, branches: 69 },
    },
  },
})

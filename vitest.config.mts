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
    // The floor of `npm run test:coverage`: the lines and branches of `server/src/` and `admin/src/`
    // the suites cover, a file no suite loads counting as uncovered; measured, rounded down. It only
    // goes up (section 8 of the standard).
    coverage: {
      provider: 'v8',
      reporter: ['text-summary'],
      // The suites run the server as a bundle, so it has to be included for its coverage to be read.
      // Its source map (test/global-setup.ts) moves that coverage to the files it was built from, and
      // `excludeAfterRemap` then drops what is not a source of the plugin (the root `package.json`).
      include: ['server/src/**', 'admin/src/**', 'dist/strapi-server.js'],
      excludeAfterRemap: true,
      thresholds: { lines: 88, branches: 75 },
    },
  },
})

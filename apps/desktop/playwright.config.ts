import { defineConfig } from '@playwright/test';

// Runs the built PWA. See browser-tests/fixtures.ts for the browser itself.
export default defineConfig({
  testDir: 'browser-tests',
  // Not *.test.ts or *.spec.ts, which `bun test` would run.
  testMatch: '*.e2e.ts',
  projects: [
    { name: 'webkit', use: { browserName: 'webkit' } },
    { name: 'chromium', use: { browserName: 'chromium' } },
  ],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  workers: 2,
  timeout: 60_000,
  reporter: 'list',
  use: { actionTimeout: 5_000, trace: 'retain-on-failure' },
});

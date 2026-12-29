import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/experience',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4180',
    ...(process.env.CI ? {} : { channel: 'chrome' }),
    reducedMotion: 'reduce',
  },
  webServer: {
    command: 'npm run preview',
    cwd: '../experience',
    url: 'http://127.0.0.1:4180',
    reuseExistingServer: false,
  },
});

import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/browser',
  use: { baseURL: 'http://127.0.0.1:3109', browserName: 'chromium', channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
  webServer: {
    command: 'npm run dev -- --port 3109 --host 127.0.0.1',
    url: 'http://127.0.0.1:3109/tests/automatic-operation.html',
    reuseExistingServer: false,
  },
});

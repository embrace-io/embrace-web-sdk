import { defineConfig, devices } from '@playwright/test';
import { FIREFOX_PROJECT, GRACEFUL_SHUTDOWN } from './constants/test.ts';
import '../utils/require-container.ts';

export default defineConfig({
  timeout: 10 * 1000, // 10 seconds
  webServer: [
    {
      name: 'vite-react-router',
      command:
        'cd platforms/vite-react-router && npm run build && npx vite preview --port 3016',
      url: 'http://localhost:3016',
      reuseExistingServer: false,
      gracefulShutdown: GRACEFUL_SHUTDOWN,
    },
    {
      name: 'api',
      command: 'npm run server --prefix ../..',
      url: 'http://localhost:3001/health-check',
      reuseExistingServer: true,
      gracefulShutdown: GRACEFUL_SHUTDOWN,
    },
  ],
  testMatch: '**/vite-react-router-tests.spec.ts',
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    FIREFOX_PROJECT,
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
});

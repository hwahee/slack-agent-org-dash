/**
 * UI automation (docs/testbed/verification.md §5). Run it with
 * `bun run test:ui`, which boots the instances and passes their addresses in
 * the environment. The tests share an instance per project, so they run one at
 * a time and reset it before each test (e2e/support/fixtures.ts).
 *
 *   bun run test:ui -- --project contract     # one project
 */
import { defineConfig, devices, type Project } from '@playwright/test';

import type { UiOptions } from './e2e/support/fixtures';

const env = process.env;
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } };

function project(
  name: string,
  testMatch: RegExp,
  baseURL: string | undefined,
  adapterName: UiOptions['adapterName'] = 'testbed',
): Project<UiOptions> {
  return {
    name,
    testMatch,
    use: { ...desktop, adapterName, ...(baseURL === undefined ? {} : { baseURL }) },
  };
}

const CONTRACT = /e2e\/contract\/.+\.e2e\.ts$/;
const DEFAULT_LAYOUT = /e2e\/default-layout\/.+\.e2e\.ts$/;
/** On another layout the default layout's tests skip themselves: run them there to show it. */
const CONTRACT_OR_DEFAULT_LAYOUT = new RegExp(`${CONTRACT.source}|${DEFAULT_LAYOUT.source}`);

export default defineConfig<UiOptions>({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    locale: 'en-US',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    // This repository's cores, layout and adapter (a testbed's own, downstream).
    project('contract', CONTRACT, env.TESTBED_UI_URL),
    project('default-layout', DEFAULT_LAYOUT, env.TESTBED_UI_URL),
    project('sample', /e2e\/sample\/.+\.e2e\.ts$/, env.TESTBED_UI_URL),
    project('scenes', /e2e\/scenes\/.+\.e2e\.ts$/, env.TESTBED_UI_URL),
    // The common runtime checking itself: the observer core, the test layout.
    project('contract-observer', CONTRACT, env.TESTBED_UI_OBSERVER_URL, 'default'),
    project('contract-observer-alt', CONTRACT, env.TESTBED_UI_OBSERVER_ALT_URL, 'alt'),
    project('contract-alt', CONTRACT_OR_DEFAULT_LAYOUT, env.TESTBED_UI_ALT_URL, 'alt'),
    // A worker core whose slots wait (no worker connects to this instance).
    project('contract-worker', CONTRACT, env.TESTBED_UI_WORKER_IDLE_URL, 'default'),
    project('alt-layout', /e2e\/fixtures\/alt-layout\/.+\.e2e\.ts$/, env.TESTBED_UI_ALT_URL, 'alt'),
    // The Python example core (two replicas): skipped without python3.
    project('external', /e2e\/external\/.+\.e2e\.ts$/, env.TESTBED_UI_PY_URL, 'default'),
  ],
});

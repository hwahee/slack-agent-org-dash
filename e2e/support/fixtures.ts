/**
 * The UI tests' Playwright fixture (docs/testbed/verification.md §5): each
 * project names its instance (`baseURL`) and its layout adapter; every test
 * starts from a reset instance.
 */
import { test as base } from '@playwright/test';

import { altAdapter } from '../fixtures/alt-layout/adapter';
import { onInstance, resetTestbed } from '../helpers';
import { adapter as testbedAdapter } from '../layout/adapter';
import { defaultAdapter } from '../layout/default-adapter';
import { cleanUpScenes } from './scene';
import type { LayoutAdapter } from '../layout/types';

export interface UiOptions {
  /** `testbed`: this repository's adapter (e2e/layout/adapter.ts); the others are the common runtime's. */
  adapterName: 'testbed' | 'default' | 'alt';
}

const ADAPTERS: Record<UiOptions['adapterName'], LayoutAdapter> = {
  testbed: testbedAdapter,
  default: defaultAdapter,
  alt: altAdapter,
};

export const test = base.extend<UiOptions & { adapter: LayoutAdapter; instance: void }>({
  adapterName: ['testbed', { option: true }],
  adapter: async ({ adapterName }, use) => {
    await use(ADAPTERS[adapterName]);
  },
  // Every test: the helpers talk to this project's instance, which starts reset.
  instance: [
    async ({ baseURL }, use) => {
      onInstance(baseURL);
      await resetTestbed();
      await use();
      await cleanUpScenes();
    },
    { auto: true },
  ],
});

export { expect } from '@playwright/test';

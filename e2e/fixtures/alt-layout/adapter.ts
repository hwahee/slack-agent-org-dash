/** The test layout `alt`'s adapter: views, folded regions, no tabs. */
import { expect, type Locator, type Page } from '@playwright/test';

import { TESTID } from '../../../src/client/testing/testids';
import type { LayoutAdapter } from '../../layout/types';

async function view(page: Page, name: 'live' | 'history'): Promise<void> {
  const button = page.getByTestId(TESTID.testbed.layout.view(name));
  if ((await button.getAttribute('aria-selected')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-selected', 'true');
}

async function unfold(page: Page, id: string): Promise<Locator> {
  const toggle = page.getByTestId(TESTID.testbed.collapsibleToggle(id));
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  return page.getByTestId(TESTID.testbed.collapsible(id));
}

export const altAdapter: LayoutAdapter = {
  id: 'alt',
  async open(page) {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-layout', /.+/);
    await expect(page.getByTestId(TESTID.testbed.statusBar.root)).toBeVisible();
    await expect(page.getByTestId(TESTID.testbed.layout.view('live'))).toBeVisible();
  },
  async reveal(page, target) {
    switch (target.area) {
      case 'connection':
        return unfold(page, 'connection');
      case 'core':
        await view(page, 'live');
        return page.locator(`[data-alt-core="${target.core}"]`);
      case 'config':
      case 'faults':
        return (await unfold(page, 'settings')).getByRole('region', {
          name: target.core,
          exact: true,
        });
      case 'action':
        await view(page, 'live');
        return page.locator(`[data-alt-core="${target.core}"] .tb-action-item`).filter({
          has: page.getByTestId(TESTID.testbed.action.root(target.core, target.action)),
        });
      case 'runs':
        await view(page, 'live');
        return page.locator('.alt-live .tb-runs');
      case 'events':
        await view(page, 'history');
        return page.getByRole('region', { name: 'Event log', exact: true });
      case 'detail':
        return page.getByTestId(TESTID.testbed.detail.root);
      case 'agent-timeline':
        return unfold(page, 'agent');
    }
  },
};

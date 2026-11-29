/**
 * The default layout's adapter (common runtime): three columns from 1024 px,
 * the core column and the detail panel as overlays below that.
 */
import { expect, type Locator, type Page } from '@playwright/test';

import { TESTID } from '../../src/client/testing/testids';
import type { LayoutAdapter, RevealTarget } from './types';

async function wide(page: Page): Promise<boolean> {
  return page.evaluate(() => window.matchMedia('(min-width: 1024px)').matches);
}

/** The core column: in place when wide, else the sidebar (opened if needed). */
async function coreColumn(page: Page): Promise<Locator> {
  if (await wide(page)) return page.getByTestId(TESTID.testbed.coreColumn);
  const overlay = page.getByTestId(TESTID.testbed.coresOverlay);
  if (!(await overlay.isVisible())) {
    await closeOverlays(page);
    await page.getByTestId(TESTID.testbed.openCores).click();
  }
  await expect(overlay).toBeVisible();
  return overlay;
}

async function closeOverlays(page: Page): Promise<void> {
  for (const id of [TESTID.testbed.coresOverlay, TESTID.testbed.detailOverlay]) {
    if (await page.getByTestId(id).isVisible()) await page.keyboard.press('Escape');
    await expect(page.getByTestId(id)).toBeHidden();
  }
}

async function card(page: Page, core: string): Promise<Locator> {
  const found = (await coreColumn(page)).getByTestId(TESTID.testbed.coreCard(core));
  const toggle = found.getByTestId(TESTID.testbed.coreCardToggle(core));
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  return found;
}

async function tab(page: Page, id: string): Promise<Locator> {
  if (!(await wide(page))) await closeOverlays(page);
  await page.getByTestId(TESTID.testbed.tabs.tab(id)).click();
  return page.getByTestId(TESTID.testbed.tabs.panel);
}

export const defaultAdapter: LayoutAdapter = {
  id: 'default',
  async open(page) {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-layout', /.+/);
    await expect(page.getByTestId(TESTID.testbed.statusBar.root)).toBeVisible();
    await expect(page.getByTestId(TESTID.testbed.tabs.panel)).toBeVisible();
  },
  async reveal(page, target: RevealTarget) {
    switch (target.area) {
      case 'connection':
        return (await coreColumn(page)).getByTestId(TESTID.testbed.connection.root);
      case 'core':
        return card(page, target.core);
      case 'config':
        return (await card(page, target.core)).getByRole('region', { name: 'Config', exact: true });
      case 'faults':
        return (await card(page, target.core)).getByRole('region', {
          name: 'Fault rules',
          exact: true,
        });
      case 'action':
        return (await card(page, target.core)).locator('.tb-action-item').filter({
          has: page.getByTestId(TESTID.testbed.action.root(target.core, target.action)),
        });
      case 'runs':
        return tab(page, 'runs');
      case 'events':
        return tab(page, 'events');
      case 'agent-timeline':
        return tab(page, 'agent');
      case 'detail': {
        if (await wide(page)) return page.getByTestId(TESTID.testbed.detail.root);
        const overlay = page.getByTestId(TESTID.testbed.detailOverlay);
        if (!(await overlay.isVisible())) {
          await closeOverlays(page);
          await page.getByTestId(TESTID.testbed.openDetail).click();
        }
        return overlay.getByTestId(TESTID.testbed.detail.root);
      }
    }
  },
};

/**
 * How the contract tests find features on THIS testbed's layout (안 C,
 * docs/spec.md §10.5): two views, the shared widgets folded under "지난 기록".
 * The file is the testbed's.
 */
import { expect, type Locator, type Page } from '@playwright/test';

import { TESTID } from '../../src/client/testing/testids';
import type { LayoutAdapter } from './types';

type View = 'live' | 'history';

async function view(page: Page, name: View): Promise<void> {
  const button = page.getByTestId(TESTID.testbed.layout.view(name));
  if ((await button.getAttribute('aria-selected')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-selected', 'true');
}

async function unfold(page: Page, id: string): Promise<Locator> {
  await view(page, 'history');
  const toggle = page.getByTestId(TESTID.testbed.collapsibleToggle(id));
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  return page.getByTestId(TESTID.testbed.collapsible(id));
}

/** The full event log: opened under "지난 기록" (it mounts when opened). */
async function events(page: Page): Promise<Locator> {
  await view(page, 'history');
  const toggle = page.getByTestId(TESTID.agent.history.eventsToggle);
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  return page.getByTestId(TESTID.agent.history.events);
}

const settingsArea = async (page: Page, area: 'core' | 'config' | 'actions') =>
  (await unfold(page, 'agent-settings')).locator(`[data-agent-area="${area}"]`);

export const adapter: LayoutAdapter = {
  id: 'agent',
  async open(page) {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-layout', 'agent');
    await expect(page.getByTestId(TESTID.testbed.statusBar.root)).toBeVisible();
    await expect(page.getByTestId(TESTID.testbed.layout.view('live'))).toBeVisible();
  },
  async reveal(page, target) {
    switch (target.area) {
      case 'connection':
        return unfold(page, 'agent-connection');
      case 'core':
        return settingsArea(page, 'core');
      case 'config':
      case 'faults': // this testbed's only core has no fault kinds
        return settingsArea(page, 'config');
      case 'action':
        return (await settingsArea(page, 'actions')).locator('.tb-action-item').filter({
          has: page.getByTestId(TESTID.testbed.action.root(target.core, target.action)),
        });
      case 'runs':
        await view(page, 'live');
        return page.locator('.agent-live__runs');
      case 'events':
        return (await events(page)).getByRole('region', { name: 'Event log', exact: true });
      case 'detail': {
        // The detail sits next to the list it belongs to: under the full log in
        // "지난 기록", under the incoming records in "실시간".
        const history = page.getByTestId(TESTID.testbed.layout.view('history'));
        if ((await history.getAttribute('aria-selected')) === 'true') {
          return (await events(page)).getByTestId(TESTID.testbed.detail.root);
        }
        return page.locator('.agent-live__detail').getByTestId(TESTID.testbed.detail.root);
      }
      case 'agent-timeline':
        return unfold(page, 'agent-timeline');
    }
  },
};

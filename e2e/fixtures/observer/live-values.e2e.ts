/**
 * Values that change without an event (docs/spec.md §11 M18): the observer
 * core's `ageSec` reaches the screen through the periodic status push. On the
 * observer instance (`TESTBED_UI_OBSERVER_URL`, default layout).
 */
import { expect, test } from '@playwright/test';

import { TESTID } from '../../../src/client/testing/testids';
import { onInstance, resetTestbed } from '../../helpers';

test.beforeEach(async () => {
  onInstance(process.env.TESTBED_UI_OBSERVER_URL);
  await resetTestbed();
});

test('the observer core’s ageSec changes on screen within a second, with no event; sinceAt shows as a local time', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('img', { name: 'observer: running' })).toBeVisible();
  const age = page
    .getByTestId(TESTID.testbed.coreCardCounters('observer'))
    .locator('[data-key="ageSec"] dd');
  await expect(age).toHaveText(/^\d+$/);
  const first = (await age.textContent()) ?? '';
  // The server reads the cores once a second; the screen follows within that.
  await expect(age).not.toHaveText(first, { timeout: 1500 });
  expect(Number(await age.textContent())).toBeGreaterThan(Number(first));
  await expect(
    page.getByTestId(TESTID.testbed.coreCardSummary('observer')).locator('[data-key="sinceAt"] dd'),
  ).toHaveText(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
});

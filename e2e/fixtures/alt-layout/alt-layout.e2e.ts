/**
 * The test layout `alt` (docs/spec.md §11 M17): the shared widgets placed by
 * a layout that is nothing like the default one. On its own instance
 * (`TESTBED_UI_ALT_URL`, the `alt-layout` project).
 */
import type { Page } from '@playwright/test';

import { TESTID } from '../../../src/client/testing/testids';
import { api, takeLease, tcp } from '../../helpers';
import { expect, test } from '../../support/fixtures';

async function open(page: Page, path = '/'): Promise<void> {
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('data-layout', 'alt');
  await expect(page.getByRole('img', { name: 'sample: running' })).toBeVisible();
}

/** A folding region, unfolded. */
async function unfold(page: Page, id: string) {
  const region = page.getByTestId(TESTID.testbed.collapsible(id));
  const toggle = page.getByTestId(TESTID.testbed.collapsibleToggle(id));
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  return region;
}

test('two fixed logs side by side: traffic in one, warnings in the other; their filters leave the address alone', async ({
  page,
}) => {
  // A Run of its own, so the logs (current Run) hold this test's events only.
  await api('POST', '/runs', { body: { label: 'alt-logs' } });
  await open(page);
  const traffic = page.getByRole('region', { name: 'By kind', exact: true });
  const warnings = page.getByRole('region', { name: 'Level', exact: true });

  const client = await tcp();
  client.send('hello');
  await client.received('hello');
  await expect(traffic.getByRole('listitem').filter({ hasText: 'sample.data.echoed' })).toHaveCount(
    1,
  );
  await expect(
    traffic.getByRole('listitem').filter({ hasText: 'sample.connection.opened' }),
  ).toHaveCount(1);
  await expect(warnings.getByRole('listitem')).toHaveCount(0);
  // The fixed level has no input; the fixed kinds leave the kind input to narrow.
  await expect(warnings.getByRole('combobox', { name: 'Level' })).toHaveCount(0);
  await traffic.getByLabel('Kind prefix').pressSequentially('sample.data');
  await expect(
    traffic.getByRole('listitem').filter({ hasText: 'sample.connection.opened' }),
  ).toHaveCount(0);
  await warnings.getByLabel('Search summary').pressSequentially('fault');
  expect(new URL(page.url()).search).toBe('');

  const settings = await unfold(page, 'settings');
  await settings.getByRole('button', { name: 'Add rule' }).click();
  await settings.getByLabel('effect').selectOption('disconnect');
  await settings.getByRole('button', { name: 'Save rules' }).click();
  await expect(settings.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  const next = await tcp();
  next.send('again');
  await next.closed();
  await expect(
    warnings.getByRole('listitem').filter({ hasText: 'testbed.fault.injected' }),
  ).toHaveCount(1);
  expect(new URL(page.url()).search).toBe('');
});

test('CoreAction on its own: broadcast runs and shows its result; under a lease it is aria-disabled', async ({
  page,
}) => {
  await open(page);
  const row = page.locator('[data-alt-core="sample"]');
  const client = await tcp();
  await expect(row).toContainText(/connectionsOpen\s*1/);
  await row.getByRole('button', { name: 'Broadcast' }).click();
  await row.getByLabel('text', { exact: true }).fill('hi');
  await row.getByRole('button', { name: 'Run', exact: true }).click();
  await client.received('hi');
  await expect(row.getByTestId(TESTID.testbed.action.result('sample', 'broadcast'))).toContainText(
    '"sent": 1',
  );

  const lease = await takeLease();
  await expect(page.locator('html')).toHaveAttribute('data-lease', 'agent');
  await expect(row.getByRole('button', { name: 'Run', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expect(row.getByRole('button', { name: 'Stop', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await lease.release();
});

test('a log drawn folded shows the latest rows when unfolded, and again after folding and unfolding', async ({
  page,
}) => {
  await api('POST', '/runs', { body: { label: 'alt-folded-log' } });
  await open(page);
  const region = page.getByTestId(TESTID.testbed.collapsible('log'));
  const list = region.getByRole('list');
  // More rows than the viewport holds, all while the log is hidden; the last one is the close.
  const client = await tcp();
  for (let index = 0; index < 40; index += 1) {
    client.send(`m${index};`);
    await client.received(`m${index};`);
  }
  client.close();
  await expect(list).toBeHidden();

  const latest = async () => {
    await expect(region.getByTestId(TESTID.testbed.eventLog.count)).toContainText(/^4\d events$/);
    await expect
      .poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThan(28);
    // The region is below the page's fold: bring it up, then the last row is in sight.
    await list.scrollIntoViewIfNeeded();
    await expect(
      list.getByRole('listitem').filter({ hasText: 'sample.connection.closed' }),
    ).toBeInViewport();
  };
  await unfold(page, 'log');
  await latest();
  const toggle = page.getByTestId(TESTID.testbed.collapsibleToggle('log'));
  await toggle.click();
  await expect(list).toBeHidden();
  await toggle.click();
  await latest();

  // Scrolled up (no longer following): folded and unfolded, it stays where it was.
  await list.evaluate((el) => {
    el.scrollTop = 200;
  });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(200);
  await toggle.click();
  await expect(list).toBeHidden();
  await toggle.click();
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(200);
  await expect(list.getByRole('listitem').first()).toBeVisible();
});

test('views: history goes to ?view=history and survives a reload; live takes view out of the address', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId(TESTID.testbed.layout.view('history')).click();
  await expect(page).toHaveURL(/\?view=history$/);
  await expect(page.getByRole('region', { name: 'Event log', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId(TESTID.testbed.layout.view('history'))).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('region', { name: 'Event log', exact: true })).toBeVisible();
  await page.getByTestId(TESTID.testbed.layout.view('live')).click();
  await expect(page.getByRole('region', { name: 'By kind', exact: true })).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
});

test('folded regions keep what is typed; folded while the lease is taken, unfolded it is read-only and aria-disabled', async ({
  page,
}) => {
  await open(page);
  const settings = await unfold(page, 'settings');
  const editor = settings.getByLabel('Config (JSON)');
  await expect(editor).toHaveValue(/"maxConnections"/);
  const mine = JSON.stringify(
    { ...JSON.parse(await editor.inputValue()), maxConnections: 77 },
    null,
    2,
  );
  await editor.fill(mine);
  const toggle = page.getByTestId(TESTID.testbed.collapsibleToggle('settings'));
  await toggle.click();
  await expect(editor).toBeHidden();
  await toggle.click();
  await expect(editor).toHaveValue(mine);

  await toggle.click();
  const lease = await takeLease();
  await expect(page.locator('html')).toHaveAttribute('data-lease', 'agent');
  await toggle.click();
  await expect(editor).toHaveValue(mine);
  await expect(editor).toHaveJSProperty('readOnly', true);
  await expect(settings.getByRole('button', { name: 'Save config' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await lease.release();
});

test('the compact Runs panel starts and ends a Run', async ({ page }) => {
  await open(page);
  await page.getByLabel('label', { exact: true }).fill('alt-run');
  await page.getByRole('button', { name: 'Start Run' }).click();
  await expect(page.getByTestId(TESTID.testbed.statusBar.run)).toContainText('Run alt-run');
  await expect(page.getByTestId(TESTID.testbed.runs.open)).toContainText('alt-run');
  await page.getByRole('button', { name: 'End Run' }).click();
  await expect(page.getByTestId(TESTID.testbed.statusBar.run)).toHaveText('No open Run');
  const runs = await api<{ runs: { label: string; endedAt?: string }[] }>('GET', '/runs');
  expect(runs.body.runs.find((run) => run.label === 'alt-run')?.endedAt).toBeDefined();
});

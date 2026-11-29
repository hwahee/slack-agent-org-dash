/**
 * The default layout itself (docs/spec.md §11 M19): tabs and `?tab=`, the
 * event log filters in the address, three columns that scroll on their own
 * from 1024 px, the sidebar and the detail sheet below that. Skipped when the
 * testbed's adapter is not the default one, so a testbed that changed its
 * layout keeps this file untouched.
 */
import { TESTID } from '../../src/client/testing/testids';
import { api } from '../helpers';
import { expect, test } from '../support/fixtures';

test.beforeEach(({ adapter }) => {
  test.skip(
    adapter.id !== 'default',
    `(skipped: the layout is '${adapter.id}', not the default one)`,
  );
});

test('the chosen tab stays in the address (?tab=) and survives a reload', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  await page.getByTestId(TESTID.testbed.tabs.tab('runs')).click();
  await expect(page).toHaveURL(/\?tab=runs$/);
  await page.reload();
  await expect(page.getByTestId(TESTID.testbed.tabs.tab('runs'))).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('the event log filters stay in the address; typed fast, nothing is lost', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const kind = page.getByLabel('Kind prefix');
  await kind.pressSequentially('testbed.core');
  const search = page.getByLabel('Search summary');
  await search.pressSequentially('C-1 echoed');
  await expect(kind).toHaveValue('testbed.core');
  await expect(page).toHaveURL(/kind=testbed\.core/);
  await expect(page).toHaveURL(/q=C-1\+echoed/);
});

test('from 1024 px the three columns scroll on their own and stay on screen', async ({
  page,
  adapter,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await adapter.open(page);
  const sides = page.locator('.tb-layout__side');
  await expect(sides).toHaveCount(2);
  for (const column of [sides.nth(0), page.locator('.tb-layout__main'), sides.nth(1)]) {
    const style = await column.evaluate((element) => {
      const computed = getComputedStyle(element);
      return { position: computed.position, overflowY: computed.overflowY };
    });
    expect(style.position).toBe('sticky');
    expect(['auto', 'scroll']).toContain(style.overflowY);
    const box = await column.boundingBox();
    expect(box?.height ?? 0).toBeLessThanOrEqual(800);
  }
  // Down the page, the detail panel is still in view.
  await page.mouse.wheel(0, 2000);
  await expect(page.getByTestId(TESTID.testbed.detail.root)).toBeInViewport();
});

test('under 1024 px: the core column is a sidebar, and picking an event opens the detail sheet', async ({
  page,
  adapter,
}) => {
  await page.setViewportSize({ width: 900, height: 900 });
  expect((await api('POST', '/runs', { body: { label: 'narrow' } })).status).toBe(201);
  await adapter.open(page);
  // The column lives in the closed sidebar, not beside the tabs.
  await expect(page.getByTestId(TESTID.testbed.coreColumn)).toBeHidden();
  await page.getByTestId(TESTID.testbed.openCores).click();
  const sidebar = page.getByTestId(TESTID.testbed.coresOverlay);
  await expect(sidebar.getByTestId(TESTID.testbed.connection.root)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sidebar).toBeHidden();

  await page.getByRole('listitem').filter({ hasText: 'testbed.run.started' }).click();
  const sheet = page.getByTestId(TESTID.testbed.detailOverlay);
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId(TESTID.testbed.detail.payload)).toBeVisible();
});

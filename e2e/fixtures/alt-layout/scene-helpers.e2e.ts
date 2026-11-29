/**
 * The scene helpers checked on the test layout (docs/spec.md §11 M19):
 * `expectInFirstView` passes for what is on the first screen and fails for
 * what needs a scroll, sits in a folded region, or is covered; `withLease`
 * holds the lease only around its function; `runScene` reaches the scene
 * runner (no scene is defined yet: an unknown name is reported).
 */
import { TESTID } from '../../../src/client/testing/testids';
import { expect, test } from '../../support/fixtures';
import { atWidth, expectInFirstView, runScene, withLease } from '../../support/scene';

test('in the first view: the status bar passes; below the fold, folded or covered fails', async ({
  page,
}) => {
  await atWidth(page, 1440);
  await expectInFirstView(page.getByTestId(TESTID.testbed.statusBar.root));

  // Far below: the last folded region's head needs a scroll.
  await expect(
    expectInFirstView(page.getByTestId(TESTID.testbed.collapsible('cores'))),
  ).rejects.toThrow();
  // Inside a folded region: hidden.
  await expect(
    expectInFirstView(
      page
        .getByTestId(TESTID.testbed.collapsible('connection'))
        .getByTestId(TESTID.testbed.connection.root),
    ),
  ).rejects.toThrow();
  // Covered by another element.
  await page.evaluate(() => {
    const cover = document.createElement('div');
    cover.style.cssText = 'position:fixed;inset:0;z-index:9999;background:transparent';
    document.body.append(cover);
  });
  await expect(
    expectInFirstView(page.getByTestId(TESTID.testbed.statusBar.root)),
  ).rejects.toThrow();
});

test('withLease holds the lease around its function; runScene names an unknown scene', async ({
  page,
}) => {
  await atWidth(page, 1440);
  const html = page.locator('html');
  const seen = await withLease(async () => {
    await expect(html).toHaveAttribute('data-lease', 'agent');
    return 'inside';
  });
  expect(seen).toBe('inside');
  await expect(html).not.toHaveAttribute('data-lease', 'agent');

  await expect(runScene('no-such-scene')).rejects.toThrow("no scene 'no-such-scene'");
});

/**
 * Contract 4b's check catches a control that ignores the lease
 * (docs/spec.md §11 M19): `?variant=unsafe-button` draws a plain Button that
 * PATCHes the config.
 */
import { collectLockViolations } from '../../contract/lock-violations';
import { takeLease } from '../../helpers';
import { expect, test } from '../../support/fixtures';

test('the unsafe button is reported: one PATCH while the lease is held', async ({
  page,
  adapter,
}) => {
  await page.goto('/?variant=unsafe-button');
  await expect(page.locator('html')).toHaveAttribute('data-layout', 'alt');
  await expect(page.getByTestId('alt.unsafe-button')).toBeVisible();
  const lease = await takeLease();
  await expect(page.locator('html')).toHaveAttribute('data-lease', 'agent');
  const violations = await collectLockViolations(page, adapter);
  expect(violations).toEqual([expect.stringMatching(/^PATCH \/testbed\/api\/cores\/.+\/config$/)]);
  await lease.release();
});

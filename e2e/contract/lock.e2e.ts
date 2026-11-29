/**
 * UI contracts 4, 4b and 5 (docs/spec.md §11 M19): the lease on any layout.
 */
import type { Page } from '@playwright/test';

import { TESTID } from '../../src/client/testing/testids';
import { api, gateLiveUpdates, manifestCores, takeLease } from '../helpers';
import type { LayoutAdapter } from '../layout/types';
import { expect, test } from '../support/fixtures';
import { allAreas } from './areas';
import { collectLockViolations } from './lock-violations';

/** The cores whose config area has the JSON editor (a core's own form is not driven here). */
async function jsonEditorCores(page: Page, adapter: LayoutAdapter): Promise<string[]> {
  const found: string[] = [];
  for (const core of await manifestCores()) {
    const area = await adapter.reveal(page, { area: 'config', core: core.id });
    if ((await area.getByTestId(TESTID.testbed.configEditor.root(core.id)).count()) > 0) {
      found.push(core.id);
    }
  }
  return found;
}

test('4. under a lease every operating control is aria-disabled; edits survive; after release "keep mine" saves', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const cores = await jsonEditorCores(page, adapter);
  const mine = new Map<string, string>();
  for (const core of cores) {
    const area = await adapter.reveal(page, { area: 'config', core });
    const editor = area.getByTestId(TESTID.testbed.configEditor.root(core));
    await expect(editor).toHaveValue(/"eventLevel"/);
    const text = JSON.stringify(
      { ...(JSON.parse(await editor.inputValue()) as object), eventLevel: 'debug' },
      null,
      2,
    );
    await editor.fill(text);
    mine.set(core, text);
  }

  const lease = await takeLease();
  await expect(page.locator('html')).toHaveAttribute('data-lease', 'agent');
  await expect(page.getByTestId(TESTID.testbed.leaseBanner)).toContainText('agent is in control');
  let controls = 0;
  for (const target of await allAreas()) {
    const area = await adapter.reveal(page, target);
    const operating = area.locator('[data-operate]:not([data-operate="unlocked"]):visible');
    // All of the area's controls read at once, retried until none is left
    // enabled: going through them one by one by index breaks when the area
    // re-renders between the count and the look (a control comes or goes).
    let seen = 0;
    await expect
      .poll(
        async () => {
          const states = await operating.evaluateAll((elements) =>
            elements.map((element) => ({
              disabled: element.getAttribute('aria-disabled') === 'true',
              name:
                element.getAttribute('data-testid') ??
                element.textContent?.trim() ??
                element.tagName,
            })),
          );
          seen = states.length;
          return states.filter((state) => !state.disabled).map((state) => state.name);
        },
        `every operating control in ${JSON.stringify(target)} is aria-disabled under the lease`,
      )
      .toEqual([]);
    controls += seen;
  }
  expect(controls).toBeGreaterThan(0);

  for (const core of cores) {
    const area = await adapter.reveal(page, { area: 'config', core });
    const editor = area.getByTestId(TESTID.testbed.configEditor.root(core));
    await expect(area.getByTestId(TESTID.testbed.editor.lockedNotice)).toBeVisible();
    await expect(editor).toHaveValue(mine.get(core) ?? '');
    await expect(editor).toHaveJSProperty('readOnly', true);
    // The holder changes the server value meanwhile.
    await api('PATCH', `/cores/${core}/config`, {
      actor: 'agent',
      lease: lease.leaseId,
      body: { eventLevel: 'debug' },
    });
  }
  await lease.release();
  await expect(page.locator('html')).toHaveAttribute('data-lease', 'none');

  for (const core of cores) {
    const area = await adapter.reveal(page, { area: 'config', core });
    const changed = area.getByTestId(TESTID.testbed.editor.serverChanged);
    await expect(changed).toBeVisible();
    await changed.getByTestId(TESTID.testbed.editor.keep).click();
    const editor = area.getByTestId(TESTID.testbed.configEditor.root(core));
    await expect(editor).toHaveValue(mine.get(core) ?? '');
    await area.getByTestId(TESTID.testbed.configEditor.save(core)).click();
    await expect(area.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  }
});

test('4b. under a lease, pressing everything on the page sends no operation', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const lease = await takeLease();
  await expect(page.locator('html')).toHaveAttribute('data-lease', 'agent');
  expect(await collectLockViolations(page, adapter)).toEqual([]);
  await lease.release();
});

test('5. a save the lease beat to the server: 423, the notice, the input kept', async ({
  page,
  adapter,
}) => {
  const gate = await gateLiveUpdates(page);
  await adapter.open(page);
  const cores = await jsonEditorCores(page, adapter);
  test.skip(cores.length === 0, '(skipped: no core with the JSON config editor)');
  const core = cores[0] ?? '';
  const area = await adapter.reveal(page, { area: 'config', core });
  const editor = area.getByTestId(TESTID.testbed.configEditor.root(core));
  await expect(editor).toHaveValue(/"eventLevel"/);
  const mine = JSON.stringify(
    { ...(JSON.parse(await editor.inputValue()) as object), eventLevel: 'debug' },
    null,
    2,
  );
  await editor.fill(mine);

  // The lease is taken but the page has not heard yet when the save goes out.
  gate.hold();
  const lease = await takeLease();
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/testbed/api/cores/${core}/config`) &&
      response.request().method() === 'PATCH',
  );
  await area.getByTestId(TESTID.testbed.configEditor.save(core)).click();
  expect((await saved).status()).toBe(423);
  await expect(area.getByTestId(TESTID.testbed.editor.lockedNotice)).toBeVisible();
  await expect(editor).toHaveValue(mine);
  await expect(editor).toHaveJSProperty('readOnly', true);
  gate.flush();
  await lease.release();
});

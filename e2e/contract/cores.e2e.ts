/**
 * UI contracts 6, 7 and 9 (docs/spec.md §11 M19): each core's actions, fault
 * rules and operations, as far as the manifest says the core has them.
 */
import { TESTID } from '../../src/client/testing/testids';
import { api, manifestCores, takeLease } from '../helpers';
import { expect, test } from '../support/fixtures';

test('6. every UI action is reachable: a read-only one runs under a lease, a mutating one without', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const actions = (await manifestCores()).flatMap((core) =>
    core.actions
      .filter((action) => action.surfaces.includes('ui'))
      .map((action) => ({ core: core.id, ...action })),
  );
  test.skip(actions.length === 0, '(skipped: no core shows an action in the UI)');
  for (const action of actions) {
    const area = await adapter.reveal(page, {
      area: 'action',
      core: action.core,
      action: action.name,
    });
    const open = area.getByTestId(TESTID.testbed.action.root(action.core, action.name));
    if ((await open.getAttribute('aria-expanded')) !== 'true') await open.click();
    const lease = action.mutating ? undefined : await takeLease();
    if (lease) await expect(page.locator('html')).toHaveAttribute('data-lease', 'agent');
    await area.getByTestId(TESTID.testbed.action.run(action.core, action.name)).click();
    // The output, or the validation sentence for an empty form.
    await expect(
      area.getByTestId(TESTID.testbed.action.result(action.core, action.name)),
    ).not.toBeEmpty();
    await lease?.release();
  }
});

test('7. a fault rule added and saved in the faults area is in the config; then removed', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const cores = (await manifestCores()).filter((core) => core.faults.length > 0);
  test.skip(cores.length === 0, '(skipped: no core declares fault kinds)');
  for (const core of cores) {
    const area = await adapter.reveal(page, { area: 'faults', core: core.id });
    await area.getByTestId(TESTID.testbed.faults.add(core.id)).click();
    const effect = core.faults.find((kind) => kind !== 'delay');
    if (effect === undefined) {
      await area.getByTestId(TESTID.testbed.faults.cell(core.id, 0, 'delayMs')).fill('10');
    } else {
      await area.getByTestId(TESTID.testbed.faults.cell(core.id, 0, 'effect')).selectOption(effect);
      if (effect === 'error') {
        await area.getByTestId(TESTID.testbed.faults.cell(core.id, 0, 'error')).fill('contract');
      }
    }
    await area.getByTestId(TESTID.testbed.faults.save(core.id)).click();
    await expect(area.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    const saved = await api<{ faults: unknown[] }>('GET', `/cores/${core.id}/config`);
    expect(saved.body.faults).toHaveLength(1);

    await area.getByTestId(TESTID.testbed.faults.remove(core.id, 0)).click();
    await area.getByTestId(TESTID.testbed.faults.save(core.id)).click();
    await expect
      .poll(
        async () =>
          (await api<{ faults: unknown[] }>('GET', `/cores/${core.id}/config`)).body.faults,
      )
      .toEqual([]);
  }
});

test('9a. start and stop are enabled only when they would do something', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  // A worker core whose slots wait for workers cannot run from here.
  const cores = (await manifestCores()).filter((core) => core.state === 'running');
  test.skip(cores.length === 0, '(skipped: no running core)');
  for (const core of cores) {
    const area = await adapter.reveal(page, { area: 'core', core: core.id });
    const start = area.getByTestId(TESTID.testbed.coreOp.start(core.id));
    const stop = area.getByTestId(TESTID.testbed.coreOp.stop(core.id));
    const reset = area.getByTestId(TESTID.testbed.coreOp.reset(core.id));
    await expect(start).toBeDisabled();
    await expect(stop).toBeEnabled();
    // Stop is the dangerous one only while it would do something.
    await expect(stop).toHaveClass(/btn--danger/);
    await expect(reset).toBeEnabled();
    await stop.click();
    await expect(page.getByTestId(TESTID.testbed.statusBar.core(core.id))).toHaveAttribute(
      'data-state',
      'stopped',
    );
    await expect(stop).toBeDisabled();
    await expect(stop).not.toHaveClass(/btn--danger/);
    await expect(start).toBeEnabled();
    await expect(reset).toBeEnabled();
    await start.click();
    await expect(page.getByTestId(TESTID.testbed.statusBar.core(core.id))).toHaveAttribute(
      'data-state',
      'running',
    );
    await expect(start).toBeDisabled();
  }
});

test('9b. a config the server refuses, or that is not JSON, reads as a sentence that names the field', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  let tried = 0;
  for (const core of await manifestCores()) {
    const area = await adapter.reveal(page, { area: 'config', core: core.id });
    const editor = area.getByTestId(TESTID.testbed.configEditor.root(core.id));
    if ((await editor.count()) === 0) continue;
    tried += 1;
    await expect(editor).toHaveValue(/"eventLevel"/);
    const errors = area.getByTestId(TESTID.testbed.configEditor.errors(core.id));
    await editor.fill(
      JSON.stringify(
        { ...(JSON.parse(await editor.inputValue()) as object), eventLevel: 'loud' },
        null,
        2,
      ),
    );
    await area.getByTestId(TESTID.testbed.configEditor.save(core.id)).click();
    await expect(errors).toHaveText(/^eventLevel: /);
    await editor.fill('{\n  eventLevel: 1\n}');
    await area.getByTestId(TESTID.testbed.configEditor.save(core.id)).click();
    await expect(errors).toHaveText('Not valid JSON near line 2, column 3.');
  }
  test.skip(tried === 0, '(skipped: no core with the JSON config editor)');
});

test('9d. a worker core with no worker yet: its config area says so instead of an editor', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const waiting = (await manifestCores()).filter(
    (core) => core.transport === 'worker' && Object.keys(core.configSchema).length === 0,
  );
  test.skip(waiting.length === 0, '(skipped: no worker core waiting for its first worker)');
  for (const core of waiting) {
    const area = await adapter.reveal(page, { area: 'config', core: core.id });
    await expect(
      area.getByTestId(TESTID.testbed.configEditor.waitingForWorker(core.id)),
    ).toHaveText(/No worker has connected yet/);
    await expect(area.getByTestId(TESTID.testbed.configEditor.root(core.id))).toHaveCount(0);
  }
});

test.describe('away from UTC', () => {
  // Server sentences say UTC times; the page must show the browser's own clock.
  test.use({ timezoneId: 'Asia/Seoul' });

  test('9c. a control-plane error uses the names on screen and local time', async ({
    page,
    adapter,
  }) => {
    await adapter.open(page);
    const opened = await api<{ startedAt: string }>('POST', '/runs', { body: { label: 'other' } });
    expect(opened.status).toBe(201);
    const runs = await adapter.reveal(page, { area: 'runs' });
    await runs.getByTestId(TESTID.testbed.runs.label).fill('mine');
    await runs.getByTestId(TESTID.testbed.runs.start).click();
    const time = await page.evaluate((ts) => {
      const date = new Date(ts);
      return [date.getHours(), date.getMinutes(), date.getSeconds()]
        .map((part) => String(part).padStart(2, '0'))
        .join(':');
    }, opened.body.startedAt);
    await expect(runs.getByRole('alert').filter({ hasText: "Run 'other'" })).toHaveText(
      `Run 'other' is already open (opened by human at ${time}). To close it and start a new one, tick “End the open Run first” and start again.`,
    );
  });
});

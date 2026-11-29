/**
 * UI contracts 0–3 and 10 (docs/spec.md §11 M19): what every layout must
 * show, found through the layout's adapter. Data comes from the common means
 * only (REST Runs, checks, config); per-core checks follow the manifest.
 */
import { TESTID } from '../../src/client/testing/testids';
import { api, manifestCores } from '../helpers';
import { expect, test } from '../support/fixtures';

test('0. the layout on screen is the one the adapter is for', async ({ page, adapter }) => {
  await adapter.open(page);
  await expect(page.locator('html')).toHaveAttribute('data-layout', adapter.id);
});

test('1. the status bar shows every core; the connection area the MCP URL and the data-plane addresses', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const { body } = await api<{
    cores: { id: string; state: string; endpoints: { name: string; url: string }[] }[];
  }>('GET', '/status');
  for (const core of body.cores) {
    await expect(page.getByTestId(TESTID.testbed.statusBar.core(core.id))).toHaveAttribute(
      'data-state',
      core.state,
    );
  }
  const connection = await adapter.reveal(page, { area: 'connection' });
  await expect(connection.getByTestId(TESTID.testbed.connection.mcpUrl)).toHaveText(
    /\/testbed\/mcp$/,
  );
  for (const core of body.cores) {
    for (const endpoint of core.endpoints) {
      await expect(
        connection.getByTestId(TESTID.testbed.connection.endpoint(core.id, endpoint.name)),
      ).toHaveText(endpoint.url);
    }
  }
});

test('2. a Run and a check from REST show in the events area; picked, the detail shows the payload; fast typing keeps every character', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  expect((await api('POST', '/runs', { body: { label: 'contract-2' } })).status).toBe(201);
  const checked = await api('POST', '/check', {
    body: { filter: { kind: 'testbed.run.started' }, expect: { count: '==1' }, label: 'c2' },
  });
  expect(checked.status).toBe(200);
  const events = await adapter.reveal(page, { area: 'events' });
  await expect(events.getByRole('listitem').filter({ hasText: 'testbed.run.started' })).toHaveCount(
    1,
  );
  const check = events.getByRole('listitem').filter({ hasText: 'testbed.check.evaluated' });
  await expect(check).toHaveCount(1);
  await check.click();
  const detail = await adapter.reveal(page, { area: 'detail' });
  await expect(detail.getByTestId(TESTID.testbed.detail.payload)).toContainText('"c2"');

  const again = await adapter.reveal(page, { area: 'events' });
  const kind = again.getByLabel('Kind prefix');
  await kind.pressSequentially('testbed.check.evaluated');
  await expect(kind).toHaveValue('testbed.check.evaluated');
  await expect(again.getByRole('listitem')).toHaveCount(1);
});

test('3. a Run started and ended in the runs area shows on the status bar; the past Run is summarized', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const runs = await adapter.reveal(page, { area: 'runs' });
  const label = runs.getByTestId(TESTID.testbed.runs.label);
  const endActive = runs.getByTestId(TESTID.testbed.runs.endActive);
  await expect(endActive).toHaveCount(0);
  await label.fill('contract-3');
  await runs.getByTestId(TESTID.testbed.runs.start).click();
  await expect(page.getByTestId(TESTID.testbed.statusBar.run)).toContainText('Run contract-3');
  // The form is cleared; "end the open Run" appears now that one is open, unticked.
  await expect(label).toHaveValue('');
  await expect(endActive).not.toBeChecked();
  await runs.getByTestId(TESTID.testbed.runs.end).click();
  await expect(page.getByTestId(TESTID.testbed.statusBar.run)).toHaveText('No open Run');
  await expect(endActive).toHaveCount(0);

  const past = runs.getByRole('button', { name: /^contract-3 run-/ });
  if (
    (await runs.getByTestId(TESTID.testbed.runs.summary).count()) > 0 ||
    (await past.count()) > 0
  ) {
    await past.click();
    await expect(runs.getByTestId(TESTID.testbed.runs.summary)).toContainText('contract-3');
  } else {
    // A compact Runs panel has no past Runs: the end shows in the events area.
    const events = await adapter.reveal(page, { area: 'events' });
    await events.getByLabel('Run', { exact: true }).selectOption('all');
    // The start names the label and the Run id; the end names the same id.
    const started = events
      .getByRole('listitem')
      .filter({ hasText: 'testbed.run.started' })
      .filter({ hasText: "'contract-3'" });
    await expect(started).toHaveCount(1);
    const runId = /run (run-\S+) 'contract-3'/.exec(await started.innerText())?.[1];
    expect(runId).toBeDefined();
    await expect(
      events.getByRole('listitem').filter({ hasText: `run ${runId ?? ''} ended` }),
    ).toHaveCount(1);
  }
});

test('10. a core value that changes without an event follows on screen within 1.5 s', async ({
  page,
  adapter,
}) => {
  // Which core has one: its counters move between two reads (nothing drives the cores here).
  const read = async () =>
    (await api<{ cores: { id: string; counters: Record<string, number> }[] }>('GET', '/status'))
      .body.cores;
  const before = await read();
  await page.waitForTimeout(1200);
  const after = await read();
  let moving: { core: string; key: string } | undefined;
  for (const core of await manifestCores()) {
    const was = before.find((entry) => entry.id === core.id)?.counters ?? {};
    const now = after.find((entry) => entry.id === core.id)?.counters ?? {};
    const key = Object.keys(now).find((name) => now[name] !== was[name]);
    if (key !== undefined) moving = { core: core.id, key };
  }
  test.skip(
    moving === undefined,
    '(skipped: no core here has a value that changes without events)',
  );
  if (moving === undefined) return;

  await adapter.open(page);
  const area = await adapter.reveal(page, { area: 'core', core: moving.core });
  const value = area
    .getByTestId(TESTID.testbed.coreCardCounters(moving.core))
    .locator(`[data-key="${moving.key}"] dd`);
  await expect(value).toHaveText(/\S/);
  const first = (await value.textContent()) ?? '';
  await expect(value).not.toHaveText(first, { timeout: 1500 });
});

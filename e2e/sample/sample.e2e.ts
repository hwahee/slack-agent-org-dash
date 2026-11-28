/**
 * The sample core on the dashboard (docs/spec.md §11 M19): TCP echo into the
 * log and the detail panel, broadcast, a disconnect fault, the core's own
 * validation and error sentences. Found through the layout's adapter; the
 * whole file skips where the sample core is not registered.
 */
import { TESTID } from '../../src/client/testing/testids';
import { api, echoPort, hasCore, NO_SAMPLE_CORE, tcp } from '../helpers';
import { expect, test } from '../support/fixtures';

test.beforeEach(async () => {
  test.skip(!(await hasCore('sample')), NO_SAMPLE_CORE);
});

test('the connection area gives the TCP address the core listens on', async ({ page, adapter }) => {
  await adapter.open(page);
  const connection = await adapter.reveal(page, { area: 'connection' });
  await expect(
    connection.getByTestId(TESTID.testbed.connection.endpoint('sample', 'echo')),
  ).toHaveText(`tcp://127.0.0.1:${await echoPort()}`);
});

test('TCP data shows up in the log, and its payload in the detail panel; columns are named, an empty filter says so', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const client = await tcp();
  client.send('hello');
  await client.received('hello');

  const events = await adapter.reveal(page, { area: 'events' });
  await events.getByRole('listitem').filter({ hasText: 'sample.data.echoed' }).last().click();
  const detail = await adapter.reveal(page, { area: 'detail' });
  const payload = detail.getByTestId(TESTID.testbed.detail.payload);
  await expect(payload.locator('.tb-json__line[data-path="payload.bytes"]')).toContainText('5');
  await expect(payload).toContainText('"hello"');

  const log = await adapter.reveal(page, { area: 'events' });
  await expect(log.locator('.tb-log__head')).toContainText('Summary');
  await log.getByLabel('Search summary').pressSequentially('nothing like this');
  await expect(log.getByTestId(TESTID.testbed.eventLog.empty)).toHaveText(
    'No events match the filters.',
  );
});

test('a Run with TCP data in it: the past Run counts the echo', async ({ page, adapter }) => {
  await adapter.open(page);
  const runs = await adapter.reveal(page, { area: 'runs' });
  await runs.getByTestId(TESTID.testbed.runs.label).fill('sample-run');
  await runs.getByTestId(TESTID.testbed.runs.start).click();
  await expect(page.getByTestId(TESTID.testbed.statusBar.run)).toContainText('Run sample-run');
  const client = await tcp();
  client.send('hello');
  await client.received('hello');
  await runs.getByTestId(TESTID.testbed.runs.end).click();
  await expect(page.getByTestId(TESTID.testbed.statusBar.run)).toHaveText('No open Run');
  const { body } = await api<{
    runs: { runId: string; label: string; summary?: { byKind: Record<string, number> } }[];
  }>('GET', '/runs');
  expect(
    body.runs.find((run) => run.label === 'sample-run')?.summary?.byKind['sample.data.echoed'],
  ).toBe(1);
  const past = runs.getByRole('button', { name: /^sample-run run-/ });
  if ((await past.count()) > 0) {
    await past.click();
    await expect(
      runs
        .getByTestId(TESTID.testbed.runs.summary)
        .getByRole('row', { name: 'sample.data.echoed 1' }),
    ).toBeVisible();
  }
});

test('broadcast "hi" reaches the TCP client and shows { sent: 1 }', async ({ page, adapter }) => {
  await adapter.open(page);
  const client = await tcp();
  const core = await adapter.reveal(page, { area: 'core', core: 'sample' });
  await expect(core).toContainText(/connectionsOpen\s*1/);
  const action = await adapter.reveal(page, {
    area: 'action',
    core: 'sample',
    action: 'broadcast',
  });
  await action.getByTestId(TESTID.testbed.action.root('sample', 'broadcast')).click();
  await action.getByLabel('text', { exact: true }).fill('hi');
  await action.getByTestId(TESTID.testbed.action.run('sample', 'broadcast')).click();
  await client.received('hi');
  await expect(
    action.getByTestId(TESTID.testbed.action.result('sample', 'broadcast')),
  ).toContainText('"sent": 1');
});

test('a disconnect rule closes the connection, and the log shows testbed.fault.injected', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const faults = await adapter.reveal(page, { area: 'faults', core: 'sample' });
  await faults.getByTestId(TESTID.testbed.faults.add('sample')).click();
  await faults
    .getByTestId(TESTID.testbed.faults.cell('sample', 0, 'effect'))
    .selectOption('disconnect');
  await faults.getByTestId(TESTID.testbed.faults.save('sample')).click();
  await expect(faults.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

  const client = await tcp();
  client.send('hello');
  await client.closed();
  const events = await adapter.reveal(page, { area: 'events' });
  await expect(
    events.getByRole('listitem').filter({ hasText: 'testbed.fault.injected' }).last(),
  ).toBeVisible();
});

test("the sample core's own validation sentences: config field, action input, fault cells", async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const config = await adapter.reveal(page, { area: 'config', core: 'sample' });
  const editor = config.getByTestId(TESTID.testbed.configEditor.root('sample'));
  await expect(editor).toHaveValue(/"maxConnections"/);
  await editor.fill(
    JSON.stringify(
      { ...(JSON.parse(await editor.inputValue()) as object), maxConnections: 0 },
      null,
      2,
    ),
  );
  await config.getByTestId(TESTID.testbed.configEditor.save('sample')).click();
  await expect(config.getByTestId(TESTID.testbed.configEditor.errors('sample'))).toHaveText(
    'maxConnections: Must be at least 1',
  );

  const action = await adapter.reveal(page, {
    area: 'action',
    core: 'sample',
    action: 'broadcast',
  });
  await action.getByTestId(TESTID.testbed.action.root('sample', 'broadcast')).click();
  await action.getByTestId(TESTID.testbed.action.run('sample', 'broadcast')).click();
  await expect(action.getByTestId(TESTID.testbed.action.result('sample', 'broadcast'))).toHaveText(
    'text: Must not be empty',
  );
  await expect(action.getByLabel('text', { exact: true })).toHaveAccessibleDescription(
    'Must not be empty',
  );

  const faults = await adapter.reveal(page, { area: 'faults', core: 'sample' });
  await faults.getByTestId(TESTID.testbed.faults.add('sample')).click();
  await faults.getByTestId(TESTID.testbed.faults.cell('sample', 0, 'times')).fill('0');
  await faults.getByTestId(TESTID.testbed.faults.save('sample')).click();
  await expect(faults.getByText('Pick an effect or set a delay')).toBeVisible();
  await expect(faults.getByText('Must be a whole number of at least 1')).toBeVisible();
});

test('an action on a stopped core says to press Start, in the names on screen', async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const core = await adapter.reveal(page, { area: 'core', core: 'sample' });
  await core.getByTestId(TESTID.testbed.coreOp.stop('sample')).click();
  await expect(page.getByRole('img', { name: 'sample: stopped' })).toBeVisible();
  const action = await adapter.reveal(page, {
    area: 'action',
    core: 'sample',
    action: 'broadcast',
  });
  await action.getByTestId(TESTID.testbed.action.root('sample', 'broadcast')).click();
  await action.getByLabel('text', { exact: true }).fill('hi');
  await action.getByTestId(TESTID.testbed.action.run('sample', 'broadcast')).click();
  await expect(action.getByTestId(TESTID.testbed.action.result('sample', 'broadcast'))).toHaveText(
    'Core sample is stopped, not running. Press “Start” on its card, then try again.',
  );
});

/**
 * Remote workers on the dashboard (docs/spec.md §11 M23): the `worker`
 * instance (`TESTBED_UI_WORKER_URL`, a worker core `fake-remote` with two
 * slots) and two fake workers (the fake core run with `--worker`, no Python).
 */
import { spawn, type ChildProcess } from 'node:child_process';

import { expect, test } from '@playwright/test';

import { TESTID } from '../../src/client/testing/testids';

const URL_ = process.env.TESTBED_UI_WORKER_URL;
const CORE = 'fake-remote';
const running: ChildProcess[] = [];
/** The fake external core, run as a worker (from the repository root, Playwright's working directory). */
const FAKE_CORE = ['src', 'server', 'testbed', 'external', 'fake-core.ts'].join('/');

test.afterEach(() => {
  for (const child of running.splice(0)) child.kill('SIGKILL');
});

/** A fake worker for `slot`, named `name`; it stays until killed. */
function worker(slot: string, name: string): ChildProcess {
  const url = `${(URL_ ?? '').replace(/^http/, 'ws')}/testbed/workers`;
  const child = spawn('bun', [FAKE_CORE, '--worker', url], {
    env: {
      PATH: process.env.PATH ?? '',
      FAKE_WORKER_CORE: CORE,
      FAKE_WORKER_REPLICA: slot,
      FAKE_WORKER_NAME: name,
    },
    stdio: 'ignore',
  });
  running.push(child);
  return child;
}

test('remote workers: the slots show their worker; one goes and comes back; the worker address; stats by replica', async ({
  page,
  context,
}) => {
  test.skip(URL_ === undefined, 'TESTBED_UI_WORKER_URL is not set (bun run test:ui sets it)');
  test.setTimeout(60_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(URL_ ?? '/');

  const table = page.getByTestId(TESTID.testbed.coreCardReplicas(CORE));
  await expect(table).toHaveAttribute('data-transport', 'worker');
  await expect(table.locator('caption')).toContainText('Remote workers');
  const cell = (slot: string) => page.getByTestId(TESTID.testbed.coreCardReplicaWorker(CORE, slot));
  const row = (slot: string) => page.getByTestId(TESTID.testbed.coreCardReplica(CORE, slot));
  // No worker yet: both slots wait, and say for how long.
  await expect(cell('r0')).toContainText('Waiting for a worker');
  await expect(cell('r1')).toContainText(/Waiting for a worker · \d\d:\d\d/);

  worker('r0', 'worker-a');
  const second = worker('r1', 'worker-b');
  await expect(row('r0')).toHaveAttribute('data-state', 'running', { timeout: 15_000 });
  await expect(row('r1')).toHaveAttribute('data-state', 'running', { timeout: 15_000 });
  await expect(cell('r0')).toHaveAttribute('data-worker', 'worker-a');
  await expect(cell('r1')).toHaveAttribute('data-worker', 'worker-b');
  await expect(cell('r1')).toContainText('@fake-host');

  // worker-b goes away: r1 is disconnected and waits; the same worker comes back.
  second.kill('SIGKILL');
  await expect(row('r1')).toHaveAttribute('data-state', 'error');
  await expect(row('r1')).toContainText('disconnected');
  await expect(cell('r1')).toContainText('Waiting for a worker');
  worker('r1', 'worker-b');
  await expect(row('r1')).toHaveAttribute('data-state', 'running', { timeout: 15_000 });
  await expect(cell('r1')).toHaveAttribute('data-worker', 'worker-b');

  // Where workers connect, and the command (no token on this instance).
  const address = `${(URL_ ?? '').replace(/^http/, 'ws')}/testbed/workers`;
  await expect(page.getByTestId(TESTID.testbed.connection.workerUrl)).toHaveText(address);
  await page.getByTestId(TESTID.testbed.connection.copyWorkerCommand).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(
    `python3 -m testbed_core.worker <core-file.py> --url ${address} --core ${CORE}`,
  );

  // Events from both slots: the stats tab splits them per replica.
  const emitted = await fetch(`${URL_ ?? ''}/testbed/api/cores/${CORE}/actions/emit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  expect(emitted.status).toBe(200);
  await page.getByTestId(TESTID.testbed.tabs.tab('stats')).click();
  const toggle = page.getByTestId(TESTID.testbed.stats.byReplica);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  for (const slot of ['r0', 'r1']) {
    const stats = page.getByTestId(`${TESTID.testbed.stats.byReplica}.${CORE}.${slot}`);
    await expect(stats.locator('caption')).toContainText(`Replica ${CORE} ${slot}`);
    await expect(stats.getByRole('row', { name: /fake-remote\.thing\.happened 1/ })).toBeVisible();
  }
});

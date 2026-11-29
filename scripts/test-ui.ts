/**
 * `bun run test:ui` — the Playwright UI tests (docs/testbed/verification.md §5).
 *
 * Boots this repo's server on a free port the same way the MCP smoke does
 * (`TESTBED_RUN_STORE=memory`, every core port at 0) with the testbed's own
 * preparation (`e2e/testbed.ts`: env and `prepare()`), runs `playwright test`
 * against it with any arguments given here, then stops the server. The common
 * runtime's variant instances (the Python one) do not get that preparation.
 *
 * Test 9 needs the Python example core: with `python3` (3.11+) a variant
 * instance runs it alone on the default layout (`FIXTURE_CORES=none`,
 * `TESTBED_EXAMPLE_CORES=py-echo PY_ECHO_REPLICAS=2`) and its address goes in
 * `TESTBED_UI_PY_URL`. Without it the test is skipped,
 * or fails when `TESTBED_REQUIRE_PYTHON=1` (`TESTBED_UI_PYTHON_MISSING` says why).
 *
 *   bun run test:ui                 # all tests
 *   bun run test:ui -g "lease"      # by title
 */
import { startSetupTestbed } from '../e2e/support/testbed-setup';
import { setup } from '../e2e/testbed';
import { missingPython } from '../examples/python-core/python-check';
import {
  startLocalTestbed,
  StartError,
  type LocalTestbed,
} from '../src/server/testbed/smoke/server';

const running: LocalTestbed[] = [];

/** A variant server (`e2e/fixtures/server.ts`): another layout or core list. */
async function startVariant(env: Record<string, string>): Promise<LocalTestbed> {
  try {
    const testbed = await startLocalTestbed({ entry: 'e2e/fixtures/server.ts', env });
    running.push(testbed);
    return testbed;
  } catch (error) {
    console.error(error instanceof StartError ? error.message : String(error));
    for (const instance of running) await instance.stop();
    process.exit(2);
  }
}

/** The testbed's own instance: this repository's cores and layout, with `e2e/testbed.ts`. */
async function start(): Promise<LocalTestbed> {
  try {
    const testbed = await startSetupTestbed(setup);
    running.push(testbed);
    return testbed;
  } catch (error) {
    console.error(error instanceof StartError ? error.message : String(error));
    for (const instance of running) await instance.stop();
    process.exit(2);
  }
}

const testbed = await start();
// The common runtime's own instances (docs/testbed/verification.md §5).
const alt = await startVariant({ FIXTURE_LAYOUT: 'alt', FIXTURE_CORES: 'sample' });
const observer = await startVariant({
  FIXTURE_LAYOUT: 'default',
  FIXTURE_CORES: 'observer',
  OBSERVER_TICK_MS: '300',
});
const observerAlt = await startVariant({
  FIXTURE_LAYOUT: 'alt',
  FIXTURE_CORES: 'observer',
  OBSERVER_TICK_MS: '300',
});
// Remote workers (fake ones, no Python): one instance for the worker test,
// one whose worker core never gets a worker for the contract tests.
const worker = await startVariant({
  FIXTURE_LAYOUT: 'default',
  FIXTURE_CORES: 'worker',
  FAKE_REMOTE_REPLICAS: '2',
});
const workerIdle = await startVariant({
  FIXTURE_LAYOUT: 'default',
  FIXTURE_CORES: 'worker',
  FAKE_REMOTE_REPLICAS: '2',
});
// The Python example core alone, on the default layout (not the testbed's cores or layout).
const missing = missingPython();
const python =
  missing === undefined
    ? await startVariant({
        FIXTURE_LAYOUT: 'default',
        FIXTURE_CORES: 'none',
        TESTBED_EXAMPLE_CORES: 'py-echo',
        PY_ECHO_REPLICAS: '2',
      })
    : undefined;

// An empty project (e2e/scenes/ before a testbed writes scenes) is not a failure.
const child = Bun.spawn(
  ['bunx', 'playwright', 'test', '--pass-with-no-tests', ...Bun.argv.slice(2)],
  {
    env: {
      ...process.env,
      TESTBED_UI_URL: testbed.url,
      TESTBED_UI_ALT_URL: alt.url,
      TESTBED_UI_OBSERVER_URL: observer.url,
      TESTBED_UI_OBSERVER_ALT_URL: observerAlt.url,
      TESTBED_UI_WORKER_URL: worker.url,
      TESTBED_UI_WORKER_IDLE_URL: workerIdle.url,
      ...(python === undefined ? {} : { TESTBED_UI_PY_URL: python.url }),
      ...(missing === undefined ? {} : { TESTBED_UI_PYTHON_MISSING: missing }),
    },
    stdout: 'inherit',
    stderr: 'inherit',
  },
);
const code = await child.exited;
for (const instance of running) await instance.stop();
process.exit(code);

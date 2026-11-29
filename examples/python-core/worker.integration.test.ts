/**
 * `py-echo-remote` with the Python worker runner (docs/spec.md §11 M22):
 * `TESTBED_EXAMPLE_CORES=py-echo-remote PY_ECHO_REMOTE_REPLICAS=2` and two
 * `python3 -m testbed_core.worker echo_core.py …` processes; and the same
 * Run seed giving stdio `py-echo` and worker `py-echo-remote` the same faults.
 */
import { afterEach, expect, test } from 'bun:test';

import type { TestbedEvent } from '@shared/testbed/events';

import { startTestServer, TcpClient } from '../../src/server/testbed/testing';
import { describePython } from './python';

const human = { actor: 'human' as const };
const DIR = import.meta.dir;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(check: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

async function boot(env: Record<string, string>) {
  const testbed = await startTestServer({ env });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await testbed.stop();
  };
  cleanups.push(stop);
  const { runtime, plane, base } = testbed;
  const url = `${base.replace(/^http/, 'ws')}/testbed/workers`;
  const events = (kind: string): TestbedEvent[] =>
    runtime.bus.buffered().filter((event) => event.kind === kind);

  /** `python3 -m testbed_core.worker echo_core.py --url … --core py-echo-remote …` */
  function worker(args: string[] = []) {
    const child = Bun.spawn(
      [
        'python3',
        '-m',
        'testbed_core.worker',
        'echo_core.py',
        '--url',
        url,
        '--core',
        'py-echo-remote',
        ...args,
      ],
      {
        cwd: DIR,
        env: {
          PATH: process.env.PATH ?? '',
          PY_ECHO_REMOTE_PORT: '0',
          PY_ECHO_REMOTE_BIND_HOST: '127.0.0.1',
          PY_ECHO_REMOTE_PUBLIC_HOST: '127.0.0.1',
        },
        stdout: 'ignore',
        stderr: 'pipe',
      },
    );
    cleanups.push(() => {
      child.kill('SIGKILL');
    });
    return child;
  }

  /** A TCP client and `read(n)`: the next `n` bytes as text. */
  async function connect(endpoint: string) {
    const client = await TcpClient.connect(endpoint);
    cleanups.push(() => client.close());
    let at = 0;
    const read = async (n: number): Promise<string> => {
      const all = await client.receive(at + n);
      const text = Buffer.from(all.subarray(at, at + n)).toString('utf8');
      at += n;
      return text;
    };
    return { send: (text: string) => client.send(text), read };
  }

  return {
    ...testbed,
    stop,
    url,
    events,
    worker,
    connect,
    host: runtime.host,
    control: plane.control,
  };
}

describePython('py-echo-remote (Python worker runner)', () => {
  test('two workers: running, echo on each endpoint, events from r0 and r1; a killed worker comes back; shutdown → 4410, exit 0', async () => {
    const { host, control, events, worker, connect, stop } = await boot({
      TESTBED_EXAMPLE_CORES: 'py-echo-remote',
      PY_ECHO_REMOTE_REPLICAS: '2',
    });
    await control.setConfig('py-echo-remote', { shutdownGraceMs: 300 }, human);
    const first = worker(['--replica', 'r0', '--name', 'worker-a']);
    const second = worker(['--replica', 'r1', '--name', 'worker-b']);
    await until(() => host.status('py-echo-remote').state === 'running', 'both running');
    await until(() => host.status('py-echo-remote').endpoints.length === 2, 'both endpoints');
    const named = events('testbed.core.worker.connected').map(
      (event) =>
        `${event.replica ?? '?'} ${(event.payload as { worker: { name: string } }).worker.name}`,
    );
    expect(named.sort()).toEqual(['r0 worker-a', 'r1 worker-b']);

    for (const endpoint of host.status('py-echo-remote').endpoints) {
      const client = await connect(endpoint.url);
      const text = `hi ${endpoint.replica ?? ''}`;
      client.send(text);
      expect(await client.read(text.length)).toBe(text);
    }
    await until(() => events('py-echo-remote.data.echoed').length === 2, 'two echoes');
    expect(
      events('py-echo-remote.data.echoed')
        .map((event) => event.replica)
        .sort(),
    ).toEqual(['r0', 'r1']);

    // r1's worker dies; the same command brings it back to r1.
    const killedAt = events('testbed.core.worker.disconnected').length;
    second.kill('SIGKILL');
    await until(
      () => events('testbed.core.worker.disconnected').length === killedAt + 1,
      'r1 disconnected',
    );
    expect(host.status('py-echo-remote').replicas?.[1]).toMatchObject({
      state: 'error',
      detail: 'disconnected',
    });
    worker(['--replica', 'r1', '--name', 'worker-b']);
    await until(() => host.status('py-echo-remote').state === 'running', 'running again');

    // The server stops: every worker gets 4410 and ends with 0.
    await stop();
    expect(await first.exited).toBe(0);
    expect(await new Response(first.stderr).text()).toContain('closed 4410');
  }, 30_000);

  test('the same Run seed: stdio py-echo and worker py-echo-remote apply the same faults in the same order', async () => {
    const { host, control, worker, connect } = await boot({
      TESTBED_EXAMPLE_CORES: 'py-echo,py-echo-remote',
      PY_ECHO_PORT: '0',
    });
    worker();
    await until(
      () =>
        host.status('py-echo').state === 'running' &&
        host.status('py-echo-remote').state === 'running' &&
        host.status('py-echo-remote').endpoints.length === 1,
      'both running',
    );
    const faults = [{ id: 'half', probability: 0.5, corrupt: true }];
    await control.setConfig('py-echo', { faults }, human);
    await control.setConfig('py-echo-remote', { faults }, human);
    await control.startRun({ label: 'parity', seed: 'same-seed' }, human);

    async function corrupted(core: string): Promise<boolean[]> {
      const [endpoint] = host.status(core).endpoints;
      const client = await connect(endpoint?.url ?? '');
      const pattern: boolean[] = [];
      for (let index = 0; index < 24; index += 1) {
        client.send('ab');
        pattern.push((await client.read(2)) !== 'ab');
      }
      return pattern;
    }
    const stdio = await corrupted('py-echo');
    const remote = await corrupted('py-echo-remote');
    expect(remote).toEqual(stdio);
    // Mixed enough to mean something.
    expect(stdio.some(Boolean)).toBe(true);
    expect(stdio.every(Boolean)).toBe(false);
  }, 30_000);
});

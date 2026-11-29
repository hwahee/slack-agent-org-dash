/**
 * Remote workers (docs/spec.md §11 M21, protocol §7.2), with the fake core
 * run as a worker (`fake-core.ts --worker <url>`): slots, hello and refusals,
 * disconnects and reconnects, the grace period, unresponsive workers, the
 * token and loopback rules, fewer replicas, logs and shutdown.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import type { TestbedEvent } from '@shared/testbed/events';

import { TestbedError } from '../errors';
import { createTools } from '../mcp/tools';
import { REPO_ROOT } from '../smoke/load';
import { startTestServer } from '../testing';
import { defineExternalCore } from './define';
import { fakeInitializeResult } from './fake-core-spec';
import { isLoopback } from './workers';

const FAKE = join(REPO_ROOT, 'src/server/testbed/external/fake-core.ts');
const human = { actor: 'human' as const };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A fake worker process: its stdout lines (`SHUTDOWN`, `CLOSED <code> <reason>`). */
interface FakeWorker {
  lines: string[];
  /** Resolves with the first stdout line that starts with `prefix`. */
  line(prefix: string, timeoutMs?: number): Promise<string>;
  kill(): void;
  exited: Promise<number>;
}

async function until(check: () => boolean, timeoutMs = 8000, what = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

async function boot(options: { env?: Record<string, string>; replicas?: number } = {}) {
  const testbed = await startTestServer({
    cores: [
      defineExternalCore({
        id: 'fake',
        kind: 'passive',
        title: 'Fake (worker)',
        transport: 'worker',
      }),
      defineExternalCore({
        id: 'fake-stdio',
        kind: 'passive',
        title: 'Fake (stdio)',
        command: [process.execPath, FAKE],
      }),
    ],
    env: { FAKE_REPLICAS: String(options.replicas ?? 2), ...options.env },
  });
  cleanups.push(testbed.stop);
  const { runtime, plane, base } = testbed;
  const url = `${base.replace(/^http/, 'ws')}/testbed/workers`;
  const events = (kind: string): TestbedEvent[] =>
    runtime.bus.buffered().filter((event) => event.kind === kind);
  const host = runtime.host;
  const slots = () => host.status('fake').replicas ?? [];

  function worker(env: Record<string, string> = {}): FakeWorker {
    const child = Bun.spawn([process.execPath, FAKE, '--worker', url], {
      env: { PATH: process.env.PATH ?? '', ...env },
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const lines: string[] = [];
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of child.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
          lines.push(buffer.slice(0, at));
          buffer = buffer.slice(at + 1);
        }
      }
    })();
    cleanups.push(() => {
      child.kill('SIGKILL');
    });
    return {
      lines,
      async line(prefix, timeoutMs = 8000) {
        await until(() => lines.some((line) => line.startsWith(prefix)), timeoutMs, prefix);
        return lines.find((line) => line.startsWith(prefix)) ?? '';
      },
      kill: () => child.kill('SIGKILL'),
      exited: child.exited,
    };
  }

  return {
    ...testbed,
    url,
    events,
    host,
    control: plane.control,
    workers: plane.workers,
    slots,
    worker,
  };
}

describe('worker slots', () => {
  test('two slots wait idle; two workers take r0 and r1; the schema is the initialize answer; actions go to both', async () => {
    const { host, control, slots, worker, events } = await boot();
    expect(slots().map((slot) => [slot.id, slot.state, slot.detail])).toEqual([
      ['r0', 'idle', 'waiting for worker'],
      ['r1', 'idle', 'waiting for worker'],
    ]);
    const before = control.getManifest(human).cores.find((core) => core.id === 'fake');
    expect(before).toMatchObject({
      transport: 'worker',
      configSchema: {},
      actions: [],
      state: 'idle',
    });
    await expect(control.setConfig('fake', { limit: 3 }, human)).rejects.toMatchObject({
      code: 'CORE_NOT_RUNNING',
    });

    worker();
    worker();
    await until(() => host.status('fake').state === 'running', 8000, 'running');
    expect(slots().map((slot) => slot.state)).toEqual(['running', 'running']);
    const connected = events('testbed.core.worker.connected');
    expect(connected.map((event) => event.replica).sort()).toEqual(['r0', 'r1']);
    expect(connected[0]?.payload).toMatchObject({ worker: { host: 'fake-host' } });
    // A loopback address: 127.0.0.1, or ::1 where `localhost` resolves to IPv6 first (CI).
    expect(isLoopback((connected[0]?.payload as { remoteAddress?: string }).remoteAddress)).toBe(
      true,
    );

    const manifest = control.getManifest(human).cores.find((core) => core.id === 'fake');
    const expected = fakeInitializeResult('normal', 'fake', {});
    expect(manifest?.configSchema).toEqual(expected.configSchema as Record<string, unknown>);
    expect(manifest?.actions.map((action) => action.name)).toEqual(
      Object.keys(expected.actions as Record<string, unknown>),
    );
    expect(await control.invokeAction('fake', 'echo', { text: 'a' }, human)).toEqual({
      r0: { text: 'a', replica: 'r0' },
      r1: { text: 'a', replica: 'r1' },
    });
  });

  test('a third worker, or one asking for a slot that has a live worker: 4409', async () => {
    const { host, worker, events } = await boot();
    worker();
    worker();
    await until(() => host.status('fake').state === 'running');
    expect(await worker().line('CLOSED')).toStartWith('CLOSED 4409');
    expect(await worker({ FAKE_WORKER_REPLICA: 'r0' }).line('CLOSED')).toStartWith('CLOSED 4409');
    const rejected = events('testbed.core.worker.rejected');
    expect(rejected).toHaveLength(2);
    expect(rejected[0]).toMatchObject({ level: 'warn', payload: { core: 'fake', code: 4409 } });
  });

  test('not hello first, another protocol version, or a stdio core: 4400 / 4400 / 4404', async () => {
    const { worker, events } = await boot();
    expect(await worker({ FAKE_HELLO: 'not-hello' }).line('CLOSED')).toStartWith('CLOSED 4400');
    expect(await worker({ FAKE_HELLO: 'bad-version' }).line('CLOSED')).toStartWith('CLOSED 4400');
    expect(await worker({ FAKE_WORKER_CORE: 'fake-stdio' }).line('CLOSED')).toStartWith(
      'CLOSED 4404',
    );
    expect(await worker({ FAKE_WORKER_CORE: 'nope' }).line('CLOSED')).toStartWith('CLOSED 4404');
    expect(events('testbed.core.worker.rejected').map((event) => event.payload)).toMatchObject([
      { code: 4400 },
      { code: 4400 },
      { core: 'fake-stdio', code: 4404 },
      { core: 'nope', code: 4404 },
    ]);
  });

  test('no hello within 5 s: 4400', async () => {
    const { worker } = await boot();
    const started = Date.now();
    expect(await worker({ FAKE_HELLO: 'silent' }).line('CLOSED', 8000)).toBe(
      'CLOSED 4400 no hello within 5000ms',
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(4900);
  }, 15_000);
});

describe('disconnects', () => {
  test('r0 dropped mid-action: disconnected, error, the action fails DISCONNECTED; reconnected it starts again', async () => {
    const { host, control, slots, worker, events } = await boot();
    worker({ FAKE_RECONNECT: '1', FAKE_MODE_R0: 'slow-action', FAKE_SLOW_MS: '3000' });
    await until(() => slots()[0]?.state === 'running');
    worker();
    await until(() => host.status('fake').state === 'running');

    const pending = control.invokeAction('fake', 'echo', { text: 'x', replica: 'r0' }, human);
    void control.invokeAction('fake', 'drop', { replica: 'r0' }, human).catch(() => undefined);
    const error = await pending.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TestbedError);
    expect(error).toMatchObject({ code: 'CORE_ERROR', details: { coreCode: 'DISCONNECTED' } });
    expect(slots()[0]).toMatchObject({ state: 'error', detail: 'disconnected' });
    expect(host.status('fake').state).not.toBe('running');
    const disconnected = events('testbed.core.worker.disconnected');
    expect(disconnected[0]).toMatchObject({
      replica: 'r0',
      level: 'warn',
      payload: { code: 4000 },
    });

    // It comes back to r0: initialize → applyConfig → start.
    await until(() => events('testbed.core.worker.connected').length === 3, 8000, 'reconnect');
    await until(() => host.status('fake').state === 'running', 8000, 'running again');
    expect(events('testbed.core.worker.connected')[2]?.replica).toBe('r0');
  });

  test('a slot without its worker past TESTBED_WORKER_GRACE_SEC: missing once', async () => {
    const { host, slots, worker, events } = await boot({
      env: { TESTBED_WORKER_GRACE_SEC: '1' },
      replicas: 1,
    });
    const one = worker();
    await until(() => host.status('fake').state === 'running');
    one.kill();
    await until(() => slots()[0]?.detail === 'disconnected');
    expect(host.status('fake').state).toBe('error');
    await until(() => events('testbed.core.worker.missing').length === 1, 3000, 'missing');
    await Bun.sleep(1500);
    expect(events('testbed.core.worker.missing')).toHaveLength(1);
    expect(events('testbed.core.worker.missing')[0]).toMatchObject({
      replica: 'r0',
      level: 'warn',
    });
  });

  test('hang-status: unresponsive in about 3 s, the connection closed, no process restart', async () => {
    const { host, control, slots, worker, events } = await boot({ replicas: 1 });
    await control.setConfig('fake', { pingIntervalMs: 1000, pingTimeoutMs: 200 }, human);
    const started = Date.now();
    const hanging = worker({ FAKE_MODE: 'hang-status' });
    await until(
      () => events('testbed.core.process.unresponsive').length === 1,
      6000,
      'unresponsive',
    );
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await hanging.line('CLOSED')).toStartWith('CLOSED 4408');
    await until(() => slots()[0]?.detail === 'disconnected');
    expect(events('testbed.core.worker.disconnected')).toHaveLength(1);
    expect(events('testbed.core.process.restarting')).toHaveLength(0);
    expect(host.status('fake').state).toBe('error');
  }, 15_000);
});

describe('who may connect', () => {
  test('TESTBED_CONTROL_TOKEN=x: no token → 401; Bearer x → connected', async () => {
    const { url, host, worker } = await boot({ env: { TESTBED_CONTROL_TOKEN: 'x' }, replicas: 1 });
    const refused = await fetch(url.replace(/^ws/, 'http'), {
      headers: {
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'sec-websocket-version': '13',
      },
    });
    expect(refused.status).toBe(401);
    expect(await worker({ FAKE_WORKER_TOKEN: 'wrong' }).exited).toBe(0);
    worker({ FAKE_WORKER_TOKEN: 'x' });
    await until(() => host.status('fake').state === 'running');
  });

  test('no token: a connection from another address, or through a proxy, is 403', async () => {
    const { workers, events } = await boot({ replicas: 1 });
    const upgrade = (address: string, headers: Record<string, string> = {}) =>
      workers.upgrade(new Request('http://testbed/testbed/workers', { headers }), {
        upgrade: () => true,
        requestIP: () => ({ address }),
      });
    expect(upgrade('10.0.0.7')?.status).toBe(403);
    expect(upgrade('127.0.0.1', { 'x-forwarded-for': '10.0.0.7' })?.status).toBe(403);
    expect(upgrade('127.0.0.1')).toBeUndefined();
    expect(upgrade('::1')).toBeUndefined();
    expect(events('testbed.core.worker.rejected').map((event) => event.payload)).toMatchObject([
      { remoteAddress: '10.0.0.7', code: 403 },
      { remoteAddress: '127.0.0.1', code: 403 },
    ]);
  });
});

describe('replicas, logs, shutdown', () => {
  test('replicas 2 → 1: restart-required; after stop → start r1 gets shutdown and 4410', async () => {
    const { host, control, slots, worker } = await boot();
    await control.setConfig('fake', { shutdownGraceMs: 200 }, human);
    worker({ FAKE_WORKER_REPLICA: 'r0' });
    const second = worker({ FAKE_WORKER_REPLICA: 'r1' });
    await until(() => host.status('fake').state === 'running');
    expect(await control.setConfig('fake', { replicas: 1 }, human)).toMatchObject({
      result: 'restart-required',
    });
    await control.stop('fake', human);
    await control.start('fake', human);
    expect(await second.line('SHUTDOWN')).toBe('SHUTDOWN');
    expect(await second.line('CLOSED')).toStartWith('CLOSED 4410');
    expect(slots().map((slot) => slot.id)).toEqual(['r0']);
    await until(() => host.status('fake').state === 'running');
  });

  test("a worker's log notifications are its core log, secrets masked", async () => {
    const { host, control, worker } = await boot({ replicas: 1 });
    worker();
    await until(() => host.status('fake').state === 'running');
    await control.invokeAction(
      'fake',
      'log',
      { msg: 'calling out with authorization: Bearer sk-secret-value-123', level: 'warn' },
      human,
    );
    await until(() => (control.getCoreLog('fake', human, 'r0').replicas[0]?.lines.length ?? 0) > 0);
    const [line] = control.getCoreLog('fake', human, 'r0').replicas[0]?.lines ?? [];
    expect(line).toStartWith('warn: calling out with authorization: Bear…');
    expect(line).not.toContain('sk-secret-value-123');
  });

  test('server shutdown: every worker gets shutdown and 4410', async () => {
    const { host, control, worker, stop } = await boot();
    await control.setConfig('fake', { shutdownGraceMs: 200 }, human);
    const workers = [worker(), worker()];
    await until(() => host.status('fake').state === 'running');
    await stop();
    for (const one of workers) {
      expect(await one.line('SHUTDOWN')).toBe('SHUTDOWN');
      expect(await one.line('CLOSED')).toStartWith('CLOSED 4410');
    }
  });
});

describe('surfaces (M23)', () => {
  test("manifest and status: transport, the worker on a slot, an empty slot's detail and wait; the testbed_info line", async () => {
    const { host, control, worker } = await boot();
    const manifest = control.getManifest(human).cores;
    expect(manifest.find((core) => core.id === 'fake')?.transport).toBe('worker');
    expect(manifest.find((core) => core.id === 'fake-stdio')?.transport).toBe('stdio');
    expect(host.status('fake').transport).toBe('worker');

    worker({ FAKE_WORKER_REPLICA: 'r0', FAKE_WORKER_NAME: 'worker-a' });
    await until(() => host.status('fake').replicas?.[0]?.state === 'running');
    const [r0, r1] = host.status('fake').replicas ?? [];
    expect(r0?.worker).toMatchObject({ name: 'worker-a', host: 'fake-host' });
    expect(isLoopback(r0?.worker?.remoteAddress)).toBe(true);
    expect(Date.now() - Date.parse(r0?.worker?.connectedAt ?? '')).toBeLessThan(10_000);
    expect(r0?.waitingSince).toBeUndefined();
    expect(r1).toMatchObject({ state: 'idle', detail: 'waiting for worker' });
    expect(r1?.worker).toBeUndefined();
    expect(Date.parse(r1?.waitingSince ?? '')).toBeLessThanOrEqual(Date.now());

    const info = createTools(control)().get('testbed_info');
    const output = await info?.call({}, human);
    expect(output?.text).toMatch(
      /^fake idle worker 1\/2 \(r0 running worker-a@\S+, r1 waiting\) tcp:\/\/127\.0\.0\.1:9000 actions: /m,
    );
    expect(JSON.stringify(output?.structured)).toContain('"transport":"worker"');
  });
});

describe('declaration', () => {
  test('a worker core with command or env is a declaration error', () => {
    expect(() =>
      defineExternalCore({
        id: 'w',
        kind: 'passive',
        title: 'W',
        transport: 'worker',
        command: ['x'],
      } as never),
    ).toThrow('a worker core has no command');
  });
});

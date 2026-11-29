import { describe, expect, test } from 'bun:test';

import type { TestbedSocketMessage } from '@shared/testbed/control';

import type { AnyCoreDefinition } from '../core-host';
import { createTestControlPlane, TcpClient } from '../testing';
import { observerCore } from '../testing/observer-core';
import { sampleCore } from '../testing/sample-core';

async function until(done: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await Bun.sleep(10);
  }
}

describe('WS back-pressure', () => {
  test('above 200 events a second the stream is sampled and the batches count what was left out', async () => {
    const { runtime, plane } = await createTestControlPlane({ cores: [sampleCore] });
    const received: TestbedSocketMessage[] = [];
    plane.hub.open({
      send: (data: string) => received.push(JSON.parse(data) as TestbedSocketMessage),
    });

    for (let i = 0; i < 1200; i += 1) {
      runtime.bus.emit({
        core: 'sample',
        kind: 'sample.data.echoed',
        actor: 'product',
        summary: `#${i}`,
      });
    }
    // Wait for the 100 ms flush by waiting on a message, not on time.
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (received.some((message) => message.type === 'event')) {
          clearInterval(timer);
          resolve();
        }
      }, 10);
    });

    const batches = received.filter(
      (message): message is Extract<TestbedSocketMessage, { type: 'event' }> =>
        message.type === 'event',
    );
    const sent = batches.reduce((sum, batch) => sum + batch.events.length, 0);
    const omitted = batches.reduce((sum, batch) => sum + batch.omitted, 0);
    expect(sent + omitted).toBe(1200);
    expect(sent).toBe(200 + 100);
    expect(omitted).toBe(900);
    // Nothing is lost where it is kept.
    expect(
      runtime.bus.buffered().filter((event) => event.kind === 'sample.data.echoed'),
    ).toHaveLength(1200);
    await plane.dispose();
  });
});

describe('WS state pushes', () => {
  test('the status after a Run ends no longer shows it open; after it starts, it does', async () => {
    const { plane } = await createTestControlPlane({ cores: [sampleCore] });
    const received: TestbedSocketMessage[] = [];
    plane.hub.open({
      send: (data: string) => received.push(JSON.parse(data) as TestbedSocketMessage),
    });
    const statuses = () =>
      received.filter(
        (message): message is Extract<TestbedSocketMessage, { type: 'status' }> =>
          message.type === 'status',
      );

    const run = await plane.control.startRun({ label: 'ws' }, { actor: 'ci', leaseId: 'x' });
    await Promise.resolve();
    expect(statuses().at(-1)?.status.run?.runId).toBe(run.runId);

    await plane.control.endRun({ actor: 'ci', leaseId: 'x' });
    await Promise.resolve();
    expect(statuses().at(-1)?.status.run).toBeNull();
    await plane.dispose();
  });

  test('a lease message carries the lease as it is after the change', async () => {
    const { plane } = await createTestControlPlane({ cores: [sampleCore] });
    const received: TestbedSocketMessage[] = [];
    plane.hub.open({
      send: (data: string) => received.push(JSON.parse(data) as TestbedSocketMessage),
    });
    const leases = () =>
      received.filter(
        (message): message is Extract<TestbedSocketMessage, { type: 'lease' }> =>
          message.type === 'lease',
      );
    const { leaseId } = plane.control.acquireLease({ actor: 'agent' });
    await Promise.resolve();
    expect(leases().at(-1)?.lease?.actor).toBe('agent');
    plane.control.releaseLease({ actor: 'agent', ...(leaseId === undefined ? {} : { leaseId }) });
    await Promise.resolve();
    expect(leases().at(-1)?.lease).toBeNull();
    await plane.dispose();
  });
});

describe('WS counters', () => {
  test('data-plane traffic brings fresh counters in a cores increment, at most once a second', async () => {
    const { runtime, plane } = await createTestControlPlane({ cores: [sampleCore] });
    await runtime.host.startAutoStart();
    const received: TestbedSocketMessage[] = [];
    plane.hub.open({
      send: (data: string) => received.push(JSON.parse(data) as TestbedSocketMessage),
    });
    const increments = () => received.filter((message) => message.type === 'cores');
    const url = runtime.host.status('sample').endpoints[0]?.url ?? '';
    const clients = await Promise.all([1, 2, 3].map(() => TcpClient.connect(url)));
    const started = Date.now();
    await until(() => increments().length > 0);
    expect(Date.now() - started).toBeLessThan(1500);
    const first = increments()[0];
    expect(first?.type === 'cores' && first.cores[0]?.counters.connectionsTotal).toBe(3);
    // One increment for the burst, not one per connection.
    await Bun.sleep(300);
    expect(increments()).toHaveLength(1);
    for (const client of clients) client.close();
    await runtime.host.stopAll();
    await plane.dispose();
  });
});

describe('WS periodic status (docs/spec.md §11 M18)', () => {
  /** The observer core with its status() calls counted. */
  function countedObserver(tickMs: string) {
    let calls = 0;
    const core: AnyCoreDefinition = {
      ...observerCore,
      create: (ctx: Parameters<typeof observerCore.create>[0]) => {
        const instance = observerCore.create(ctx);
        const status = instance.status.bind(instance);
        instance.status = () => {
          calls += 1;
          return status();
        };
        return instance;
      },
    };
    return { core, calls: () => calls, env: { OBSERVER_TICK_MS: tickMs } };
  }

  test('a value that changes without an event reaches a connected client within 1.5 s; an unchanged core sends nothing; no client, no status() calls', async () => {
    const counted = countedObserver('200');
    const { runtime, plane } = await createTestControlPlane({
      cores: [counted.core, sampleCore],
      env: counted.env,
    });
    await runtime.host.startAutoStart();

    // No client: the hub does not read the cores.
    const before = counted.calls();
    await Bun.sleep(1300);
    expect(counted.calls()).toBe(before);

    const received: TestbedSocketMessage[] = [];
    plane.hub.open({
      send: (data: string) => received.push(JSON.parse(data) as TestbedSocketMessage),
    });
    const snapshot = received[0];
    const startAge =
      snapshot?.type === 'snapshot'
        ? (snapshot.status.cores.find((core) => core.id === 'observer')?.counters.ageSec ?? -1)
        : -1;
    const started = Date.now();
    await until(() =>
      received.some(
        (message) =>
          message.type === 'cores' &&
          message.cores.some((core) => core.id === 'observer' && core.counters.ageSec !== startAge),
      ),
    );
    expect(Date.now() - started).toBeLessThan(1500);
    await Bun.sleep(1200);
    const cores = received.flatMap((message) => (message.type === 'cores' ? message.cores : []));
    expect(cores.some((core) => core.id === 'observer')).toBe(true);
    expect(cores.some((core) => core.id === 'sample')).toBe(false);
    await runtime.host.stopAll();
    await plane.dispose();
  });
});

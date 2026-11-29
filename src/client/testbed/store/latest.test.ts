/** `useLatestEvent`'s pick (docs/spec.md §11 M18). */
import { describe, expect, test } from 'bun:test';

import type { TestbedEvent } from '@shared/testbed/events';

import { latestEvent } from './latest';
import { TestbedStore } from './store';

let seq = 0;
const event = (kind: string, core = 'sample', level: TestbedEvent['level'] = 'info') =>
  ({ id: `b:${seq++}`, kind, core, level, actor: 'product', summary: '' }) as TestbedEvent;

describe('latest event', () => {
  test('the newest matching event; several kinds match any of them; none is null', () => {
    const events = [event('sample.data.echoed'), event('sample.connection.opened'), event('x.y')];
    expect(latestEvent(events, { kind: 'sample.data' })?.id).toBe(events[0]?.id);
    expect(latestEvent(events, { kind: ['sample.data', 'sample.connection'] })?.id).toBe(
      events[1]?.id,
    );
    expect(latestEvent(events, { core: 'sample', level: 'warn' })).toBeNull();
  });

  test('a newer match takes over; one pushed out of the store (5000) is null', () => {
    const connections: { message(data: string): void }[] = [];
    let now = 0;
    const timers: (() => void)[] = [];
    const store = new TestbedStore({
      connect: (handlers) => {
        connections.push(handlers);
        return { close: () => undefined };
      },
      clock: {
        now: () => now,
        setTimeout: (fn) => timers.push(fn),
        clearTimeout: () => undefined,
      },
      probe: () => Promise.resolve(0),
    });
    store.start();
    const send = (message: unknown) => connections[0]?.message(JSON.stringify(message));
    const flush = () => {
      now += 100;
      for (const fn of timers.splice(0)) fn();
    };
    const target = event('sample.connection.opened');
    send({
      type: 'snapshot',
      status: { instanceId: 'b', cores: [], run: null, lease: null },
      events: [target],
    });
    flush();
    const filter = { kind: 'sample.connection' };
    expect(latestEvent(store.getSnapshot().events, filter)?.id).toBe(target.id);
    const newer = event('sample.connection.closed');
    send({ type: 'event', events: [newer], omitted: 0 });
    flush();
    expect(latestEvent(store.getSnapshot().events, filter)?.id).toBe(newer.id);
    send({
      type: 'event',
      events: Array.from({ length: 5000 }, () => event('sample.data.echoed')),
      omitted: 0,
    });
    flush();
    expect(store.getSnapshot().events).toHaveLength(5000);
    expect(latestEvent(store.getSnapshot().events, filter)).toBeNull();
  });
});

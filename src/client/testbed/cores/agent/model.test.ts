import { describe, expect, test } from 'bun:test';

import type { TestbedEvent } from '@shared/testbed/events';

import {
  addSample,
  periodFromSearch,
  recentMessages,
  searchWithPeriod,
  timeIn,
  ageParts,
  buildTimeline,
  graphLines,
  GRAPH_WINDOW_MS,
  xOf,
  type ScanResult,
} from './model';

const T0 = Date.parse('2026-11-29T00:00:00.000Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
let seq = 0;

function event(kind: string, payload: Record<string, unknown>, ts = payload.t as string) {
  seq += 1;
  return {
    seq,
    id: `i:${seq}`,
    ts,
    runId: null,
    core: 'agent',
    kind,
    level: 'info',
    actor: 'product',
    summary: kind,
    payload,
  } as TestbedEvent;
}

const scan = (extra: Partial<ScanResult> = {}): ScanResult => ({
  from: at(0),
  to: at(60),
  records: 0,
  boots: [],
  socket: { connections: 0, closes: [], disconnectRequests: 0, reconnectFailures: 0 },
  messages: { socket: 0, catchup: 0, rescued: [] },
  clockGaps: { count: 0, totalMs: 0, maxMs: 0 },
  turns: { count: 0, failed: 0 },
  ...extra,
});

describe('agent timeline model', () => {
  test('connections, sleep, health, messages and catch-ups from the events', () => {
    const events = [
      event('agent.health.changed', { to: 'ok' }, at(1)),
      event('agent.socket.hello', { t: at(2), conn: 1 }),
      event('agent.clock.gap', { t: at(30), wallElapsedMs: 600_000, monoElapsedMs: 0 }),
      event('agent.socket.closed', { t: at(31), conn: 1, code: 1006, livedMs: 29 * 60_000 }),
      event('agent.socket.hello', { t: at(32), conn: 2 }),
      event('agent.health.changed', { to: 'deaf' }, at(40)),
      event('agent.message.observed', {
        t: at(45),
        path: 'catchup',
        delayMs: 300_000,
        outcome: 'queued',
      }),
      event('agent.message.observed', {
        t: at(46),
        path: 'socket',
        delayMs: 800,
        outcome: 'queued',
      }),
      event('agent.catchup.ran', { t: at(45), trigger: 'poll', firstRun: false, found: 1 }),
      event('agent.catchup.ran', { t: at(3), trigger: 'connected', firstRun: true }),
    ];
    const line = buildTimeline(events.reverse(), T0, T0 + 60 * 60_000);

    expect(line.coveredFrom).toBe(T0 + 2 * 60_000);
    expect(line.connections.map((bar) => [bar.value.conn, bar.value.closed, bar.to])).toEqual([
      [1, true, T0 + 31 * 60_000],
      [2, false, T0 + 60 * 60_000], // still open: up to the end
    ]);
    expect(line.gaps).toEqual([{ from: T0 + 20 * 60_000, to: T0 + 30 * 60_000, value: 600_000 }]);
    expect(line.health.map((segment) => segment.value)).toEqual(['ok', 'deaf']);
    expect(line.health[1]).toMatchObject({ from: T0 + 40 * 60_000, to: T0 + 60 * 60_000 });
    expect(line.messages.map((dot) => [dot.path, dot.rescued])).toEqual([
      ['catchup', true],
      ['socket', false],
    ]);
    // The first catch-up only sets the starting point: no tick.
    expect(line.catchups).toEqual([{ t: T0 + 45 * 60_000, trigger: 'poll', found: 1 }]);
  });

  test('before the records read, the scan fills in closes and missed messages only', () => {
    const events = [event('agent.socket.hello', { t: at(50), conn: 3 })];
    const line = buildTimeline(
      events,
      T0,
      T0 + 60 * 60_000,
      scan({
        socket: {
          connections: 2,
          closes: [
            { t: at(10), conn: 1, code: 1006, livedMs: 5 * 60_000 },
            { t: at(55), conn: 3, code: 1000, livedMs: 60_000 }, // the store has it: not twice
          ],
          disconnectRequests: 0,
          reconnectFailures: 0,
        },
        messages: {
          socket: 0,
          catchup: 1,
          rescued: [{ t: at(20), id: 'D1:1', delayMs: 600_000, outcome: 'queued' }],
        },
      }),
    );
    expect(line.coveredFrom).toBe(T0 + 50 * 60_000);
    expect(line.connections.map((bar) => bar.value.conn)).toEqual([1, 3]);
    expect(line.messages).toEqual([
      { t: T0 + 20 * 60_000, path: 'catchup', delayMs: 600_000, outcome: 'queued', rescued: true },
    ]);
  });

  test('the state now runs from when it began, even before the first judgment', () => {
    const events = [
      event('agent.health.changed', { to: 'ok' }, at(1)),
      event('agent.health.changed', { to: 'deaf' }, at(58)), // judged late
    ];
    const line = buildTimeline(events, T0, T0 + 60 * 60_000, null, {
      state: 'deaf',
      sinceAt: T0 + 20 * 60_000,
    });
    expect(line.health).toEqual([
      { from: T0 + 60_000, to: T0 + 20 * 60_000, value: 'ok' },
      { from: T0 + 20 * 60_000, to: T0 + 60 * 60_000, value: 'deaf' },
    ]);
  });

  test('only what came after the latest (re)read: a reset does not draw the night twice', () => {
    const close = () =>
      event('agent.socket.closed', { t: at(31), conn: 1, code: 1006, livedMs: 60_000 });
    const events = [close(), event('agent.tail.started', { cause: 'reset' }, at(59)), close()];
    expect(buildTimeline(events, T0, T0 + 60 * 60_000).connections).toHaveLength(1);
  });

  test('a connection let go after a sleep ends there; its late close adds nothing', () => {
    const events = [
      event('agent.socket.hello', { t: at(2), conn: 1 }),
      event('agent.socket.reconnect-requested', { t: at(40), conn: 1, reason: 'sleep' }),
      event('agent.socket.hello', { t: at(40), conn: 2 }),
      event('agent.socket.closed', { t: at(45), conn: 1, code: 1006, livedMs: 43 * 60_000 }),
    ];
    const line = buildTimeline(events, T0, T0 + 60 * 60_000);
    expect(
      line.connections.map((bar) => [bar.value.conn, bar.value.dropped ?? false, bar.to]),
    ).toEqual([
      [1, true, T0 + 40 * 60_000],
      [2, false, T0 + 60 * 60_000],
    ]);
  });

  test('outside the period: left out', () => {
    const events = [
      event('agent.message.observed', { t: at(-5), path: 'socket', delayMs: 1, outcome: 'queued' }),
      event('agent.clock.gap', { t: at(-1), wallElapsedMs: 60_000, monoElapsedMs: 0 }),
    ];
    const line = buildTimeline(events, T0, T0 + 60_000);
    expect(line.messages).toEqual([]);
    expect(line.gaps).toEqual([]);
    expect(buildTimeline([], T0, T0 + 1).coveredFrom).toBeNull();
  });

  test('xOf is clamped to the plot', () => {
    expect(xOf(T0 - 1000, T0, T0 + 1000, 100)).toBe(0);
    expect(xOf(T0 + 500, T0, T0 + 1000, 100)).toBe(50);
    expect(xOf(T0 + 5000, T0, T0 + 1000, 100)).toBe(100);
  });
});

describe('ping age graph', () => {
  test('samples older than 5 minutes go', () => {
    let samples = addSample([], { t: T0, ageSec: 1 });
    samples = addSample(samples, { t: T0 + GRAPH_WINDOW_MS, ageSec: 2 });
    expect(samples).toHaveLength(2);
    samples = addSample(samples, { t: T0 + GRAPH_WINDOW_MS + 1, ageSec: 3 });
    expect(samples.map((s) => s.ageSec)).toEqual([2, 3]);
  });

  test('a gap where the age is unknown; the limit line inside; a deaf climb is clipped', () => {
    const now = T0 + GRAPH_WINDOW_MS;
    const samples = [
      { t: T0, ageSec: 5 },
      { t: T0 + 60_000, ageSec: null },
      { t: T0 + 120_000, ageSec: 10 },
      { t: now, ageSec: 400 },
    ];
    const graph = graphLines(samples, now, 30, 600, 120);
    expect(graph.runs).toHaveLength(2);
    expect(graph.top).toBe(60);
    expect(graph.limitY).toBe(60);
    expect(graph.clipped).toBe(true);
    // Past the top: drawn along the top margin, not off the drawing.
    expect(graph.runs[1]?.endsWith('600.0,6.0')).toBe(true);
    expect(graph.latest).toEqual({ x: 594, y: 6, stale: true }); // kept off the right edge
    expect(graphLines([], now, 30, 600, 120).latest).toBeNull();
  });
});

test('ageParts picks the unit', () => {
  expect(ageParts(600)).toEqual(['0.6', 's']);
  expect(ageParts(12_400)).toEqual(['12', 's']);
  expect(ageParts(4.2 * 60_000)).toEqual(['4.2', 'm']);
  expect(ageParts(31.7 * 3_600_000)).toEqual(['31.7', 'h']);
  expect(ageParts(3 * 86_400_000)).toEqual(['3.0', 'd']);
});

describe('recent messages and time in a state', () => {
  test('newest first, sent time = received − delay, only the latest read', () => {
    const observed = (min: number, id: string, path: string, delayMs: number, outcome = 'queued') =>
      event('agent.message.observed', {
        t: at(min),
        receivedAt: at(min),
        id,
        path,
        delayMs,
        outcome,
      });
    const events = [
      observed(1, 'old', 'socket', 500),
      event('agent.tail.started', { cause: 'reset' }, at(2)),
      observed(10, 'a', 'socket', 500),
      observed(20, 'b', 'catchup', 120_000),
      observed(30, 'c', 'catchup', 60_000, 'not-delivered'),
    ];
    const recent = recentMessages(events, 2);
    expect(recent.map((m) => [m.id, m.rescued])).toEqual([
      ['c', false],
      ['b', true],
    ]);
    expect(recent[1]?.sentAt).toBe(T0 + 20 * 60_000 - 120_000);
  });

  test('deaf time in the period, clipped to it', () => {
    const line = buildTimeline([], T0, T0 + 60 * 60_000, null, {
      state: 'deaf',
      sinceAt: T0 - 60 * 60_000,
    });
    expect(timeIn(line, 'deaf')).toEqual({ ms: 60 * 60_000, stretches: 1 });
    expect(timeIn(line, 'stopped')).toEqual({ ms: 0, stretches: 0 });
  });
});

test('period in the address: other keys stay, 6h is the default', () => {
  expect(periodFromSearch('?view=history&period=24h')).toBe('24h');
  expect(periodFromSearch('?period=2y')).toBeNull();
  expect(searchWithPeriod('?view=history', '24h')).toBe('?view=history&period=24h');
  expect(searchWithPeriod('?view=history&period=24h', '6h')).toBe('?view=history');
});

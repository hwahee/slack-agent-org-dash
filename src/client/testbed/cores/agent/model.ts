/**
 * The agent layout's data shaping (docs/spec.md §10.3), apart from React so
 * it has unit tests: the timeline's lanes from the store's `agent.*` events
 * and a `scan_history` result, and the ping-age samples of the live graph.
 */
import type { TestbedEvent } from '@shared/testbed/events';

export type HealthState = 'absent' | 'stopped' | 'disconnected' | 'deaf' | 'ok';

/** The record fields every moved-over event carries (docs/spec.md §5.2). */
interface RecordPayload {
  t: string;
  [field: string]: unknown;
}

interface Segment<T> {
  from: number;
  to: number;
  value: T;
}

interface MessageDot {
  t: number;
  path: 'socket' | 'catchup';
  delayMs: number;
  outcome: string;
  rescued: boolean;
  /** The event to select on click (absent: the dot came from the scan only). */
  eventId?: string;
}

export interface Timeline {
  from: number;
  to: number;
  /** Health over time; before the first known change: none. */
  health: Segment<HealthState>[];
  /**
   * One bar per connection (`socket.hello` → `socket.closed`, or still open).
   * `dropped`: this side let it go and opened a new one (`socket.reconnect-requested`).
   */
  connections: Segment<{ conn: number; closed: boolean; code?: number; dropped?: boolean }>[];
  /** The agent froze (`clock.gap`): most likely the Mac slept. */
  gaps: Segment<number>[];
  messages: MessageDot[];
  catchups: { t: number; trigger: string; found: number }[];
  /**
   * Since when the store has this period's records: before it, only the
   * scan's sums and lists (closes, rescued messages) are drawn. `null`: no records.
   */
  coveredFrom: number | null;
}

/** A `scan_history` result, the parts the timeline and the lists use. */
export interface ScanResult {
  from: string;
  to: string;
  records: number;
  boots: string[];
  socket: {
    connections: number;
    closes: { t: string; conn: number; code: number; livedMs: number }[];
    disconnectRequests: number;
    reconnectFailures: number;
  };
  messages: {
    socket: number;
    catchup: number;
    rescued: { t: string; id: string; delayMs: number; outcome: string }[];
  };
  clockGaps: { count: number; totalMs: number; maxMs: number };
  turns: { count: number; failed: number };
}

const isRescued = (path: unknown, outcome: unknown) =>
  path === 'catchup' && (outcome === 'queued' || outcome === 'overheard');

const recordTime = (event: TestbedEvent): number | null => {
  const t = (event.payload as RecordPayload | null)?.t;
  return typeof t === 'string' ? Date.parse(t) : null;
};

/**
 * The timeline of `[from, to]` from the store's events (oldest first or not)
 * and, for the part the store does not cover, the scan's closes and rescued
 * messages. `current` is the state now and since when (status summary).
 */
export function buildTimeline(
  events: readonly TestbedEvent[],
  from: number,
  to: number,
  scan?: ScanResult | null,
  current?: { state: HealthState; sinceAt: number } | null,
): Timeline {
  // A core start or reset reads the past again: only the latest read counts.
  const read = events.reduce(
    (latest, event) => (event.kind === 'agent.tail.started' ? Math.max(latest, event.seq) : latest),
    -1,
  );
  const sorted = [...events]
    .filter((event) => event.core === 'agent' && event.seq > read)
    .map((event) => ({
      event,
      t: event.kind === 'agent.health.changed' ? Date.parse(event.ts) : recordTime(event),
    }))
    .filter((item): item is { event: TestbedEvent; t: number } => item.t !== null)
    .sort((a, b) => a.t - b.t);

  const line: Timeline = {
    from,
    to,
    health: [],
    connections: [],
    gaps: [],
    messages: [],
    catchups: [],
    coveredFrom: null,
  };
  const open = new Map<number, number>(); // conn → since
  const dropped = new Set<number>(); // let go by this side: a late close adds nothing
  let health: { since: number; state: HealthState } | null = null;

  for (const { event, t } of sorted) {
    const p = event.payload as RecordPayload;
    if (event.kind !== 'agent.health.changed') {
      line.coveredFrom = line.coveredFrom === null ? t : Math.min(line.coveredFrom, t);
    }
    switch (event.kind) {
      case 'agent.health.changed': {
        const state = p.to as HealthState;
        if (health) line.health.push({ from: health.since, to: t, value: health.state });
        health = { since: t, state };
        break;
      }
      case 'agent.socket.hello':
        open.set(p.conn as number, t);
        break;
      case 'agent.socket.reconnect-requested': {
        const conn = p.conn as number;
        dropped.add(conn);
        const since = open.get(conn);
        open.delete(conn);
        if (since !== undefined) {
          line.connections.push({
            from: since,
            to: t,
            value: { conn, closed: true, dropped: true },
          });
        }
        break;
      }
      case 'agent.socket.closed': {
        const conn = p.conn as number;
        if (dropped.has(conn)) break;
        const since = open.get(conn) ?? t - (p.livedMs as number);
        open.delete(conn);
        line.connections.push({
          from: since,
          to: t,
          value: { conn, closed: true, code: p.code as number },
        });
        break;
      }
      case 'agent.clock.gap': {
        const ms = Math.max(p.wallElapsedMs as number, p.monoElapsedMs as number);
        line.gaps.push({ from: t - ms, to: t, value: ms });
        break;
      }
      case 'agent.message.observed':
        line.messages.push({
          t,
          path: p.path as 'socket' | 'catchup',
          delayMs: p.delayMs as number,
          outcome: p.outcome as string,
          rescued: isRescued(p.path, p.outcome),
          eventId: event.id,
        });
        break;
      case 'agent.catchup.ran':
        if (p.firstRun !== true) {
          line.catchups.push({
            t,
            trigger: p.trigger as string,
            found: typeof p.found === 'number' ? p.found : 0,
          });
        }
        break;
      default:
        break;
    }
  }
  if (health) line.health.push({ from: health.since, to, value: health.state });
  // The state now began at `sinceAt` (the core's summary), maybe before this
  // testbed first looked: it ends what came before and runs to the end.
  if (current) {
    line.health = line.health
      .filter((segment) => segment.from < current.sinceAt)
      .map((segment) => ({ ...segment, to: Math.min(segment.to, current.sinceAt) }));
    line.health.push({ from: current.sinceAt, to, value: current.state });
  }
  for (const [conn, since] of open) {
    line.connections.push({ from: since, to, value: { conn, closed: false } });
  }

  // What the store does not cover comes from the scan's lists.
  if (scan) {
    const before = line.coveredFrom ?? Number.POSITIVE_INFINITY;
    for (const close of scan.socket.closes) {
      const t = Date.parse(close.t);
      if (t >= before) continue;
      line.connections.push({
        from: t - close.livedMs,
        to: t,
        value: { conn: close.conn, closed: true, code: close.code },
      });
    }
    for (const rescued of scan.messages.rescued) {
      const t = Date.parse(rescued.t);
      if (t >= before) continue;
      line.messages.push({
        t,
        path: 'catchup',
        delayMs: rescued.delayMs,
        outcome: rescued.outcome,
        rescued: true,
      });
    }
  }

  const inside = <T extends { from: number; to: number }>(s: T) => s.to >= from && s.from <= to;
  line.health = line.health.filter(inside);
  line.connections = line.connections.filter(inside).sort((a, b) => a.from - b.from);
  line.gaps = line.gaps.filter(inside);
  line.messages = line.messages.filter((m) => m.t >= from && m.t <= to).sort((a, b) => a.t - b.t);
  line.catchups = line.catchups.filter((c) => c.t >= from && c.t <= to);
  return line;
}

/** `x` in `[0, width]` for time `t` on `[from, to]`, clamped. */
export function xOf(t: number, from: number, to: number, width: number): number {
  if (to <= from) return 0;
  return Math.min(width, Math.max(0, ((t - from) / (to - from)) * width));
}

// ── Ping age samples (the live graph) ──────────────────────────────────────

export interface Sample {
  t: number;
  /** Seconds since the last ping; `null`: not known (no socket, core not running). */
  ageSec: number | null;
}

export const GRAPH_WINDOW_MS = 5 * 60_000;

/** Adds a sample and drops those older than the window. Returns a new array. */
export function addSample(samples: readonly Sample[], sample: Sample): Sample[] {
  const keepFrom = sample.t - GRAPH_WINDOW_MS;
  return [...samples.filter((s) => s.t >= keepFrom && s.t < sample.t), sample];
}

/**
 * The graph's polyline runs (a gap where the age is unknown), and its y scale:
 * the top is twice the stale limit (at least 10 s), so the limit line always
 * sits mid-height and a deaf socket's climb runs along the top, flagged as clipped.
 */
export function graphLines(
  samples: readonly Sample[],
  now: number,
  staleSec: number,
  width: number,
  height: number,
): {
  runs: string[];
  top: number;
  limitY: number;
  clipped: boolean;
  /** The latest known sample's point, and whether it is past the limit. */
  latest: { x: number; y: number; stale: boolean } | null;
} {
  const top = Math.max(staleSec * 2, 10);
  const from = now - GRAPH_WINDOW_MS;
  // A margin keeps a line at 0 or past the top on the drawing, not on its edge.
  const margin = 6;
  const y = (age: number) => height - margin - (Math.min(age, top) / top) * (height - 2 * margin);
  const runs: string[] = [];
  let run: string[] = [];
  let clipped = false;
  for (const sample of samples) {
    if (sample.ageSec === null) {
      if (run.length > 0) runs.push(run.join(' '));
      run = [];
      continue;
    }
    if (sample.ageSec > top) clipped = true;
    const x = xOf(sample.t, from, now, width);
    run.push(`${x.toFixed(1)},${y(sample.ageSec).toFixed(1)}`);
  }
  if (run.length > 0) runs.push(run.join(' '));
  const last = samples.at(-1);
  const latest =
    last && last.ageSec !== null
      ? {
          x: Math.min(xOf(last.t, from, now, width), width - margin),
          y: y(last.ageSec),
          stale: last.ageSec > staleSec,
        }
      : null;
  return { runs, top, limitY: y(staleSec), clipped, latest };
}

// ── Text ───────────────────────────────────────────────────────────────────

/** A duration in its largest sensible unit: `[value, unit]`, value with one decimal from minutes up. */
export function ageParts(ms: number): [string, 's' | 'm' | 'h' | 'd'] {
  const sec = Math.max(0, ms) / 1000;
  if (sec < 10) return [sec.toFixed(1), 's'];
  if (sec < 60) return [String(Math.round(sec)), 's'];
  if (sec < 3600) return [(sec / 60).toFixed(1), 'm'];
  if (sec < 86_400 * 2) return [(sec / 3600).toFixed(1), 'h'];
  return [(sec / 86_400).toFixed(1), 'd'];
}

/** The local `MM-DD HH:MM` of an ISO time. */
export function localStamp(iso: string | number): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const PERIODS = { '1h': 1, '6h': 6, '24h': 24, '7d': 168 } as const;
export type Period = keyof typeof PERIODS;

// ── Recent messages (the live view) ────────────────────────────────────────

export interface RecentMessage {
  eventId: string;
  id: string;
  /** When the person sent it: received − delay. */
  sentAt: number;
  receivedAt: number;
  path: 'socket' | 'catchup';
  delayMs: number;
  outcome: string;
  rescued: boolean;
}

/** The newest `count` messages of the latest read, newest first. */
export function recentMessages(events: readonly TestbedEvent[], count: number): RecentMessage[] {
  const read = events.reduce(
    (latest, event) => (event.kind === 'agent.tail.started' ? Math.max(latest, event.seq) : latest),
    -1,
  );
  return events
    .filter((event) => event.kind === 'agent.message.observed' && event.seq > read)
    .map((event) => {
      const p = event.payload as RecordPayload;
      const receivedAt = Date.parse(typeof p.receivedAt === 'string' ? p.receivedAt : p.t);
      const delayMs = p.delayMs as number;
      return {
        eventId: event.id,
        id: p.id as string,
        sentAt: receivedAt - delayMs,
        receivedAt,
        path: p.path as 'socket' | 'catchup',
        delayMs,
        outcome: p.outcome as string,
        rescued: isRescued(p.path, p.outcome),
      };
    })
    .sort((a, b) => b.receivedAt - a.receivedAt)
    .slice(0, count);
}

/** How long the timeline spent in `state`, and in how many stretches. */
export function timeIn(line: Timeline, state: HealthState): { ms: number; stretches: number } {
  const segments = line.health.filter((segment) => segment.value === state);
  return {
    ms: segments.reduce((sum, s) => sum + Math.min(s.to, line.to) - Math.max(s.from, line.from), 0),
    stretches: segments.length,
  };
}

/** The local `HH:MM:SS` of a time. */
export function localClock(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// ── The history period in the address (`?period=`) ───────────────────────

export function periodFromSearch(search: string): Period | null {
  const value = new URLSearchParams(search).get('period');
  return value !== null && value in PERIODS ? (value as Period) : null;
}

/** The address with `period` set (the default 6h removes it); other keys stay. */
export function searchWithPeriod(search: string, period: Period): string {
  const params = new URLSearchParams(search);
  if (period === '6h') params.delete('period');
  else params.set('period', period);
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

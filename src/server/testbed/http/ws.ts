/**
 * WS adapter — `/testbed/ws`, for the dashboard (docs/testbed/control-plane.md §5).
 *
 * On connect: `snapshot` (status + the latest events). Then increments:
 * `event` (batched every 100 ms), `status` (a core changed state, a Run
 * opened or closed), `cores` and `lease`. Nothing is operated over WS.
 *
 * `cores` is the periodic push (docs/testbed/control-plane.md §5): while at
 * least one socket is open, once a second every core's `status()` is read and
 * the cores whose state, detail, counters, summary or replica states differ
 * from what last went out are sent. Values that change without an event (a
 * timer, a file another program writes) reach the dashboard this way. A
 * `status` message counts as sent for every core, so the two never repeat
 * each other. With no socket open, no `status()` is called.
 *
 * Back-pressure (docs/testbed/events.md §1): above 200 events in a second the
 * stream is sampled — one in ten goes out — and each `event` batch says how
 * many were left out. The ring buffer and Run store keep everything.
 */
import type { TestbedSocketMessage } from '@shared/testbed/control';
import type { CoreStatus } from '@shared/testbed/core';
import type { TestbedEvent } from '@shared/testbed/events';

import { silentLogger, type Logger } from '../../lib/log';
import type { ControlService } from '../control/service';
import type { EventBus } from '../events/bus';

interface Socket {
  send(data: string): unknown;
}

const SNAPSHOT_EVENTS = 200;
const FLUSH_MS = 100;
const SAMPLE_ABOVE_PER_SECOND = 200;
const SAMPLE_ONE_IN = 10;

const STATUS_KINDS = new Set(['testbed.core.state', 'testbed.run.started', 'testbed.run.ended']);
/** The periodic push: every core's status is read at most this often. */
const PERIODIC_MS = 1000;
/** A core whose `status()` throws is logged at most this often. */
const WARN_EVERY_MS = 60_000;

/** What the periodic push compares: what a person sees change. */
function fingerprint(status: CoreStatus): string {
  return JSON.stringify([
    status.state,
    status.detail ?? null,
    status.counters,
    status.summary ?? null,
    (status.replicas ?? []).map((replica) => [
      replica.id,
      replica.state,
      replica.detail ?? null,
      replica.counters,
      replica.summary ?? null,
    ]),
  ]);
}

export class TestbedSocketHub {
  private readonly sockets = new Set<Socket>();
  private queue: TestbedEvent[] = [];
  private omitted = 0;
  private windowStart = 0;
  private inWindow = 0;
  private readonly unsubscribe: () => void;
  private readonly timer: ReturnType<typeof setInterval>;
  /** Each core's fingerprint as it last went out. */
  private readonly sent = new Map<string, string>();
  private lastPeriodicAt = 0;
  private readonly warnedAt = new Map<string, number>();

  constructor(
    private readonly control: ControlService,
    private readonly bus: EventBus,
    private readonly log: Logger = silentLogger,
  ) {
    this.unsubscribe = bus.subscribe((event) => this.onEvent(event));
    this.timer = setInterval(() => this.tick(), FLUSH_MS);
    this.timer.unref();
  }

  open(socket: Socket): void {
    this.flush(); // so the snapshot and the increments after it never overlap
    this.sockets.add(socket);
    const status = this.control.status();
    if (this.sockets.size === 1) this.remember(status.cores);
    this.sendTo(socket, {
      type: 'snapshot',
      status,
      events: this.bus.buffered().slice(-SNAPSHOT_EVENTS),
    });
  }

  close(socket: Socket): void {
    this.sockets.delete(socket);
  }

  dispose(): void {
    clearInterval(this.timer);
    this.unsubscribe();
  }

  private tick(): void {
    this.flush();
    const now = Date.now();
    if (this.sockets.size === 0 || now - this.lastPeriodicAt < PERIODIC_MS) return;
    this.lastPeriodicAt = now;
    const changed: CoreStatus[] = [];
    for (const id of this.control.coreIds()) {
      let status: CoreStatus;
      try {
        status = this.control.coreStatus(id);
      } catch (error) {
        if (now - (this.warnedAt.get(id) ?? 0) >= WARN_EVERY_MS) {
          this.warnedAt.set(id, now);
          this.log.warn('core status() threw; skipped in the periodic push', {
            core: id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        continue;
      }
      if (this.sent.get(id) !== fingerprint(status)) changed.push(status);
    }
    if (changed.length > 0) this.broadcast({ type: 'cores', cores: changed });
  }

  /** These statuses went out: the periodic push compares against them. */
  private remember(cores: readonly CoreStatus[]): void {
    for (const status of cores) this.sent.set(status.id, fingerprint(status));
  }

  private onEvent(event: TestbedEvent): void {
    const now = Date.now();
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.inWindow = 0;
    }
    this.inWindow += 1;
    const over = this.inWindow - SAMPLE_ABOVE_PER_SECOND;
    if (over > 0 && over % SAMPLE_ONE_IN !== 0) this.omitted += 1;
    else this.queue.push(event);

    // State changes go out right away, after the events that led to them —
    // but once the change is done: `testbed.run.ended` is emitted while the
    // Run is still open, so the status is read at the end of this tick.
    if (STATUS_KINDS.has(event.kind)) this.pushSoon('status');
    else if (event.kind.startsWith('testbed.lease.')) this.pushSoon('lease');
  }

  private pending = new Set<'status' | 'lease'>();

  private pushSoon(type: 'status' | 'lease'): void {
    if (this.pending.size === 0) queueMicrotask(() => this.pushPending());
    this.pending.add(type);
  }

  private pushPending(): void {
    const types = this.pending;
    this.pending = new Set();
    this.flush();
    if (types.has('status')) this.broadcast({ type: 'status', status: this.control.status() });
    else if (types.has('lease'))
      this.broadcast({ type: 'lease', lease: this.control.lease.view() });
  }

  private flush(): void {
    if (this.queue.length === 0 && this.omitted === 0) return;
    const message: TestbedSocketMessage = {
      type: 'event',
      events: this.queue,
      omitted: this.omitted,
    };
    this.queue = [];
    this.omitted = 0;
    this.broadcast(message);
  }

  private broadcast(message: TestbedSocketMessage): void {
    if (this.sockets.size === 0) return;
    if (message.type === 'status') this.remember(message.status.cores);
    if (message.type === 'cores') this.remember(message.cores);
    const data = JSON.stringify(message);
    for (const socket of this.sockets) socket.send(data);
  }

  private sendTo(socket: Socket, message: TestbedSocketMessage): void {
    socket.send(JSON.stringify(message));
  }
}

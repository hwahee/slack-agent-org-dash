/**
 * The remote worker transport (docs/testbed/external-core-protocol.md §7.2):
 * JSON-RPC over a WebSocket the worker opened to `/testbed/workers`, one
 * message per text frame. The gateway (./workers.ts) feeds it the frames and
 * the close; the core (./external-core.ts) sends requests and closes it.
 */
import type { EventBus } from '../events/bus';
import { JsonRpcPeer } from './rpc';

/** Close codes the glue uses with a worker (protocol §7.2). */
export const WORKER_CLOSE = {
  /** The first message is not `hello`, no `hello` in 5 s, another protocol version, an `initialize` the glue refuses. */
  badHello: 4400,
  /** No such core, or not a worker core. */
  unknownCore: 4404,
  /** Three pings unanswered; the worker may connect again. */
  unresponsive: 4408,
  /** That slot has a live worker, or no slot is free. */
  conflict: 4409,
  /** The testbed is shutting down or the slot is gone: do not reconnect. */
  gone: 4410,
} as const;

/** A WebSocket close reason is at most 123 bytes of UTF-8. */
export function closeReason(text: string): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength <= 123) return text;
  let cut = text.slice(0, 120);
  while (new TextEncoder().encode(`${cut}…`).byteLength > 123) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** `testbed.core.worker.rejected` (protocol §8.1). */
export function workerRejected(
  bus: EventBus,
  rejection: { core?: string; remoteAddress: string; code: number; reason: string },
): void {
  const { core, remoteAddress, code, reason } = rejection;
  bus.emit({
    core: 'testbed',
    kind: 'testbed.core.worker.rejected',
    level: 'warn',
    actor: 'system',
    summary:
      `worker from ${remoteAddress}${core === undefined ? '' : ` for ${core}`} refused (${code}): ${reason}`.slice(
        0,
        200,
      ),
    payload: { ...(core === undefined ? {} : { core }), remoteAddress, code, reason },
  });
}

/** What a worker's socket offers (a `Bun.ServerWebSocket`, or a stand-in in tests). */
export interface WorkerSocket {
  send(text: string): void;
  close(code: number, reason: string): void;
}

/** Who the worker said it is (`hello`) and where it connected from. */
export interface WorkerInfo {
  name: string;
  host: string;
  remoteAddress: string;
}

interface WorkerHandlers {
  notification(method: string, params: unknown): void;
  dropped(reason: string, preview: string): void;
  /** The connection closed (either side). */
  closed: (code: number, reason: string) => void;
}

export class WorkerRpc extends JsonRpcPeer {
  private onClosed: WorkerHandlers['closed'];
  private readonly done: Promise<void>;
  private resolveDone!: () => void;

  constructor(
    private readonly socket: WorkerSocket,
    readonly worker: WorkerInfo,
    handlers: WorkerHandlers,
  ) {
    super(handlers, 'disconnected');
    this.onClosed = handlers.closed;
    this.done = new Promise((resolve) => {
      this.resolveDone = resolve;
    });
  }

  protected write(text: string): void {
    this.socket.send(text);
  }

  /** A text frame from the worker. */
  deliver(text: string): void {
    this.receive(text);
  }

  /** The socket closed (the gateway's `close` handler). */
  closedWith(code: number, reason: string): void {
    if (this.exited) return;
    this.markClosed();
    this.resolveDone();
    this.onClosed(code, reason);
  }

  /** Closes the connection; the `close` handler follows. */
  close(code: number, reason: string): void {
    if (this.exited) return;
    this.socket.close(code, closeReason(reason));
  }

  /** Whether the connection closed within `ms`. */
  async waitClosed(ms: number): Promise<boolean> {
    if (this.exited) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    const ended = await Promise.race([this.done.then(() => true as const), timeout]);
    clearTimeout(timer);
    return ended;
  }
}

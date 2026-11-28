/**
 * `/testbed/workers` (docs/testbed/external-core-protocol.md §7.2): remote
 * workers of `transport: 'worker'` cores connect here over WebSocket. The
 * gateway checks who may connect, waits for `hello` (5 s), hands the worker to
 * its core (which picks the slot) and then passes frames and the close to the
 * worker's rpc. Refusals are close codes with a sentence, each one recorded
 * as `testbed.core.worker.rejected`.
 */
import type { Logger } from '../../lib/log';
import type { EventBus } from '../events/bus';
import { controlTokenOk, type ControlAuth } from '../http/auth';
import type { ExternalCore } from './external-core';
import { PROTOCOL_VERSION } from './initialize';
import { closeReason, WORKER_CLOSE, workerRejected, type WorkerRpc } from './worker-rpc';

/** What a worker's socket carries. */
export interface WorkerSocketData {
  kind: 'worker';
  remoteAddress: string;
  rpc?: WorkerRpc;
  helloTimer?: ReturnType<typeof setTimeout>;
}

type WorkerWebSocket = Bun.ServerWebSocket<WorkerSocketData>;

/** The cores a worker can name: a worker core, a core of another kind, or none. */
export interface WorkerCores {
  workerCore(id: string): ExternalCore | 'not-a-worker-core' | undefined;
}

const HELLO_TIMEOUT_MS = 5000;

export function isLoopback(address: string | undefined): boolean {
  return (
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    (address?.startsWith('127.') ?? false) ||
    (address?.startsWith('::ffff:127.') ?? false)
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class WorkerGateway {
  private readonly sockets = new Set<WorkerWebSocket>();
  private closing = false;

  constructor(
    private readonly cores: WorkerCores,
    private readonly bus: EventBus,
    private readonly log: Logger,
    private readonly auth: ControlAuth,
    private readonly helloTimeoutMs = HELLO_TIMEOUT_MS,
  ) {}

  /**
   * The upgrade request. With a control token: `Authorization: Bearer
   * <token>` or 401. Without one: only from this machine (loopback, not
   * through a proxy) or 403.
   */
  upgrade(
    req: Request,
    server: {
      upgrade(req: Request, options: { data: WorkerSocketData }): boolean;
      requestIP(req: Request): { address: string } | null;
    },
  ): Response | undefined {
    const remoteAddress = server.requestIP(req)?.address ?? 'unknown';
    if (this.auth.controlToken !== undefined) {
      if (!controlTokenOk(req, this.auth)) {
        this.refusedHttp(remoteAddress, 401, 'missing or wrong control token');
        return new Response('Unauthorized: Authorization: Bearer <TESTBED_CONTROL_TOKEN>', {
          status: 401,
        });
      }
    } else if (!isLoopback(remoteAddress) || req.headers.has('x-forwarded-for')) {
      this.refusedHttp(remoteAddress, 403, 'not from this machine and no control token is set');
      return new Response(
        'Forbidden: without TESTBED_CONTROL_TOKEN only workers on this machine may connect',
        { status: 403 },
      );
    }
    const data: WorkerSocketData = { kind: 'worker', remoteAddress };
    return server.upgrade(req, { data })
      ? undefined
      : new Response('WebSocket upgrade required', { status: 426 });
  }

  open(ws: WorkerWebSocket): void {
    if (this.closing) {
      ws.close(WORKER_CLOSE.gone, 'the testbed is shutting down');
      return;
    }
    this.sockets.add(ws);
    ws.data.helloTimer = setTimeout(() => {
      this.refuse(ws, undefined, WORKER_CLOSE.badHello, `no hello within ${this.helloTimeoutMs}ms`);
    }, this.helloTimeoutMs);
  }

  message(ws: WorkerWebSocket, message: string | Buffer): void {
    const text = typeof message === 'string' ? message : message.toString('utf8');
    const { rpc } = ws.data;
    if (rpc) {
      rpc.deliver(text);
      return;
    }
    this.hello(ws, text);
  }

  close(ws: WorkerWebSocket, code: number, reason: string): void {
    clearTimeout(ws.data.helloTimer);
    this.sockets.delete(ws);
    ws.data.rpc?.closedWith(code, reason);
  }

  /** Shutdown: no new workers; those that never said `hello` go now (cores close the rest). */
  dispose(): void {
    this.closing = true;
    for (const ws of this.sockets) {
      if (ws.data.rpc === undefined) {
        clearTimeout(ws.data.helloTimer);
        ws.close(WORKER_CLOSE.gone, 'the testbed is shutting down');
      }
    }
  }

  private hello(ws: WorkerWebSocket, text: string): void {
    clearTimeout(ws.data.helloTimer);
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      message = undefined;
    }
    if (!isObject(message) || message.method !== 'hello' || !isObject(message.params)) {
      this.refuse(ws, undefined, WORKER_CLOSE.badHello, 'the first message must be hello');
      return;
    }
    const { protocolVersion, coreId, replicaId, worker } = message.params;
    const core = typeof coreId === 'string' ? coreId : undefined;
    if (protocolVersion !== PROTOCOL_VERSION) {
      this.refuse(
        ws,
        core,
        WORKER_CLOSE.badHello,
        `protocolVersion ${JSON.stringify(protocolVersion)} is not ${PROTOCOL_VERSION}`,
      );
      return;
    }
    if (
      core === undefined ||
      (replicaId !== undefined && typeof replicaId !== 'string') ||
      !isObject(worker) ||
      typeof worker.name !== 'string' ||
      typeof worker.host !== 'string'
    ) {
      this.refuse(
        ws,
        core,
        WORKER_CLOSE.badHello,
        'hello needs coreId, worker.name and worker.host (strings) and an optional replicaId',
      );
      return;
    }
    const found = this.cores.workerCore(core);
    if (found === undefined || found === 'not-a-worker-core') {
      this.refuse(
        ws,
        core,
        WORKER_CLOSE.unknownCore,
        found === undefined ? `no core ${core}` : `${core} is not a worker core`,
      );
      return;
    }
    const attached = found.attachWorker(
      { send: (frame) => void ws.send(frame), close: (code, reason) => ws.close(code, reason) },
      replicaId,
      { name: worker.name, host: worker.host, remoteAddress: ws.data.remoteAddress },
    );
    if ('refuse' in attached) {
      this.refuse(ws, core, attached.refuse.code, attached.refuse.reason);
      return;
    }
    ws.data.rpc = attached.rpc;
  }

  private refuse(
    ws: WorkerWebSocket,
    core: string | undefined,
    code: number,
    reason: string,
  ): void {
    workerRejected(this.bus, {
      ...(core === undefined ? {} : { core }),
      remoteAddress: ws.data.remoteAddress,
      code,
      reason,
    });
    ws.close(code, closeReason(reason));
  }

  private refusedHttp(remoteAddress: string, status: number, reason: string): void {
    this.log.warn('worker connection refused', { remoteAddress, status, reason });
    workerRejected(this.bus, { remoteAddress, code: status, reason });
  }
}

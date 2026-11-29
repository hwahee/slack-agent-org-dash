/**
 * The transports to an external core (docs/testbed/external-core-protocol.md §3, §7).
 *
 * `JsonRpcPeer` is the protocol side both share: JSON-RPC 2.0, requests glue →
 * core only, the core sends notifications back, a message that is not
 * JSON-RPC is dropped and reported.
 *
 * `StdioRpc`: NDJSON over a child process's stdio, one message per line, at
 * most 1 MiB. stdout carries the protocol alone; stderr is passed on line by
 * line. The remote worker transport (WebSocket) is `WorkerRpc` (./worker-rpc.ts).
 */

/** Longest stdout line read as a message. */
const MAX_LINE_BYTES = 1024 * 1024;

interface PeerHandlers {
  /** A notification from the core (`event`, `fault`, `state`, `log`). */
  notification(method: string, params: unknown): void;
  /** Something that was not a message (not JSON-RPC, or over 1 MiB). */
  dropped(reason: string, preview: string): void;
}

export interface RpcHandlers extends PeerHandlers {
  stderr(line: string): void;
  /** The process ended (whoever asked for it). */
  exit(code: number | null, signal: string | null): void;
}

/** The core answered with a JSON-RPC error. */
export class RpcRequestError extends Error {
  override readonly name = 'RpcRequestError';
  constructor(
    readonly method: string,
    readonly rpcCode: number,
    message: string,
    readonly data: unknown,
  ) {
    super(message);
  }
}

/** No answer within the time allowed. */
export class RpcTimeoutError extends Error {
  override readonly name = 'RpcTimeoutError';
  constructor(
    readonly method: string,
    readonly timeoutMs: number,
  ) {
    super(`${method}: no answer within ${timeoutMs}ms`);
  }
}

/** The process ended (stdio) or the worker's connection closed before it answered. */
export class RpcClosedError extends Error {
  override readonly name = 'RpcClosedError';
  constructor(
    readonly method: string,
    readonly how: 'exited' | 'disconnected' = 'exited',
  ) {
    super(
      how === 'exited'
        ? `${method}: the core process ended before answering`
        : `${method}: the worker disconnected before answering`,
    );
  }
}

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const NEWLINE = 0x0a;

/** Splits a byte stream into lines, giving up on (and reporting) lines over the limit. */
async function readLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
  onTooLong: (preview: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let parts: Uint8Array[] = [];
  let length = 0;
  let skipping = false;
  for await (const chunk of stream) {
    let start = 0;
    for (let index = chunk.indexOf(NEWLINE); index !== -1; index = chunk.indexOf(NEWLINE, start)) {
      const piece = chunk.subarray(start, index);
      start = index + 1;
      if (skipping) {
        skipping = false;
        continue;
      }
      if (length + piece.byteLength > MAX_LINE_BYTES) {
        onTooLong(decoder.decode(parts[0]?.subarray(0, 80) ?? piece.subarray(0, 80)));
      } else {
        parts.push(piece);
        onLine(decoder.decode(Buffer.concat(parts)));
      }
      parts = [];
      length = 0;
    }
    const rest = chunk.subarray(start);
    if (skipping || rest.byteLength === 0) continue;
    if (length + rest.byteLength > MAX_LINE_BYTES) {
      onTooLong(decoder.decode((parts[0] ?? rest).subarray(0, 80)));
      parts = [];
      length = 0;
      skipping = true;
      continue;
    }
    // Copy: the stream may reuse the chunk's memory.
    parts.push(rest.slice());
    length += rest.byteLength;
  }
}

/** JSON-RPC 2.0 with an external core, whatever carries the messages. */
export abstract class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;

  protected constructor(
    private readonly peerHandlers: PeerHandlers,
    private readonly closedAs: 'exited' | 'disconnected',
  ) {}

  /** Sends one serialized message; failures end the request by its timeout or the close. */
  protected abstract write(text: string): void;

  /** The transport is gone: no more requests, every one still waiting fails. */
  get exited(): boolean {
    return this.closed;
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new RpcClosedError(method, this.closedAs));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcTimeoutError(method, timeoutMs));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        this.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RpcClosedError(method, this.closedAs));
      }
    });
  }

  /** One message as text (a stdout line, a WebSocket frame). */
  protected receive(text: string): void {
    if (text.trim() === '') return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.peerHandlers.dropped('not JSON', text.slice(0, 80));
      return;
    }
    if (
      typeof message !== 'object' ||
      message === null ||
      (message as { jsonrpc?: unknown }).jsonrpc !== '2.0'
    ) {
      this.peerHandlers.dropped('not JSON-RPC 2.0', text.slice(0, 80));
      return;
    }
    const { id, method, params, result, error } = message as {
      id?: unknown;
      method?: unknown;
      params?: unknown;
      result?: unknown;
      error?: { code?: unknown; message?: unknown; data?: unknown };
    };
    if (typeof method === 'string' && id === undefined) {
      this.peerHandlers.notification(method, params);
      return;
    }
    if (typeof id !== 'number') {
      this.peerHandlers.dropped('neither a response nor a notification', text.slice(0, 80));
      return;
    }
    const pending = this.pending.get(id);
    if (!pending) return; // Answered after its timeout.
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (error !== undefined) {
      pending.reject(
        new RpcRequestError(
          pending.method,
          typeof error.code === 'number' ? error.code : -32_603,
          typeof error.message === 'string' ? error.message : 'error',
          error.data,
        ),
      );
    } else {
      pending.resolve(result);
    }
  }

  protected markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(new RpcClosedError(pending.method, this.closedAs));
    }
  }
}

export class StdioRpc extends JsonRpcPeer {
  readonly done: Promise<void>;

  private constructor(
    private readonly process: Bun.Subprocess<'pipe', 'pipe', 'pipe'>,
    handlers: RpcHandlers,
  ) {
    super(handlers, 'exited');
    const stdout = readLines(
      process.stdout,
      (line) => this.receive(line),
      (preview) => handlers.dropped(`line over ${MAX_LINE_BYTES} bytes`, preview),
    );
    const stderr = readLines(
      process.stderr,
      (line) => handlers.stderr(line),
      (preview) => handlers.stderr(`${preview}… (line over ${MAX_LINE_BYTES} bytes)`),
    );
    this.done = (async () => {
      await process.exited;
      await Promise.allSettled([stdout, stderr]);
      this.markClosed();
      handlers.exit(process.exitCode, process.signalCode);
    })();
  }

  /** Starts the process. Throws (e.g. `code: 'ENOENT'`) when it cannot. */
  static spawn(
    command: readonly string[],
    options: { cwd: string; env: Record<string, string>; handlers: RpcHandlers },
  ): StdioRpc {
    const process = Bun.spawn([...command], {
      cwd: options.cwd,
      env: options.env,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return new StdioRpc(process, options.handlers);
  }

  get pid(): number {
    return this.process.pid;
  }

  protected write(text: string): void {
    // A pipe the process has closed fails here or later; either way the
    // request ends by its timeout or by the process's exit.
    void Promise.resolve(this.process.stdin.write(`${text}\n`)).catch(() => undefined);
    void Promise.resolve(this.process.stdin.flush()).catch(() => undefined);
  }

  kill(signal: 'SIGTERM' | 'SIGKILL'): void {
    if (!this.exited) this.process.kill(signal);
  }

  /** Whether the process ended within `ms`. */
  async waitExit(ms: number): Promise<boolean> {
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

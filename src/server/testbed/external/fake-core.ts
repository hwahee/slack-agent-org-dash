/**
 * A fake external core for the common runtime's tests (docs/spec.md §11 P4, M21).
 * Run with `bun`: over stdio (the glue spawns it), or as a remote worker with
 * `--worker <ws url>` (it connects to `/testbed/workers` itself).
 * `<CORE_ID>_MODE` (e.g. `FAKE_MODE`) picks a misbehaviour:
 *
 *   (`<CORE_ID>_MODE_R1` sets one replica's mode)
 *
 *   normal             speaks the protocol; action `echo {text}` → `{ text, replica }`
 *   crash-after-start  answers `start`, then exits with code 3
 *   hang-status        never answers `status`
 *   bad-stdout         writes a non-protocol line and a line over 1 MiB to stdout
 *   wrong-kind         answers `initialize` with another `kind`
 *   reserved-field     puts `replicas` in its config schema
 *   slow-action        answers actions after `<CORE_ID>_SLOW_MS` (default 1500)
 *   ignore-shutdown    answers `shutdown` but stays (and ignores SIGTERM)
 *   print-env          sends the names of its environment variables as an event
 *
 * More actions for tests: `emit`, `fault`, `fail {code}`, `stderr {line}`, `seen`,
 * `log {msg, level}` (a `log` notification), `drop` (worker: closes its connection).
 *
 * As a worker (`--worker ws://host:port/testbed/workers`):
 *
 *   FAKE_WORKER_CORE     the coreId in `hello` (default `fake`)
 *   FAKE_WORKER_REPLICA  the replicaId in `hello` (default: none, the glue picks)
 *   FAKE_WORKER_NAME     worker.name (default `fake-<pid>`)
 *   FAKE_WORKER_TOKEN    sent as `Authorization: Bearer …`
 *   FAKE_HELLO           normal | not-hello (another message first) | silent | bad-version
 *   FAKE_RECONNECT=1     after a close (not 44xx refusals or 4410), connect again to the same slot
 *
 * It prints `SHUTDOWN` when asked to shut down (and waits for the glue to
 * close), `CLOSED <code> <reason>` when the connection closes, and exits
 * unless it reconnects.
 */
import { setTimeout as sleep } from 'node:timers/promises';

import { fakeInitializeResult } from './fake-core-spec';

interface Request {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

const env = process.env;
let coreId = 'fake';
let replicaId = 'r0';
let replicaIndex = 0;
let mode = 'normal';
let running = false;
let calls = 0;
let config: Record<string, unknown> = {};
const seeds: string[] = [];
const runIds: (string | null)[] = [];

const workerAt = process.argv.indexOf('--worker');
const workerUrl = workerAt === -1 ? undefined : process.argv[workerAt + 1];
let socket: WebSocket | undefined;

function send(message: Record<string, unknown>): void {
  const text = JSON.stringify({ jsonrpc: '2.0', ...message });
  if (workerUrl === undefined) process.stdout.write(`${text}\n`);
  else socket?.send(text);
}

function notify(method: string, params: Record<string, unknown>): void {
  send({ method, params });
}

function prefix(id: string): string {
  return id.toUpperCase().replaceAll('-', '_');
}

async function action(name: string, input: Record<string, unknown>): Promise<unknown> {
  if (name === 'drop') {
    // Not slowed down: the test drops the connection while another action waits.
    setTimeout(() => socket?.close(4000, 'dropped on purpose'), 10);
    return new Promise(() => undefined);
  }
  if (mode === 'slow-action') await sleep(Number(env[`${prefix(coreId)}_SLOW_MS`] ?? 1500));
  switch (name) {
    case 'echo':
      return { text: input.text, replica: replicaId };
    case 'emit':
      notify('event', {
        kind: typeof input.kind === 'string' ? input.kind : `${coreId}.thing.happened`,
        level: typeof input.level === 'string' ? input.level : 'info',
        summary: `${replicaId} emitted`,
        payload: { replicaIndex, authorization: 'Bearer sk-secret-value-123' },
        correlationId: 'c-1',
      });
      return {};
    case 'fault':
      notify('fault', {
        ruleId: 'f1',
        effects: { disconnect: true },
        selector: { connId: 'c-1' },
        correlationId: 'c-1',
      });
      return {};
    case 'fail':
      throw Object.assign(new Error(`failed on purpose with ${String(input.code)}`), {
        code: String(input.code),
      });
    case 'stderr':
      process.stderr.write(`${String(input.line)}\n`);
      return {};
    case 'seen':
      return { seeds, runIds };
    case 'log':
      notify('log', {
        level: typeof input.level === 'string' ? input.level : 'info',
        msg: String(input.msg),
      });
      return {};

    default:
      throw Object.assign(new Error(`no action ${name}`), { code: 'NO_ACTION' });
  }
}

async function handle(request: Request): Promise<unknown> {
  const { method, params } = request;
  calls += 1;
  switch (method) {
    case 'initialize':
      coreId = String(params.coreId);
      replicaId = String(params.replicaId);
      replicaIndex = Number(params.replicaIndex);
      // `<ID>_MODE_R1` gives one replica its own mode.
      mode =
        env[`${prefix(coreId)}_MODE_${replicaId.toUpperCase()}`] ??
        env[`${prefix(coreId)}_MODE`] ??
        'normal';
      seeds.push(String(params.seed));
      runIds.push((params.runId as string | null) ?? null);
      if (mode === 'ignore-shutdown') process.on('SIGTERM', () => undefined);
      return fakeInitializeResult(mode, coreId, env);
    case 'applyConfig':
      config = (params.config as Record<string, unknown> | undefined) ?? {};
      return { result: 'applied' };
    case 'start':
      running = true;
      if (mode === 'crash-after-start') {
        setTimeout(() => {
          process.stderr.write('crashing on purpose\n');
          process.exit(3);
        }, 50);
      }
      return {};
    case 'stop':
      running = false;
      return {};
    case 'reset':
      calls = 0;
      return {};
    case 'status':
      if (mode === 'hang-status') return new Promise(() => undefined);
      return {
        state: running ? 'running' : 'stopped',
        endpoints: [
          { name: 'main', protocol: 'tcp', url: `tcp://127.0.0.1:${9000 + replicaIndex}` },
        ],
        counters: { calls, limit: Number(config.limit ?? 0) },
      };
    case 'action':
      return action(
        String(params.name),
        (params.input as Record<string, unknown> | undefined) ?? {},
      );
    case 'runChanged':
      seeds.push(String(params.seed));
      runIds.push((params.runId as string | null) ?? null);
      return {};
    case 'shutdown':
      if (workerUrl !== undefined) {
        // A worker waits for the glue to close the connection (4410).
        console.log('SHUTDOWN');
        return {};
      }
      if (mode !== 'ignore-shutdown') setTimeout(() => process.exit(0), 10);
      return {};
    default:
      throw Object.assign(new Error(`unknown method ${method}`), { code: 'NO_METHOD' });
  }
}

function afterInitialize(): void {
  if (mode === 'bad-stdout') {
    process.stdout.write('this is not JSON-RPC\n');
    process.stdout.write(`${'x'.repeat(1024 * 1024 + 10)}\n`);
  }
  if (mode === 'print-env') {
    notify('event', {
      kind: `${coreId}.env.listed`,
      summary: 'environment variable names',
      payload: { names: Object.keys(env).sort() },
    });
  }
}

function reply(request: Request): void {
  void handle(request).then(
    (result) => {
      send({ id: request.id, result });
      if (request.method === 'initialize') afterInitialize();
    },
    (error: unknown) => {
      const code = (error as { code?: string }).code ?? 'INTERNAL';
      send({
        id: request.id,
        error: {
          code: -32_000,
          message: error instanceof Error ? error.message : String(error),
          data: { code },
        },
      });
    },
  );
}

/** Refusals and "gone": the glue said not to come back. */
const FINAL_CLOSE = new Set([4400, 4404, 4409, 4410]);

function connect(url: string, slot: string | undefined): void {
  const token = env.FAKE_WORKER_TOKEN;
  // Bun's WebSocket takes `{ headers }` as its second argument (the DOM type does not say so).
  const options = { headers: token === undefined ? {} : { authorization: `Bearer ${token}` } };
  const ws = new WebSocket(url, options as unknown as string[]);
  socket = ws;
  ws.addEventListener('open', () => {
    const hello = env.FAKE_HELLO ?? 'normal';
    if (hello === 'silent') return;
    if (hello === 'not-hello') {
      ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'log', params: { msg: 'hi' } }));
      return;
    }
    ws.send(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'hello',
        params: {
          protocolVersion: hello === 'bad-version' ? '0' : '1',
          coreId: env.FAKE_WORKER_CORE ?? 'fake',
          ...(slot === undefined ? {} : { replicaId: slot }),
          worker: { name: env.FAKE_WORKER_NAME ?? `fake-${process.pid}`, host: 'fake-host' },
        },
      }),
    );
  });
  ws.addEventListener('message', (event) => {
    reply(JSON.parse(String(event.data)) as Request);
  });
  ws.addEventListener('close', (event) => {
    console.log(`CLOSED ${event.code} ${event.reason}`);
    if (env.FAKE_RECONNECT === '1' && !FINAL_CLOSE.has(event.code)) {
      // Back to the slot it had (or the one it asked for).
      setTimeout(() => connect(url, replicaId), 200);
      return;
    }
    process.exit(0);
  });
}

async function main(): Promise<void> {
  if (workerUrl !== undefined) {
    connect(workerUrl, env.FAKE_WORKER_REPLICA);
    return;
  }
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim() === '') continue;
      reply(JSON.parse(line) as Request);
    }
  }
}

await main();

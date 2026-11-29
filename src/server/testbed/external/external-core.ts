/**
 * An external core as the core host sees it
 * (docs/testbed/external-core-protocol.md): its replicas — processes it
 * spawned (stdio) or slots remote workers connect to (worker) — what their
 * `initialize` said, its config (the core's part checked with the core's
 * schema, the glue's part with §2.1), its state, and every request and
 * notification in between.
 */
import type {
  CoreEndpoint,
  CoreKind,
  CoreState,
  CoreSummary,
  FaultKind,
  ReplicaStatus,
} from '@shared/testbed/core';
import type { Actor, Caller, EventLevel } from '@shared/testbed/events';
import { faultRulesIssues, type FaultRule } from '@shared/testbed/faults';
import type { UtcIsoString } from '@shared/time';
import { ValidationError, type ValidationIssue } from '@shared/validation';

import { NotFoundError } from '../../lib/errors';
import type { Logger } from '../../lib/log';
import { publicCaller } from '../control/caller';
import type { BaseCoreConfig } from '../core';
import { schemaKeys, unknownConfigKeys } from '../config-keys';
import { TestbedError } from '../errors';
import type { EventBus } from '../events/bus';
import { redactText } from '../redact';
import type { RunManager } from '../runs/runs';
import {
  GLUE_KEYS,
  glueConfigValidator,
  glueDefaults,
  processEnv,
  type ExternalCoreDefinition,
  type GlueConfig,
} from './define';
import { fromCoreCall } from './errors';
import { checkInitialize, PROTOCOL_VERSION, type CoreSpec } from './initialize';
import { StdioRpc } from './rpc';
import {
  WORKER_CLOSE,
  WorkerRpc,
  workerRejected,
  type WorkerInfo,
  type WorkerSocket,
} from './worker-rpc';

/** stderr lines (stdio) or `log` notifications (worker) kept per replica (protocol §7). */
const STDERR_KEPT = 50;
const WAITING = 'waiting for worker';
/** stderr lines in `testbed.core.process.exited` (protocol §8). */
const STDERR_ON_EXIT = 20;
/** Missed pings in a row before a replica counts as unresponsive. */
const MISSES_ALLOWED = 3;
const RESTART_MAX_MS = 30_000;
const CORE_STATES: readonly CoreState[] = [
  'idle',
  'starting',
  'running',
  'stopping',
  'stopped',
  'error',
];
const ACTORS: readonly Actor[] = ['product', 'human', 'agent', 'ci', 'system'];
const LEVELS: readonly EventLevel[] = ['debug', 'info', 'warn', 'error'];
/** The overall state is the first of these any replica is in (protocol §6). */
const PRECEDENCE: readonly CoreState[] = [
  'error',
  'starting',
  'stopping',
  'stopped',
  'idle',
  'running',
];

export interface ExternalCoreDeps {
  bus: EventBus;
  runs: RunManager;
  log: Logger;
  /** Where `<CORE_ID>_*` and the passed-through variables come from. */
  env: Record<string, string | undefined>;
  /** The processes' working directory (the repository root). */
  cwd: string;
  /**
   * Supervisor timings (protocol §8). Not config fields: tests shorten them.
   * `restartBackoffMs` is the first wait (default 1 s, doubling to 30 s);
   * `stableMs` is how long a replica runs, answering its pings, before its
   * restart count goes back to 0 (default 60 s).
   */
  timing?: { restartBackoffMs?: number; stableMs?: number };
  /** A worker slot disconnected this long → `testbed.core.worker.missing` (`TESTBED_WORKER_GRACE_SEC`, default 30 s). */
  workerGraceMs?: number;
  /** A replica's counters or endpoints changed (the WS hub pushes the status). */
  onStatusChanged?: () => void;
}

/** After an event, the replica's status is read again at most this often. */
const EVENT_REFRESH_MS = 250;

interface Replica {
  id: string;
  index: number;
  state: CoreState;
  detail?: string;
  rpc?: StdioRpc | WorkerRpc;
  pid?: number;
  /** The worker on this slot (worker transport). */
  worker?: WorkerInfo;
  /** Runs out `workerGraceMs` after a disconnect (worker transport). */
  graceTimer?: ReturnType<typeof setTimeout>;
  /** When the worker on this slot connected, or since when the slot has had none (worker transport). */
  workerSince: number;
  /** The process got `initialize` and `applyConfig` right. */
  ready: boolean;
  /** The glue asked it to end (shutdown, kill) — its exit is expected. */
  ending: boolean;
  stderr: string[];
  endpoints: CoreEndpoint[];
  counters: Record<string, number>;
  /** The last `status` answer's `summary`, if it had one. */
  summary?: CoreSummary;
  ping?: ReturnType<typeof setInterval>;
  /** A `status` ping is out. */
  pinging: boolean;
  /** Pings missed in a row. */
  misses: number;
  lastPingMs?: number;
  /** Restarts since it last ran stably. */
  restarts: number;
  /** Bring the replica back to `running` after a restart. */
  resume: boolean;
  restartTimer?: ReturnType<typeof setTimeout>;
  /** `performance.now()` when it last became `running`. */
  runningSince?: number;
  /** A status read after an event is due. */
  refreshTimer?: ReturnType<typeof setTimeout>;
}

function errorDetail(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error instanceof Error ? `${error.code}: ${error.message}` : error.code;
  }
  return error instanceof Error ? error.message : String(error);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The fault kinds a rule uses. */
function kindsOf(rule: Record<string, unknown>): FaultKind[] {
  const kinds: FaultKind[] = [];
  if (rule.delayMs !== undefined) kinds.push('delay');
  if (rule.error !== undefined) kinds.push('error');
  if (rule.disconnect === true) kinds.push('disconnect');
  if (rule.corrupt === true) kinds.push('corrupt');
  return kinds;
}

export class ExternalCore {
  readonly id: string;
  readonly kind: CoreKind;
  readonly title: string;
  readonly transport: 'stdio' | 'worker';
  /**
   * Worker transport: what `start`/`stop` last asked for, so a slot a worker
   * fills later catches up (`null`: the config's `autoStart`).
   */
  private desired: 'running' | 'stopped' | null = null;
  private spec: CoreSpec | null = null;
  /** The core's part of the config, checked with its schema; `null` until the first `initialize`. */
  private coreConfig: Record<string, unknown> | null = null;
  private glue: GlueConfig;
  private replicas: Replica[] = [];
  private overall: CoreState = 'idle';
  private initProblem: string | undefined;

  constructor(
    readonly definition: ExternalCoreDefinition,
    private readonly deps: ExternalCoreDeps,
  ) {
    this.id = definition.id;
    this.kind = definition.kind;
    this.title = definition.title;
    this.transport = definition.transport;
    this.glue = glueDefaults(definition.id, deps.env);
    this.replicas = Array.from({ length: this.glue.replicas }, (_, index) =>
      this.makeReplica(index),
    );
  }

  private get backoffMs(): number {
    return this.deps.timing?.restartBackoffMs ?? 1000;
  }

  private get stableMs(): number {
    return this.deps.timing?.stableMs ?? 60_000;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /** Boot: every replica spawned, initialized and configured (not started). Worker slots just wait. */
  async init(): Promise<void> {
    if (this.transport === 'worker') return;
    for (const replica of this.replicas) await this.bringUp(replica);
  }

  /** Whether the config says to start at boot. */
  autoStart(): boolean {
    return this.coreConfig?.autoStart === true;
  }

  /**
   * Starts every replica. A replica that is down (failed, gave up restarting,
   * `restart: 'never'`) is spawned again with its restart count at 0. A
   * changed `replicas` takes effect here: new replicas are spawned, extra
   * ones (highest number first) get `shutdown`.
   */
  async start(): Promise<void> {
    await this.resize();
    if (this.transport === 'worker') {
      // Slots without a worker start when one connects.
      this.desired = 'running';
      for (const replica of this.replicas) await this.startReplica(replica);
      return;
    }
    for (const replica of this.replicas) {
      if (!replica.ready) {
        clearTimeout(replica.restartTimer);
        replica.restartTimer = undefined;
        replica.restarts = 0;
        if (!(await this.bringUp(replica))) continue;
      }
      await this.startReplica(replica);
    }
  }

  async stop(): Promise<void> {
    if (this.transport === 'worker') this.desired = 'stopped';
    for (const replica of this.replicas) replica.resume = false;
    for (const replica of this.replicas) {
      if (replica.state !== 'running' || !replica.ready) continue;
      this.setReplicaState(replica, 'stopping');
      try {
        await this.call(replica, 'stop', {});
        this.setReplicaState(replica, 'stopped');
        void this.refresh(replica);
      } catch (error) {
        this.setReplicaState(
          replica,
          'error',
          errorDetail(fromCoreCall(this.id, replica.id, error)),
        );
      }
    }
  }

  async reset(): Promise<void> {
    for (const replica of this.liveReplicas()) {
      await this.call(replica, 'reset', {}).catch((error: unknown) => {
        throw fromCoreCall(this.id, replica.id, error);
      });
      void this.refresh(replica);
    }
  }

  /** The Run changed: every replica gets its own seed `<seed>:<replicaId>` (protocol §4.3). */
  async runChanged(runId: string | null, seed: string): Promise<void> {
    await Promise.all(
      this.liveReplicas().map((replica) =>
        this.call(replica, 'runChanged', { runId, seed: `${seed}:${replica.id}` }).catch(
          (error: unknown) => {
            this.deps.log.warn('external core runChanged failed', {
              core: this.id,
              replica: replica.id,
              error: errorDetail(error),
            });
          },
        ),
      ),
    );
  }

  /**
   * Server shutdown (protocol §8): `shutdown`, then SIGTERM, then SIGKILL;
   * a worker gets `shutdown` and, `shutdownGraceMs` later, the close 4410.
   */
  async shutdown(): Promise<void> {
    for (const replica of this.replicas) this.stopTimers(replica);
    await Promise.all(
      this.replicas.map((replica) => this.endProcess(replica, 'the testbed is shutting down')),
    );
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  state(): { state: CoreState; detail?: string } {
    const detail =
      this.overall === 'error'
        ? (this.replicas.find((replica) => replica.state === 'error')?.detail ?? this.initProblem)
        : undefined;
    return { state: this.overall, ...(detail === undefined ? {} : { detail }) };
  }

  status(): {
    endpoints: CoreEndpoint[];
    counters: Record<string, number>;
    summary?: CoreSummary;
    replicas: ReplicaStatus[];
  } {
    const counters: Record<string, number> = {};
    for (const replica of this.replicas) {
      for (const [name, value] of Object.entries(replica.counters)) {
        counters[name] = (counters[name] ?? 0) + value;
      }
    }
    // One replica: its summary is the core's. Several: each replica's own.
    const only = this.replicas.length === 1 ? this.replicas[0]?.summary : undefined;
    return {
      endpoints: this.replicas.flatMap((replica) => replica.endpoints),
      counters,
      ...(only === undefined ? {} : { summary: { ...only } }),
      replicas: this.replicas.map((replica) => this.replicaStatus(replica)),
    };
  }

  private replicaStatus(replica: Replica): ReplicaStatus {
    return {
      id: replica.id,
      state: replica.state,
      ...(replica.detail === undefined ? {} : { detail: replica.detail }),
      ...(replica.pid === undefined || !(replica.rpc instanceof StdioRpc) || replica.rpc.exited
        ? {}
        : { pid: replica.pid }),
      restarts: replica.restarts,
      ...(replica.lastPingMs === undefined ? {} : { lastPingMs: replica.lastPingMs }),
      counters: { ...replica.counters },
      ...(replica.summary === undefined ? {} : { summary: { ...replica.summary } }),
      endpoints: replica.endpoints.map((endpoint) => ({ ...endpoint })),
      ...this.workerOf(replica),
    };
  }

  /** A worker slot: the worker on it, or since when it has waited for one. */
  private workerOf(replica: Replica): Pick<ReplicaStatus, 'worker' | 'waitingSince'> {
    if (this.transport !== 'worker') return {};
    const since = new Date(replica.workerSince).toISOString() as UtcIsoString;
    const rpc = replica.rpc;
    if (rpc instanceof WorkerRpc && !rpc.exited) {
      const { name, host, remoteAddress } = rpc.worker;
      return { worker: { name, host, remoteAddress, connectedAt: since } };
    }
    return { waitingSince: since };
  }

  getConfig(): BaseCoreConfig & GlueConfig {
    const core = this.coreConfig ?? {
      autoStart: this.kind === 'passive',
      eventLevel: 'info',
      faults: [],
    };
    return structuredClone({ ...core, ...this.glue }) as BaseCoreConfig & GlueConfig;
  }

  /** For the manifest: exactly what `initialize` said (nothing before it succeeds). */
  describe(): {
    configSchema: Record<string, unknown>;
    actions: {
      name: string;
      title: string;
      description: string;
      mutating: boolean;
      surfaces: ('rest' | 'mcp' | 'ui')[];
      inputSchema: Record<string, unknown>;
    }[];
    faults: FaultKind[];
  } {
    const spec = this.spec;
    if (!spec) return { configSchema: {}, actions: [], faults: [] };
    return {
      configSchema: structuredClone(spec.configSchema),
      actions: Object.entries(spec.actions).map(([name, action]) => ({
        name,
        title: action.title,
        description: action.description,
        mutating: action.mutating,
        surfaces: [...action.surfaces],
        inputSchema: structuredClone(action.inputSchema),
      })),
      faults: [...spec.faults],
    };
  }

  /** Whether the action needs the lease (`undefined` for an unknown action). */
  actionMutating(name: string): boolean | undefined {
    return this.spec?.actions[name]?.mutating;
  }

  /** stderr lines (stdio) or `log` notifications (worker) kept per replica (masked). */
  logs(): { replica: string; lines: string[] }[] {
    return this.replicas.map((replica) => ({ replica: replica.id, lines: [...replica.stderr] }));
  }

  // ── Config ────────────────────────────────────────────────────────────────

  /**
   * A partial patch: glue fields checked against protocol §2.1, the rest
   * against the core's own schema. Stored either way; `restart-required`
   * when a replica says so or `replicas` changed.
   */
  async setConfig(patch: Record<string, unknown>): Promise<'applied' | 'restart-required'> {
    const gluePatch: Record<string, unknown> = {};
    const corePatch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if ((GLUE_KEYS as readonly string[]).includes(key)) gluePatch[key] = value;
      else corePatch[key] = value;
    }
    const glue = glueConfigValidator.parse({ ...this.glue, ...gluePatch });
    let core = this.coreConfig;
    if (Object.keys(corePatch).length > 0) {
      if (this.transport === 'worker' && !this.spec) {
        throw new TestbedError(
          'CORE_NOT_RUNNING',
          `코어(${this.id})의 워커가 아직 붙지 않음. 워커가 /testbed/workers에 붙으면 설정 스키마를 알게 되므로 그 뒤 다시 시도`,
          { core: this.id, state: this.overall },
        );
      }
      if (!this.spec || !core) {
        throw new ValidationError([
          {
            path: '',
            message: `the config schema of ${this.id} is unknown until its process initializes (${this.initProblem ?? 'not started'})`,
            code: 'not_initialized',
          },
        ]);
      }
      const unknown = unknownConfigKeys(corePatch, [
        ...schemaKeys(this.spec.configSchema),
        ...GLUE_KEYS,
      ]);
      if (unknown.length > 0) throw new ValidationError(unknown);
      core = this.validateCore({ ...core, ...corePatch });
    }
    const replicasChanged = glue.replicas !== this.glue.replicas;
    const pingChanged = glue.pingIntervalMs !== this.glue.pingIntervalMs;
    this.glue = glue;
    if (pingChanged) for (const replica of this.liveReplicas()) this.startPing(replica);
    if (core === this.coreConfig) return replicasChanged ? 'restart-required' : 'applied';
    this.coreConfig = core;
    let result: 'applied' | 'restart-required' = replicasChanged ? 'restart-required' : 'applied';
    for (const replica of this.liveReplicas()) {
      try {
        const answer = await this.call(replica, 'applyConfig', { config: core });
        if (isObject(answer) && answer.result === 'restart-required') result = 'restart-required';
      } catch (error) {
        throw fromCoreCall(this.id, replica.id, error);
      }
    }
    return result;
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  /**
   * Runs an action (protocol §6). With `replica` (or an input property
   * `replica`) only on that replica; otherwise on every replica — the output
   * as is for one replica, `{ r0: …, r1: … }` for more, where a replica that
   * failed holds `{ error: { code, message } }` and the call still succeeds.
   */
  async invokeAction(
    name: string,
    input: unknown,
    caller: Caller,
    replicaId?: string,
  ): Promise<unknown> {
    const action = this.spec?.actions[name];
    if (!action) throw new NotFoundError('action', `${this.id}.${name}`);
    let target = replicaId;
    let rest = input ?? {};
    if (target === undefined && isObject(rest) && typeof rest.replica === 'string') {
      const { replica, ...others } = rest;
      target = replica;
      rest = others;
    }
    const parsed = action.input.parse(rest);
    const replicas =
      target === undefined
        ? this.replicas
        : this.replicas.filter((replica) => replica.id === target);
    if (target !== undefined && replicas.length === 0) {
      throw new ValidationError([
        {
          path: 'replica',
          message: `no replica ${target} (${this.replicas.map((replica) => replica.id).join(', ')})`,
          code: 'unknown_replica',
        },
      ]);
    }
    const notRunning = replicas.find((replica) => replica.state !== 'running');
    if (notRunning) {
      throw new TestbedError(
        'CORE_NOT_RUNNING',
        `코어(${this.id})의 복제(${notRunning.id})가 running 상태가 아님(지금 ${notRunning.state}). start 후 다시 시도`,
        { core: this.id, replica: notRunning.id, state: notRunning.state },
      );
    }

    const runOne = async (replica: Replica): Promise<unknown> => {
      let output: unknown;
      try {
        output = await this.call(replica, 'action', {
          name,
          input: parsed,
          caller: publicCaller(caller),
        });
      } catch (error) {
        throw fromCoreCall(this.id, replica.id, error);
      }
      const checked = action.output.safeParse(output);
      if (!checked.ok) {
        throw new TestbedError(
          'CORE_ERROR',
          `코어 ${this.id}의 액션 ${name} 출력이 outputSchema와 맞지 않음`,
          { core: this.id, replica: replica.id, coreCode: 'BAD_OUTPUT', issues: checked.issues },
        );
      }
      return checked.value;
    };

    const [only] = replicas;
    if (only && (target !== undefined || this.replicas.length === 1)) return runOne(only);
    const outcomes = await Promise.all(
      replicas.map(async (replica) => {
        try {
          return [replica.id, await runOne(replica)] as const;
        } catch (error) {
          const code =
            error instanceof TestbedError
              ? error.code
              : error instanceof ValidationError
                ? 'VALIDATION_ERROR'
                : 'CORE_ERROR';
          const message = error instanceof Error ? error.message : String(error);
          return [replica.id, { error: { code, message } }] as const;
        }
      }),
    );
    return Object.fromEntries(outcomes);
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private makeReplica(index: number): Replica {
    return {
      id: `r${index}`,
      index,
      state: 'idle',
      ...(this.transport === 'worker' ? { detail: WAITING } : {}),
      ready: false,
      ending: false,
      stderr: [],
      endpoints: [],
      counters: {},
      pinging: false,
      misses: 0,
      restarts: 0,
      resume: false,
      workerSince: Date.now(),
    };
  }

  /** Grows or shrinks the replica list to `replicas` (protocol §6). */
  private async resize(): Promise<void> {
    const wanted = this.glue.replicas;
    if (wanted === this.replicas.length) return;
    if (wanted < this.replicas.length) {
      const extra = this.replicas.slice(wanted).reverse();
      this.replicas = this.replicas.slice(0, wanted);
      for (const replica of extra) {
        this.stopTimers(replica);
        await this.endProcess(replica, `replicas is now ${wanted}: slot ${replica.id} is gone`);
      }
      this.updateOverall();
      return;
    }
    for (let index = this.replicas.length; index < wanted; index++) {
      this.replicas.push(this.makeReplica(index));
    }
  }

  private async startReplica(replica: Replica): Promise<void> {
    if (!replica.ready || replica.state === 'running' || replica.state === 'starting') return;
    this.setReplicaState(replica, 'starting');
    try {
      await this.call(replica, 'start', {});
      this.setReplicaState(replica, 'running');
      void this.refresh(replica);
    } catch (error) {
      this.setReplicaState(replica, 'error', errorDetail(fromCoreCall(this.id, replica.id, error)));
    }
  }

  private stopTimers(replica: Replica): void {
    clearInterval(replica.ping);
    clearTimeout(replica.restartTimer);
    replica.restartTimer = undefined;
    clearTimeout(replica.graceTimer);
    replica.graceTimer = undefined;
  }

  private liveReplicas(): Replica[] {
    return this.replicas.filter(
      (replica) => replica.ready && replica.rpc !== undefined && !replica.rpc.exited,
    );
  }

  private call(
    replica: Replica,
    method: string,
    params: unknown,
    timeoutMs?: number,
  ): Promise<unknown> {
    const rpc = replica.rpc;
    if (!rpc) return Promise.reject(new Error(`replica ${replica.id} has no process`));
    return rpc.request(method, params, timeoutMs ?? this.glue.requestTimeoutMs);
  }

  /** Spawn → initialize → check → applyConfig. False (and `error`) on any failure. */
  private async bringUp(replica: Replica): Promise<boolean> {
    const definition = this.definition;
    if (definition.transport !== 'stdio') return false;
    if (replica.rpc && !replica.rpc.exited) await this.endProcess(replica);
    this.resetReplica(replica);
    const fail = async (detail: string) => {
      if (replica.index === 0 && !this.spec) this.initProblem = detail;
      await this.endProcess(replica);
      this.setReplicaState(replica, 'error', detail);
      return false;
    };

    let rpc: StdioRpc;
    try {
      rpc = StdioRpc.spawn(definition.command, {
        cwd: this.deps.cwd,
        env: processEnv(definition, this.deps.env),
        handlers: {
          notification: (method, params) => this.onNotification(replica, method, params),
          stderr: (line) => this.onStderr(replica, line),
          dropped: (reason, preview) => this.onDropped(replica, reason, preview),
          exit: (code, signal) => this.onExit(replica, rpc, code, signal),
        },
      });
    } catch (error) {
      return fail(`spawn failed: ${errorDetail(error)}`);
    }
    replica.rpc = rpc;
    replica.pid = rpc.pid;
    this.deps.bus.emit({
      core: this.id,
      replica: replica.id,
      kind: 'testbed.core.process.spawned',
      actor: 'system',
      summary: `${this.id} ${replica.id} spawned (pid ${rpc.pid})`,
      payload: { pid: rpc.pid, command: [...definition.command] },
    });

    const problem = await this.handshake(replica);
    if (problem !== undefined) return fail(problem);
    replica.ready = true;
    this.setReplicaState(replica, 'idle');
    this.startPing(replica);
    return true;
  }

  private resetReplica(replica: Replica): void {
    replica.ready = false;
    replica.ending = false;
    replica.endpoints = [];
    replica.counters = {};
    replica.misses = 0;
    replica.pinging = false;
    delete replica.lastPingMs;
  }

  /** initialize → check (the first answer is the core's) → applyConfig. The problem, if any. */
  private async handshake(replica: Replica): Promise<string | undefined> {
    const run = this.deps.runs.active();
    let answer: unknown;
    try {
      answer = await this.call(replica, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        coreId: this.id,
        replicaId: replica.id,
        replicaIndex: replica.index,
        replicas: this.replicas.length,
        seed: `${this.deps.runs.rng().seed}:${replica.id}`,
        runId: run?.runId ?? null,
      });
    } catch (error) {
      return `initialize failed: ${errorDetail(fromCoreCall(this.id, replica.id, error))}`;
    }

    const spec = checkInitialize(answer, this.definition);
    if (typeof spec === 'string') return spec;
    if (this.spec && spec.raw !== this.spec.raw) {
      return this.transport === 'worker'
        ? `initialize answer differs from the first worker's`
        : `initialize answer differs from r0's`;
    }
    if (!this.spec) {
      this.spec = spec;
      try {
        // First boot: the core's own defaults (from its env) on top of nothing.
        this.coreConfig ??= this.validateCore(spec.defaultConfig);
      } catch (error) {
        this.spec = null;
        return `defaultConfig does not fit configSchema: ${errorDetail(error)}`;
      }
      this.initProblem = undefined;
    }

    try {
      await this.call(replica, 'applyConfig', { config: this.coreConfig });
    } catch (error) {
      return `applyConfig failed: ${errorDetail(fromCoreCall(this.id, replica.id, error))}`;
    }
    return undefined;
  }

  // ── Worker slots (protocol §7.2) ──────────────────────────────────────────

  /**
   * A worker said `hello`: it gets the slot it named or the first free one,
   * or a refusal (4409: that slot has a live worker, or none is free). Then,
   * without waiting: initialize → applyConfig → start if the core should run.
   * The gateway passes the worker's frames and its close to the returned rpc.
   */
  attachWorker(
    socket: WorkerSocket,
    replicaId: string | undefined,
    worker: WorkerInfo,
  ): { rpc: WorkerRpc } | { refuse: { code: number; reason: string } } {
    const live = (replica: Replica) => replica.rpc instanceof WorkerRpc && !replica.rpc.exited;
    let replica: Replica | undefined;
    if (replicaId !== undefined) {
      replica = this.replicas.find((slot) => slot.id === replicaId);
      if (!replica) {
        return {
          refuse: {
            code: WORKER_CLOSE.conflict,
            reason: `${this.id} has no slot ${replicaId} (replicas: ${this.replicas.length})`,
          },
        };
      }
      if (live(replica)) {
        return {
          refuse: {
            code: WORKER_CLOSE.conflict,
            reason: `${this.id} ${replicaId} already has a live worker`,
          },
        };
      }
    } else {
      replica = this.replicas.find((slot) => !live(slot));
      if (!replica) {
        return {
          refuse: {
            code: WORKER_CLOSE.conflict,
            reason: `${this.id} has no free slot (replicas: ${this.replicas.length})`,
          },
        };
      }
    }

    const slot = replica;
    const rpc: WorkerRpc = new WorkerRpc(socket, worker, {
      notification: (method, params) => this.onNotification(slot, method, params),
      dropped: (reason, preview) => this.onDropped(slot, reason, preview),
      closed: (code, reason) => this.onWorkerClosed(slot, rpc, code, reason),
    });
    clearTimeout(slot.graceTimer);
    slot.graceTimer = undefined;
    this.resetReplica(slot);
    slot.rpc = rpc;
    slot.worker = worker;
    slot.workerSince = Date.now();
    delete slot.pid;
    this.deps.bus.emit({
      core: this.id,
      replica: slot.id,
      kind: 'testbed.core.worker.connected',
      actor: 'system',
      summary: `${this.id} ${slot.id}: worker ${worker.name} on ${worker.host} connected from ${worker.remoteAddress}`,
      payload: {
        worker: { name: worker.name, host: worker.host },
        remoteAddress: worker.remoteAddress,
      },
    });
    void this.bringUpWorker(slot, rpc);
    return { rpc };
  }

  private async bringUpWorker(replica: Replica, rpc: WorkerRpc): Promise<void> {
    const problem = await this.handshake(replica);
    if (replica.rpc !== rpc || rpc.exited) return;
    if (problem !== undefined) {
      if (replica.index === 0 && !this.spec) this.initProblem = problem;
      workerRejected(this.deps.bus, {
        core: this.id,
        remoteAddress: rpc.worker.remoteAddress,
        code: WORKER_CLOSE.badHello,
        reason: problem,
      });
      // The slot stays as it was (waiting, or disconnected); this close is ours.
      replica.ending = true;
      rpc.close(WORKER_CLOSE.badHello, problem);
      return;
    }
    replica.ready = true;
    // From waiting (or disconnected) to ready: no "waiting for worker" any more.
    if (replica.state === 'idle') delete replica.detail;
    this.setReplicaState(replica, 'idle');
    this.startPing(replica);
    const running = this.desired ?? (this.coreConfig?.autoStart === true ? 'running' : 'stopped');
    if (running === 'running') await this.startReplica(replica);
  }

  /**
   * The worker's connection closed. Ours (shutdown, a removed slot, a refused
   * `initialize`) → nothing more. Otherwise the slot is `error`
   * (`disconnected`) and waits; past `workerGraceMs`, `missing` once.
   */
  private onWorkerClosed(replica: Replica, rpc: WorkerRpc, code: number, reason: string): void {
    if (replica.rpc !== rpc) return;
    clearInterval(replica.ping);
    clearTimeout(replica.refreshTimer);
    replica.refreshTimer = undefined;
    replica.ready = false;
    replica.workerSince = Date.now();
    if (replica.ending || !this.replicas.includes(replica)) return;
    const { worker } = rpc;
    this.deps.bus.emit({
      core: this.id,
      replica: replica.id,
      kind: 'testbed.core.worker.disconnected',
      level: 'warn',
      actor: 'system',
      summary: `${this.id} ${replica.id}: worker ${worker.name} disconnected (${code}${reason === '' ? '' : ` ${reason}`})`,
      payload: { worker: { name: worker.name, host: worker.host }, code, reason },
    });
    this.setReplicaState(replica, 'error', 'disconnected');
    const graceMs = this.deps.workerGraceMs ?? 30_000;
    replica.graceTimer = setTimeout(() => {
      replica.graceTimer = undefined;
      if (replica.rpc !== rpc || !this.replicas.includes(replica)) return;
      this.deps.bus.emit({
        core: this.id,
        replica: replica.id,
        kind: 'testbed.core.worker.missing',
        level: 'warn',
        actor: 'system',
        summary: `${this.id} ${replica.id}: no worker for ${Math.round(graceMs / 1000)}s since ${worker.name} disconnected`,
        payload: { worker: { name: worker.name, host: worker.host }, graceMs },
      });
    }, graceMs);
    replica.graceTimer.unref();
  }

  private onDropped(replica: Replica, reason: string, preview: string): void {
    const what =
      this.transport === 'worker'
        ? 'external core worker sent a non-protocol message'
        : 'external core wrote a non-protocol line to stdout';
    this.deps.log.warn(what, {
      core: this.id,
      replica: replica.id,
      reason,
      preview: redactText(preview),
    });
  }

  private validateCore(raw: Record<string, unknown>): Record<string, unknown> {
    const spec = this.spec;
    if (!spec) throw new Error('no config schema yet');
    const config = spec.config.parse(raw) as Record<string, unknown>;
    const faults = Array.isArray(config.faults) ? (config.faults as Record<string, unknown>[]) : [];
    const issues: ValidationIssue[] = faultRulesIssues(faults as unknown as FaultRule[]);
    faults.forEach((rule, index) => {
      for (const kind of kindsOf(rule)) {
        if (!spec.faults.includes(kind)) {
          issues.push({
            path: `faults.${index}`,
            message: `fault '${kind}' is not supported by this core (supported: ${spec.faults.join(', ') || 'none'})`,
            code: 'unsupported_fault',
          });
        }
      }
    });
    if (issues.length > 0) throw new ValidationError(issues);
    return config;
  }

  /** Asks the process for its status and keeps endpoints and counters. */
  private async refresh(replica: Replica): Promise<void> {
    if (!replica.ready) return;
    try {
      const answer = await this.call(replica, 'status', {}, this.glue.pingTimeoutMs);
      this.takeStatus(replica, answer);
    } catch {
      // Silence is the ping's to judge.
    }
  }

  /**
   * The supervisor's ping (protocol §8): `status` every `pingIntervalMs`;
   * three answers missing in a row → `unresponsive`, SIGKILL, and the exit
   * is handled as an unexpected one.
   */
  private async ping(replica: Replica): Promise<void> {
    if (!replica.ready || replica.pinging) return;
    const rpc = replica.rpc;
    if (!rpc || rpc.exited) return;
    replica.pinging = true;
    const started = performance.now();
    try {
      const answer = await rpc.request('status', {}, this.glue.pingTimeoutMs);
      replica.misses = 0;
      replica.lastPingMs = Math.round(performance.now() - started);
      this.takeStatus(replica, answer);
      // Answering while running for `stableMs` clears the restart count.
      if (
        replica.state === 'running' &&
        replica.runningSince !== undefined &&
        performance.now() - replica.runningSince >= this.stableMs
      ) {
        replica.restarts = 0;
      }
    } catch {
      if (replica.rpc !== rpc || rpc.exited) return;
      replica.misses += 1;
      if (replica.misses >= MISSES_ALLOWED) {
        const missed = `${this.id} ${replica.id} missed ${replica.misses} pings (${this.glue.pingTimeoutMs}ms each)`;
        clearInterval(replica.ping);
        if (rpc instanceof WorkerRpc) {
          // No process to kill: close the connection; the slot waits for the worker again.
          this.deps.bus.emit({
            core: this.id,
            replica: replica.id,
            kind: 'testbed.core.process.unresponsive',
            level: 'warn',
            actor: 'system',
            summary: `${missed}, closing the connection of worker ${rpc.worker.name}`,
            payload: { missed: replica.misses, pingTimeoutMs: this.glue.pingTimeoutMs },
          });
          rpc.close(WORKER_CLOSE.unresponsive, `missed ${replica.misses} pings`);
          return;
        }
        this.deps.bus.emit({
          core: this.id,
          replica: replica.id,
          kind: 'testbed.core.process.unresponsive',
          level: 'warn',
          actor: 'system',
          summary: `${missed}, killing pid ${rpc.pid}`,
          payload: { pid: rpc.pid, missed: replica.misses, pingTimeoutMs: this.glue.pingTimeoutMs },
        });
        rpc.kill('SIGKILL');
      }
    } finally {
      if (replica.rpc === rpc) replica.pinging = false;
    }
  }

  /** Events move counters: read the replica's status soon (at most every 250 ms). */
  private refreshSoon(replica: Replica): void {
    if (replica.refreshTimer !== undefined) return;
    replica.refreshTimer = setTimeout(() => {
      replica.refreshTimer = undefined;
      void this.refresh(replica);
    }, EVENT_REFRESH_MS);
    replica.refreshTimer.unref();
  }

  private takeStatus(replica: Replica, answer: unknown): void {
    if (!isObject(answer)) return;
    const before = JSON.stringify([replica.counters, replica.summary, replica.endpoints]);
    this.readStatus(replica, answer);
    if (JSON.stringify([replica.counters, replica.summary, replica.endpoints]) !== before) {
      this.deps.onStatusChanged?.();
    }
  }

  private readStatus(replica: Replica, answer: Record<string, unknown>): void {
    if (Array.isArray(answer.endpoints)) {
      replica.endpoints = answer.endpoints
        .filter(
          (endpoint): endpoint is CoreEndpoint =>
            isObject(endpoint) &&
            typeof endpoint.name === 'string' &&
            typeof endpoint.protocol === 'string' &&
            typeof endpoint.url === 'string',
        )
        .map(({ name, protocol, url }) => ({ name, protocol, url, replica: replica.id }));
    }
    if (isObject(answer.counters)) {
      replica.counters = Object.fromEntries(
        Object.entries(answer.counters).filter(
          (entry): entry is [string, number] => typeof entry[1] === 'number',
        ),
      );
    }
    // Optional (protocol §4): string, number, boolean or null values only.
    if (isObject(answer.summary)) {
      replica.summary = Object.fromEntries(
        Object.entries(answer.summary).filter(
          (entry): entry is [string, string | number | boolean | null] =>
            entry[1] === null || ['string', 'number', 'boolean'].includes(typeof entry[1]),
        ),
      );
    }
  }

  private startPing(replica: Replica): void {
    clearInterval(replica.ping);
    replica.ping = setInterval(() => void this.ping(replica), this.glue.pingIntervalMs);
    replica.ping.unref();
  }

  /**
   * Ends a replica: a process gets `shutdown`, then SIGTERM, then SIGKILL; a
   * worker gets `shutdown` and, `shutdownGraceMs` later, the close 4410 with
   * `why` (it must not reconnect).
   */
  private async endProcess(replica: Replica, why = 'the slot was closed'): Promise<void> {
    clearInterval(replica.ping);
    clearTimeout(replica.refreshTimer);
    replica.refreshTimer = undefined;
    const rpc = replica.rpc;
    if (!rpc || rpc.exited) return;
    replica.ending = true;
    const grace = this.glue.shutdownGraceMs;
    if (rpc instanceof WorkerRpc) {
      void rpc.request('shutdown', {}, Math.max(grace, 100)).catch(() => undefined);
      if (await rpc.waitClosed(grace)) return;
      rpc.close(WORKER_CLOSE.gone, why);
      await rpc.waitClosed(5000);
      return;
    }
    // The grace period counts from `shutdown` being sent, answered or not.
    void rpc.request('shutdown', {}, Math.max(grace, 100)).catch(() => undefined);
    if (await rpc.waitExit(grace)) return;
    rpc.kill('SIGTERM');
    if (await rpc.waitExit(grace)) return;
    rpc.kill('SIGKILL');
    await rpc.waitExit(5000);
  }

  /**
   * The process ended. Expected (shutdown, a replaced process) → nothing.
   * Otherwise (protocol §8): `exited` with the last stderr lines, the replica
   * in `error`, and a restart if the policy allows.
   */
  private onExit(
    replica: Replica,
    rpc: StdioRpc,
    code: number | null,
    signal: string | null,
  ): void {
    if (replica.rpc !== rpc) return;
    clearInterval(replica.ping);
    replica.ready = false;
    if (replica.ending || !this.replicas.includes(replica)) return;
    replica.resume ||= replica.state === 'running' || replica.state === 'starting';
    const how = signal ?? `code ${code ?? '?'}`;
    this.deps.bus.emit({
      core: this.id,
      replica: replica.id,
      kind: 'testbed.core.process.exited',
      level: 'warn',
      actor: 'system',
      summary: `${this.id} ${replica.id} exited unexpectedly (${how}, pid ${rpc.pid})`,
      payload: {
        pid: rpc.pid,
        code,
        signal,
        stderr: replica.stderr.slice(-STDERR_ON_EXIT),
      },
    });
    this.setReplicaState(replica, 'error', `exited (${how})`);
    this.scheduleRestart(replica);
  }

  /**
   * `restart: 'on-failure'`: wait 1 s × 2^(attempt − 1) (≤ 30 s), spawn again
   * and, if it was running, start it. Past `maxRestarts`: stay in `error`.
   */
  private scheduleRestart(replica: Replica): void {
    if (this.glue.restart === 'never' || replica.restartTimer !== undefined) return;
    if (replica.restarts >= this.glue.maxRestarts) {
      this.setReplicaState(replica, 'error', 'restart limit reached');
      return;
    }
    replica.restarts += 1;
    const attempt = replica.restarts;
    const waitMs = Math.min(this.backoffMs * 2 ** (attempt - 1), RESTART_MAX_MS);
    this.deps.bus.emit({
      core: this.id,
      replica: replica.id,
      kind: 'testbed.core.process.restarting',
      level: 'warn',
      actor: 'system',
      summary: `${this.id} ${replica.id} restarting in ${waitMs}ms (attempt ${attempt} of ${this.glue.maxRestarts})`,
      payload: { attempt, waitMs, maxRestarts: this.glue.maxRestarts },
    });
    replica.restartTimer = setTimeout(() => {
      replica.restartTimer = undefined;
      void (async () => {
        if (!this.replicas.includes(replica)) return;
        if (!(await this.bringUp(replica))) {
          this.scheduleRestart(replica);
          return;
        }
        if (replica.resume) await this.startReplica(replica);
      })();
    }, waitMs);
    replica.restartTimer.unref();
  }

  private keepLine(replica: Replica, masked: string): void {
    replica.stderr.push(masked);
    if (replica.stderr.length > STDERR_KEPT)
      replica.stderr.splice(0, replica.stderr.length - STDERR_KEPT);
  }

  private onStderr(replica: Replica, line: string): void {
    const masked = redactText(line);
    this.keepLine(replica, masked);
    this.deps.log.info('external core stderr', {
      core: this.id,
      replica: replica.id,
      line: masked,
    });
  }

  private onNotification(replica: Replica, method: string, params: unknown): void {
    if (!isObject(params)) {
      this.deps.log.warn('external core notification without params', { core: this.id, method });
      return;
    }
    switch (method) {
      case 'event':
        this.onEvent(replica, params);
        return;
      case 'fault': {
        const ruleId = typeof params.ruleId === 'string' ? params.ruleId : '?';
        const effects = isObject(params.effects) ? params.effects : {};
        const correlationId =
          typeof params.correlationId === 'string' ? params.correlationId : undefined;
        this.deps.bus.emit({
          core: 'testbed',
          replica: replica.id,
          kind: 'testbed.fault.injected',
          level: 'warn',
          actor: 'system',
          ...(correlationId === undefined ? {} : { correlationId }),
          summary: `fault ${ruleId} on ${this.id} ${replica.id}: ${Object.keys(effects).join('+') || 'none'}`,
          payload: {
            core: this.id,
            replica: replica.id,
            ruleId,
            effects,
            selector: isObject(params.selector) ? params.selector : {},
          },
        });
        return;
      }
      case 'state': {
        const state = params.state;
        if (typeof state === 'string' && CORE_STATES.includes(state as CoreState)) {
          this.setReplicaState(
            replica,
            state as CoreState,
            typeof params.detail === 'string' ? params.detail : undefined,
          );
        }
        return;
      }
      case 'log': {
        const level =
          params.level === 'warn' || params.level === 'error' || params.level === 'debug'
            ? params.level
            : 'info';
        const message = redactText(typeof params.msg === 'string' ? params.msg : '');
        this.deps.log[level](`[${this.id} ${replica.id}] ${message}`, {
          core: this.id,
          replica: replica.id,
        });
        // A worker has no stderr here: its log lines are what get_core_log shows.
        if (this.transport === 'worker') this.keepLine(replica, `${level}: ${message}`);
        return;
      }
      default:
        this.deps.log.warn('external core sent an unknown notification', { core: this.id, method });
    }
  }

  private onEvent(replica: Replica, params: Record<string, unknown>): void {
    const { kind, summary } = params;
    if (
      typeof kind !== 'string' ||
      !kind.startsWith(`${this.id}.`) ||
      typeof summary !== 'string'
    ) {
      this.deps.log.warn(
        'external core event dropped (kind must start with the core id, summary required)',
        {
          core: this.id,
          replica: replica.id,
          kind: typeof kind === 'string' ? kind : null,
        },
      );
      return;
    }
    const level = LEVELS.includes(params.level as EventLevel)
      ? (params.level as EventLevel)
      : 'info';
    if (level === 'debug' && this.coreConfig?.eventLevel !== 'debug') return;
    const actor = ACTORS.includes(params.actor as Actor) ? (params.actor as Actor) : 'product';
    this.deps.bus.emit({
      core: this.id,
      replica: replica.id,
      kind,
      level,
      actor,
      summary: summary.slice(0, 200),
      payload: params.payload ?? {},
      ...(typeof params.correlationId === 'string' ? { correlationId: params.correlationId } : {}),
      ...(typeof params.latencyMs === 'number' ? { latencyMs: params.latencyMs } : {}),
    });
    this.refreshSoon(replica);
  }

  private setReplicaState(replica: Replica, to: CoreState, detail?: string): void {
    const from = replica.state;
    const sameDetail = (to === 'error' ? detail : undefined) === replica.detail;
    if (from === to && sameDetail) return;
    replica.state = to;
    if (to === 'error') replica.detail = detail;
    else delete replica.detail;
    if (to === 'running') {
      replica.resume = false;
      replica.runningSince = performance.now();
    } else {
      delete replica.runningSince;
    }
    this.deps.bus.emit({
      core: 'testbed',
      replica: replica.id,
      kind: 'testbed.core.state',
      level: to === 'error' ? 'error' : 'info',
      actor: 'system',
      summary: `core ${this.id} ${replica.id}: ${from} → ${to}${to === 'error' && detail !== undefined ? ` (${detail})` : ''}`,
      payload: {
        core: this.id,
        replica: replica.id,
        from,
        to,
        ...(to === 'error' && detail !== undefined ? { detail } : {}),
      },
    });
    this.updateOverall();
  }

  private updateOverall(): void {
    const states = this.replicas.map((replica) => replica.state);
    const next = PRECEDENCE.find((state) => states.includes(state)) ?? 'idle';
    if (next === this.overall) return;
    const from = this.overall;
    this.overall = next;
    const detail = this.state().detail;
    this.deps.bus.emit({
      core: 'testbed',
      kind: 'testbed.core.state',
      level: next === 'error' ? 'error' : 'info',
      actor: 'system',
      summary: `core ${this.id}: ${from} → ${next}${detail === undefined ? '' : ` (${detail})`}`,
      payload: { core: this.id, from, to: next, ...(detail === undefined ? {} : { detail }) },
    });
  }
}

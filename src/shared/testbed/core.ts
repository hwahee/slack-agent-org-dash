/**
 * What a core reports about itself (docs/testbed/core-contract.md §3) —
 * shared because the manifest and the dashboard show it.
 */
import type { UtcIsoString } from '@shared/time';

export type CoreKind = 'passive' | 'active' | 'scenario';

export type CoreState = 'idle' | 'starting' | 'running' | 'stopping' | 'stopped' | 'error';

/** A data-plane address the product connects to. */
export interface CoreEndpoint {
  name: string;
  protocol: string;
  url: string;
  /** The external core replica it belongs to (`r0`, `r1`, …). */
  replica?: string;
}

/** One process of an external core (docs/testbed/external-core-protocol.md §6, §8). */
/**
 * A core's current values that are not counts (a state name, "since when" as
 * a UTC ISO time…). "What is true now" belongs here, not in events, which are
 * a record and can leave the ring buffer (docs/testbed/core-contract.md §3).
 */
export type CoreSummary = Record<string, string | number | boolean | null>;

export interface ReplicaStatus {
  id: string;
  state: CoreState;
  detail?: string;
  pid?: number;
  /** Restarts since it last ran stably. */
  restarts: number;
  /** How long the last `status` ping took. */
  lastPingMs?: number;
  counters: Record<string, number>;
  summary?: CoreSummary;
  endpoints: CoreEndpoint[];
  /** A worker core's slot: the worker on it (docs/testbed/external-core-protocol.md §7.2). */
  worker?: {
    name: string;
    host: string;
    remoteAddress: string;
    connectedAt: UtcIsoString;
  };
  /** A worker core's slot with no worker: since when it has waited (boot or the disconnect). */
  waitingSince?: UtcIsoString;
}

/** The fault kinds a core can apply (docs/testbed/faults-and-seed.md §1). */
export type FaultKind = 'delay' | 'error' | 'disconnect' | 'corrupt';

export interface CoreStatus {
  id: string;
  kind: CoreKind;
  title: string;
  state: CoreState;
  /** Why the core is in `error` (e.g. `EADDRINUSE`). */
  detail?: string;
  endpoints: CoreEndpoint[];
  counters: Record<string, number>;
  /** Current values that are not counts; an external core with one replica: that replica's. */
  summary?: CoreSummary;
  /** An external core (a process of its own). */
  external?: true;
  /** An external core's transport: processes the glue spawns, or remote workers. */
  transport?: 'stdio' | 'worker';
  /** An external core's replicas; `state`, `counters` and `endpoints` above sum them up. */
  replicas?: ReplicaStatus[];
}

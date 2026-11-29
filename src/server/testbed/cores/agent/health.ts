/**
 * The receive-health judgment (docs/spec.md §5.3): from the agent's status
 * snapshot and the current time, the first matching state top to bottom.
 * Pure — the core reads the file and the clock.
 */
import type { AgentHealth } from '@shared/testbed/cores/agent/events';
import { validateSnapshot, type StatusSnapshot } from 'slack-agent-org/src/diag/events';

import { secs } from './describe';

export interface HealthLimits {
  pingStaleSec: number;
  snapshotStaleSec: number;
}

/** What the core read for `status.json`: the parsed JSON, or why there is none. */
export type SnapshotRead = { ok: true; value: unknown } | { ok: false; why: string };

const ageOf = (now: number, iso: string | null | undefined): number | null =>
  iso === null || iso === undefined ? null : now - Date.parse(iso);

export function judgeHealth(read: SnapshotRead, now: number, limits: HealthLimits): AgentHealth {
  const blank = { snapshotAgeMs: null, pingAgeMs: null, frameAgeMs: null, conn: null, boot: null };
  if (!read.ok) return { state: 'absent', reason: read.why, ...blank };
  const checked = validateSnapshot(read.value);
  if (!checked.ok) {
    return { state: 'absent', reason: `status.json 형식이 다름: ${checked.problem}`, ...blank };
  }
  const snapshot = read.value as StatusSnapshot;
  const socket = snapshot.sections.socket;
  const snapshotAgeMs = ageOf(now, snapshot.writtenAt);
  const pingAgeMs = socket ? ageOf(now, socket.lastPingAt ?? socket.connectedAt) : null;
  const facts = {
    snapshotAgeMs,
    pingAgeMs,
    frameAgeMs: socket ? ageOf(now, socket.lastFrameAt) : null,
    conn: socket?.conn ?? null,
    boot: snapshot.boot,
  };

  if (snapshotAgeMs !== null && snapshotAgeMs > limits.snapshotStaleSec * 1000) {
    return { state: 'stopped', reason: `스냅샷 ${secs(snapshotAgeMs)} 전`, ...facts };
  }
  if (!socket) return { state: 'disconnected', reason: '소켓 정보 없음', ...facts };
  if (!socket.live) return { state: 'disconnected', reason: '소켓 live=false', ...facts };
  if (pingAgeMs === null || pingAgeMs > limits.pingStaleSec * 1000) {
    return {
      state: 'deaf',
      reason:
        pingAgeMs === null ? '연결됐지만 ping 기록이 없음' : `마지막 ping ${secs(pingAgeMs)} 전`,
      ...facts,
    };
  }
  return { state: 'ok', reason: `정상 (ping ${secs(pingAgeMs)} 전)`, ...facts };
}

/**
 * The core's `status().summary` (docs/spec.md §5.3): the judged state, since
 * when, and the agent's inbox and turn. Pure, like the judgment.
 *
 * `sinceAt` is when the state began, as far as the snapshot can tell: `deaf`
 * began `pingStaleSec` after the last ping, `stopped` `snapshotStaleSec`
 * after the last snapshot. `ok` that this core did not see begin (its first
 * judgment after a start or reset, `sawChange` false) began no later than the
 * connection did: `connectedAt`. Otherwise it is when this core first judged
 * that state (`changedAt`).
 */
export function healthSummary(
  read: SnapshotRead,
  health: AgentHealth,
  limits: HealthLimits,
  changedAt: number,
  sawChange = true,
): Record<string, string | number | boolean | null> {
  const snapshot =
    read.ok && validateSnapshot(read.value).ok ? (read.value as StatusSnapshot) : null;
  const socket = snapshot?.sections.socket;
  const inbox = snapshot?.sections.inbox;
  const turn = snapshot?.sections.turn;
  const lastPingAt = socket ? (socket.lastPingAt ?? socket.connectedAt) : null;
  const after = (iso: string | null | undefined, sec: number) =>
    iso === null || iso === undefined ? null : new Date(Date.parse(iso) + sec * 1000).toISOString();
  const since =
    health.state === 'deaf'
      ? after(lastPingAt, limits.pingStaleSec)
      : health.state === 'stopped'
        ? after(snapshot?.writtenAt, limits.snapshotStaleSec)
        : health.state === 'ok' && !sawChange
          ? (socket?.connectedAt ?? null)
          : null;
  return {
    health: health.state,
    reason: health.reason,
    sinceAt: since ?? new Date(changedAt).toISOString(),
    conn: health.conn,
    pingStaleSec: limits.pingStaleSec,
    lastPingAt: lastPingAt ?? null,
    inboxPending: inbox?.pending ?? null,
    inboxOldestWaitingMs: inbox?.oldestWaitingMs ?? null,
    turnConversation: turn?.conversation ?? null,
    turnStartedAt: turn?.startedAt ?? null,
  };
}

/**
 * Synthetic agent folders for the scenes (docs/testbed/verification.md §5.5):
 * records and a status snapshot relative to now, written into the folder the
 * UI test server's agent core reads (e2e/testbed.ts). Every line is checked
 * against the product's contract before it is written.
 *
 * Never a real agent's folder: the writer refuses a folder without the marker
 * file that e2e/testbed.ts creates.
 */
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { SmokeContext } from '@server/testbed/smoke';
import {
  validateRecord,
  validateSnapshot,
  type StatusSnapshot,
} from 'slack-agent-org/src/diag/events';

/** The file e2e/testbed.ts puts in the UI test server's agent folder. */
export const SCENE_MARKER = '.testbed-scene-data';

const MIN = 60_000;

/** The running scene's snapshot writer: one at a time (the capture runs scenes one after another in one process). */
let activeWriter: ReturnType<typeof setInterval> | undefined;
const HOUR = 60 * MIN;

type Fields = Record<string, unknown>;

export interface SceneFolder {
  /** Adds a record `agoMs` before now. */
  record(agoMs: number, kind: string, fields: Fields): void;
  /** The snapshot the agent would write now; rewritten every 2 s while the scene lives. */
  snapshot(
    build: (now: number) => Omit<StatusSnapshot, 'v' | 'writtenAt' | 'mono' | 'boot' | 'pid'>,
  ): void;
}

/**
 * Writes the scene's records into the agent core's
 * current `dataDir` (refused unless it carries the marker), then stops and
 * starts the core so it reads them from the beginning.
 */
export async function writeScene(
  t: SmokeContext,
  boot: string,
  build: (folder: SceneFolder) => void,
): Promise<void> {
  const { dataDir } = await t.call<{ dataDir: string }>('get_config', { core: 'agent' });
  const marked = await stat(join(dataDir, SCENE_MARKER)).then(
    () => true,
    () => false,
  );
  if (!marked) {
    throw new Error(
      `the agent core reads ${dataDir}, which is not a scene folder (no ${SCENE_MARKER}): scenes never write a real agent's folder`,
    );
  }
  const diag = join(dataDir, 'diag');
  await rm(diag, { recursive: true, force: true });
  await mkdir(diag, { recursive: true });

  const now = Date.now();
  const lines: { t: number; line: Fields }[] = [];
  let snapshot: ((now: number) => Fields) | undefined;
  build({
    record(agoMs, kind, fields) {
      lines.push({ t: now - agoMs, line: { kind, ...fields } });
    },
    snapshot(make) {
      snapshot = (at) => ({ ...make(at) });
    },
  });

  lines.sort((a, b) => a.t - b.t);
  const byDay = new Map<string, string[]>();
  lines.forEach(({ t: at, line }, index) => {
    const full = {
      v: 1,
      t: new Date(at).toISOString(),
      mono: at - (now - 24 * HOUR),
      boot,
      seq: index + 1,
      ...line,
    };
    const checked = validateRecord(full);
    if (!checked.ok) throw new Error(`scene record ${String(line.kind)}: ${checked.problem}`);
    const day = full.t.slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), JSON.stringify(full)]);
  });
  for (const [day, dayLines] of byDay) {
    await writeFile(join(diag, `diag-${day}.jsonl`), `${dayLines.join('\n')}\n`);
  }

  const writeSnapshot = async () => {
    if (!snapshot) return;
    const at = Date.now();
    const value = {
      v: 1,
      writtenAt: new Date(at).toISOString(),
      mono: at - (now - 24 * HOUR),
      boot,
      pid: 4242,
      ...snapshot(at),
    };
    const checked = validateSnapshot(value);
    if (!checked.ok) throw new Error(`scene snapshot: ${checked.problem}`);
    const path = join(diag, 'status.json');
    await writeFile(`${path}.tmp`, JSON.stringify(value));
    await rename(`${path}.tmp`, path);
  };
  clearInterval(activeWriter);
  await writeSnapshot();
  // The agent writes its snapshot every 5 s; the scene keeps it fresh while it lives.
  activeWriter = setInterval(() => void writeSnapshot().catch(() => undefined), 2_000);
  activeWriter.unref();

  await t.call('stop', { core: 'agent' });
  await t.call('start', { core: 'agent' });
}

// ── Pieces of a believable night ─────────────────────────────────────────────

export const at = { min: (n: number) => n * MIN, hour: (n: number) => n * HOUR };

export const iso = (now: number, agoMs: number) => new Date(now - agoMs).toISOString();

export const BOOTED = {
  pid: 4242,
  bunVersion: '1.4.2',
  config: {
    pollMinutes: 10,
    catchup: 'on',
    catchupMaxHours: 24,
    slackStatus: 'on',
    channelTriage: 'on',
    diagSnapshotSec: 5,
    diagRetentionDays: 14,
  },
};

/** A DM `id` that arrived `delayMs` after it was sent, by `path`. */
export function message(
  folder: SceneFolder,
  agoMs: number,
  id: string,
  path: 'socket' | 'catchup',
  delayMs: number,
): void {
  const [channel = 'D0AGENT', ts = '1'] = id.split(':');
  folder.record(agoMs, 'message.observed', {
    id,
    path,
    channel,
    ts,
    user: 'U0HUMAN',
    receivedAt: new Date(Date.now() - agoMs).toISOString(),
    delayMs,
    deliver: true,
    outcome: 'queued',
  });
  folder.record(agoMs - 2_000, 'inbox.taken', {
    by: 'turn-start',
    messages: [{ id, waitedMs: 2_000 }],
  });
  folder.record(agoMs - 2_100, 'turn.started', {
    conversation: channel,
    cause: 'messages',
    messageIds: [id],
  });
  folder.record(agoMs - 40_000, 'turn.ended', { conversation: channel, ms: 38_000, ok: true });
}

import { defineScene } from '@server/testbed/scenes';

import { at, BOOTED, iso, message, writeScene } from './scene-data';

/**
 * The night the testbed was made for: the Mac slept twice. After the first
 * sleep the socket closed and came back; after the second it never noticed —
 * deaf for three hours, every DM since then rescued by the 10-minute catch-up.
 */
export default defineScene({
  name: 'agent-deaf-night',
  title:
    '두 번 잠든 밤: 첫 잠 뒤 재연결, 두 번째 잠 뒤 3시간째 deaf, 그 뒤 DM은 모두 따라잡기로 늦게 받음',
  spec: 'docs/spec.md §10.1 장면 1·2·3',
  requires: { cores: ['agent'] },
  async setup(t) {
    await writeScene(t, 'b-scene-night', (folder) => {
      folder.record(at.hour(7), 'process.booted', BOOTED);
      folder.record(at.hour(7) - 3_000, 'socket.hello', {
        conn: 3,
        numConnections: 1,
        helloAfterMs: 420,
      });
      message(folder, at.hour(6), 'D0AGENT:1001', 'socket', 800);

      // First sleep: 40 minutes; the socket closes on waking and comes back.
      folder.record(at.min(330), 'clock.gap', {
        expectedMs: 5_000,
        wallElapsedMs: at.min(40),
        monoElapsedMs: at.min(40),
      });
      folder.record(at.min(330) - 1_000, 'socket.closed', {
        conn: 3,
        code: 1006,
        reason: '',
        wasClean: false,
        greeted: true,
        livedMs: at.min(89),
        lastFrameAgoMs: at.min(40),
      });
      folder.record(at.min(330) - 1_500, 'socket.reconnect-scheduled', {
        delayMs: 1_000,
        attempt: 1,
      });
      folder.record(at.min(328), 'socket.hello', { conn: 4, numConnections: 1, helloAfterMs: 510 });
      folder.record(at.min(328) - 1_000, 'catchup.ran', {
        trigger: 'connected',
        ms: 900,
        firstRun: false,
        found: 1,
      });
      message(folder, at.min(328) - 1_200, 'D0AGENT:1002', 'catchup', at.min(26));
      message(folder, at.hour(4), 'D0AGENT:1003', 'socket', 650);

      // Second sleep: 50 minutes; the socket stays "live" and nothing arrives again.
      folder.record(at.min(190), 'clock.gap', {
        expectedMs: 5_000,
        wallElapsedMs: at.min(50),
        monoElapsedMs: at.min(50),
      });
      for (const [agoMin, id, delayMin] of [
        [122, 'D0AGENT:1004', 9.1],
        [81, 'D0AGENT:1005', 4.6],
        [42, 'D0AGENT:1006', 7.8],
        [12, 'D0AGENT:1007', 3.3],
      ] as const) {
        folder.record(at.min(agoMin), 'catchup.ran', {
          trigger: 'poll',
          ms: 700,
          firstRun: false,
          found: 1,
        });
        message(folder, at.min(agoMin) - 500, id, 'catchup', at.min(delayMin));
      }

      folder.snapshot((now) => ({
        sections: {
          socket: {
            conn: 4,
            live: true,
            readyState: 1,
            bufferedAmount: 0,
            connectedAt: iso(now, at.min(328)),
            lastFrameAt: iso(now, at.min(190)),
            lastFrameType: 'ping',
            framesReceived: 96,
            pingsReceived: 811,
            lastPingAt: iso(now, at.min(190)),
            lastEnvelopeAt: iso(now, at.hour(4)),
            reconnects: 1,
          },
          inbox: { pending: 0, unseen: 0, oldestWaitingMs: null },
          turn: { conversation: null, startedAt: null, suspended: 0, failingTurns: 0 },
        },
        clock: { lastGapAt: iso(now, at.min(190)) },
        diag: { records: 60, writeErrors: 0 },
      }));
    });
  },
});

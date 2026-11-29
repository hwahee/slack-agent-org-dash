import { defineScene } from '@server/testbed/scenes';

import { at, BOOTED, iso, message, writeScene } from './scene-data';

/** A healthy agent: pings every 10 s, the last DM arrived by socket a minute ago. */
export default defineScene({
  name: 'agent-ok',
  title: '정상: ping이 오고, 마지막 DM은 1분 전 소켓으로 0.6초 만에 받음, 놓친 메시지 없음',
  spec: 'docs/spec.md §10.1 장면 1',
  requires: { cores: ['agent'] },
  async setup(t) {
    await writeScene(t, 'b-scene-ok', (folder) => {
      folder.record(at.hour(2), 'process.booted', BOOTED);
      folder.record(at.hour(2) - 2_000, 'socket.hello', {
        conn: 1,
        numConnections: 1,
        helloAfterMs: 380,
      });
      folder.record(at.hour(2) - 3_000, 'catchup.ran', {
        trigger: 'connected',
        ms: 400,
        firstRun: true,
      });
      message(folder, at.min(50), 'D0AGENT:2001', 'socket', 900);
      message(folder, at.min(1), 'D0AGENT:2002', 'socket', 600);
      folder.snapshot((now) => ({
        sections: {
          socket: {
            conn: 1,
            live: true,
            readyState: 1,
            bufferedAmount: 0,
            connectedAt: iso(now, at.hour(2)),
            lastFrameAt: iso(now, 3_000),
            lastFrameType: 'ping',
            framesReceived: 40,
            pingsReceived: 720,
            lastPingAt: iso(now, ((now / 1000) % 10) * 1000),
            lastEnvelopeAt: iso(now, at.min(1)),
            reconnects: 0,
          },
          inbox: { pending: 0, unseen: 0, oldestWaitingMs: null },
          turn: { conversation: null, startedAt: null, suspended: 0, failingTurns: 0 },
        },
        clock: { lastGapAt: null },
        diag: { records: 20, writeErrors: 0 },
      }));
    });
  },
});

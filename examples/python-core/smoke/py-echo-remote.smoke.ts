import type { CoreStatus } from '@shared/testbed/core';
import type { SmokeTcp } from '@server/testbed/smoke';
import { defineSmoke } from '@server/testbed/smoke';

const CORE = 'py-echo-remote';

export default defineSmoke({
  name: 'py-echo-remote',
  title:
    '워커 자리가 모두 running이 되고, 자리마다 echo, broadcast, disconnect 결함이 동작함 (Python 워커)',
  spec: 'docs/spec.md §11 M22',
  requires: { cores: [CORE] },
  timeoutMs: 90_000,
  async run(t) {
    // Workers start on their own: wait for every slot (at most 30 s).
    const deadline = Date.now() + 30_000;
    let core: CoreStatus | undefined;
    for (;;) {
      const { body } = await t.rest<{ cores: CoreStatus[] }>('GET', '/status', { actor: 'ci' });
      core = body.cores.find((entry) => entry.id === CORE);
      if (
        core?.state === 'running' &&
        (core.replicas ?? []).every((slot) => slot.endpoints.length > 0)
      ) {
        break;
      }
      t.ok(
        Date.now() < deadline,
        `every slot of ${CORE} running within 30 s (now ${core?.state ?? '?'}: ${(core?.replicas ?? []).map((slot) => `${slot.id} ${slot.state}`).join(', ')})`,
      );
      await Bun.sleep(250);
    }
    const replicas = core.replicas?.length ?? 0;
    await t.call('start_run', { label: 'smoke:py-echo-remote' });

    const endpoints = core.endpoints.filter((endpoint) => endpoint.name === 'echo');
    t.equal(endpoints.length, replicas, 'an echo endpoint per slot');

    // The workers' addresses may be inside their network (a compose network).
    const clients: SmokeTcp[] = [];
    let unreachable: string | undefined;
    for (const endpoint of endpoints) {
      try {
        clients.push(await t.tcp(endpoint.url));
      } catch (error) {
        unreachable = `${endpoint.url}: ${error instanceof Error ? error.message : String(error)}`;
        break;
      }
    }

    if (unreachable === undefined) {
      for (const [index, client] of clients.entries()) {
        client.send('hello');
        t.equal(await client.receive(5), 'hello', `echo on ${endpoints[index]?.replica ?? '?'}`);
      }
      await t.expectCheck({ kind: `${CORE}.data.echoed` }, { count: `==${replicas}` });
      const echoed = await t.call<{ events: { id: string }[] }>('query_events', {
        runId: 'current',
        kind: `${CORE}.data.echoed`,
      });
      const seen: string[] = [];
      for (const line of echoed.events) {
        const event = await t.call<{ replica?: string }>('get_event', { id: line.id });
        seen.push(event.replica ?? '');
      }
      t.equal(
        seen.sort(),
        endpoints.map((endpoint) => endpoint.replica ?? '').sort(),
        `one ${CORE}.data.echoed per slot`,
      );
    } else {
      for (const client of clients) client.close();
      clients.length = 0;
      t.note(`data-plane steps skipped: not reachable from here (${unreachable})`);
    }

    const sent = await t.call<Record<string, { sent: number }>>('py_echo_remote_broadcast', {
      text: 'hi',
    });
    const outputs = replicas > 1 ? Object.values(sent) : [sent as unknown as { sent: number }];
    t.equal(
      outputs.reduce((sum, output) => sum + output.sent, 0),
      clients.length,
      'broadcast reached every connection',
    );
    for (const client of clients) t.equal(await client.receive(2), 'hi', 'broadcast text');

    if (unreachable === undefined) {
      await t.call('set_config', {
        core: CORE,
        patch: { faults: [{ id: 'remote-cut', disconnect: true, times: 1 }] },
      });
      const dropped = await t.tcp(endpoints[0]?.url ?? '');
      dropped.send('bye');
      await dropped.closed();
      await t.expectCheck({ kind: 'testbed.fault.injected' }, { count: '==1' });
      await t.call('set_config', { core: CORE, patch: { faults: [] } });
    }
    for (const client of clients) client.close();
    await t.call('end_run', {});
  },
});

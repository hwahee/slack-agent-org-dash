import { defineScene } from '@server/testbed/scenes';

export default defineScene({
  name: 'sample-busy',
  title: '열린 Run에서 연결 3개가 데이터를 주고받고, disconnect 결함이 한 번 적용됨',
  spec: 'docs/spec.md §11 M20',
  requires: { cores: ['sample'] },
  async setup(t) {
    await t.call('start_run', { label: 'scene:sample-busy' });
    const echo = t.endpoint('sample', 'echo');

    // One connection meets the disconnect rule; then the rule goes.
    await t.call('set_config', {
      core: 'sample',
      patch: { faults: [{ id: 'f-disconnect', disconnect: true }] },
    });
    const dropped = await t.tcp(echo);
    dropped.send('dropped');
    await dropped.closed();
    await t.call('set_config', { core: 'sample', patch: { faults: [] } });

    // Three connections stay open, each with a few echoed messages.
    const clients = [await t.tcp(echo), await t.tcp(echo), await t.tcp(echo)];
    for (let round = 1; round <= 6; round += 1) {
      for (const [index, client] of clients.entries()) {
        const text = `c${index + 1}-${round}`;
        client.send(text);
        t.equal(await client.receive(text.length), text, 'echoed');
      }
    }
    await t.expectCheck({ kind: 'testbed.fault.injected' }, { count: '==1' });
  },
});

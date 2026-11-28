/** UI contract 8 (docs/spec.md §11 M19): the agent timeline shows the agent, not people. */
import { api, manifestCores, takeLease } from '../helpers';
import { expect, test } from '../support/fixtures';

test("8. the agent timeline shows an agent's lease taken and given back, and no person's operation", async ({
  page,
  adapter,
}) => {
  await adapter.open(page);
  const [core] = await manifestCores();
  // A person's operation stays out of the agent's timeline.
  if (core) expect((await api('POST', `/cores/${core.id}/reset`)).status).toBe(200);
  const lease = await takeLease();
  await lease.release();
  const timeline = await adapter.reveal(page, { area: 'agent-timeline' });
  const short = lease.leaseId.slice(0, 4);
  await expect(
    timeline.getByRole('button', {
      name: new RegExp(`agent · ${short} testbed\\.lease\\.acquired`),
    }),
  ).toBeVisible();
  await expect(
    timeline.getByRole('button', {
      name: new RegExp(`agent · ${short} testbed\\.lease\\.released`),
    }),
  ).toBeVisible();
  await expect(timeline).not.toContainText('human');
});

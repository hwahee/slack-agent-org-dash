/**
 * Scene tests (docs/spec.md §10.2): for each core question, at the width the
 * scene happens at, the answer is on the first screen — no scrolling, no click
 * (the morning question allows the one click from "실시간" to "지난 기록").
 */
import { expect } from '@playwright/test';

import { TESTID } from '../../src/client/testing/testids';
import { test } from '../support/fixtures';
import { atWidth, expectInFirstView, runScene } from '../support/scene';

test.describe('답이 늦을 때 — 귀가 지금 살아 있나, 언제부터 먹통인가', () => {
  for (const width of [1440, 1024, 390]) {
    test(`deaf: ${width}px에서 상태 단어, ping 나이, 시작 시각이 첫 화면에`, async ({ page }) => {
      await runScene('agent-deaf-night');
      await atWidth(page, width);
      const card = page.getByTestId(TESTID.agent.healthCard);
      await expect(card.getByTestId(TESTID.agent.healthState)).toHaveText('DEAF');
      await expect(card.getByTestId(TESTID.agent.pingAge)).toHaveText(/^ping 3\.\d h ago$/);
      await expect(card.getByTestId(TESTID.agent.since)).toContainText('connection #4');
      await expectInFirstView(card.getByTestId(TESTID.agent.healthState));
      await expectInFirstView(card.getByTestId(TESTID.agent.pingAge));
      await expectInFirstView(card.getByTestId(TESTID.agent.since));
    });
  }

  test('ok: 1440px에서 OK와 몇 초 전 ping, 놓친 메시지 없음', async ({ page }) => {
    await runScene('agent-ok');
    await atWidth(page, 1440);
    const card = page.getByTestId(TESTID.agent.healthCard);
    await expect(card.getByTestId(TESTID.agent.healthState)).toHaveText('OK');
    await expect(card.getByTestId(TESTID.agent.pingAge)).toHaveText(/^ping \d+s ago$/);
    await expect(card.getByTestId(TESTID.agent.rescuedLink)).toHaveText(
      'Nothing missed in the last 24 h',
    );
    await expectInFirstView(card);
  });
});

test('답이 늦을 때 — 내 메시지는 들어왔나, 어느 길로, 얼마나 늦게 (1440px)', async ({ page }) => {
  await runScene('agent-deaf-night');
  await atWidth(page, 1440);
  const incoming = page.getByTestId(TESTID.agent.incoming);
  const latest = incoming
    .getByRole('listitem')
    .filter({ hasText: 'agent.message.observed' })
    .filter({ hasText: 'D0AGENT:1007' })
    .last(); // the newest: an earlier test's read of the same scene may still be in the list
  await expect(latest).toContainText('따라잡기로 받음');
  await expect(latest).toContainText('198.0s 늦음');
  // The list follows the newest rows by scrolling itself (not the person):
  // the list is on the first screen, and the row is in view inside it.
  await expectInFirstView(incoming);
  await expect(latest).toBeInViewport();
});

test('아침에 — 지난 몇 시간 동안 놓친 메시지와 끊김 (1440px, 한 번 눌러 지난 기록)', async ({
  page,
}) => {
  await runScene('agent-deaf-night');
  await atWidth(page, 1440);
  const link = page.getByTestId(TESTID.agent.rescuedLink);
  await expect(link).toHaveText('5 missed in the last 24 h → History');
  await expectInFirstView(link);

  await link.click();
  await expect(page).toHaveURL(/[?&]view=history/);
  const rescued = page.getByTestId(TESTID.agent.history.summary('rescued'));
  const closes = page.getByTestId(TESTID.agent.history.summary('closes'));
  const gaps = page.getByTestId(TESTID.agent.history.summary('gaps'));
  await expect(rescued.locator('.agent-stat__value')).toHaveText('5');
  await expect(closes.locator('.agent-stat__value')).toHaveText('1');
  await expect(gaps.locator('.agent-stat__value')).toHaveText('2');
  for (const card of [rescued, closes, gaps]) await expectInFirstView(card);
  await expectInFirstView(page.getByTestId(TESTID.agent.history.timeline));
  // The most delayed missed message heads the list.
  await expect(
    page.getByTestId(TESTID.agent.history.rescued).getByRole('listitem').first(),
  ).toContainText('D0AGENT:1002');
});

test('재현 실험 중 — 알아챘나(closed) 몰랐나(deaf): ping 그래프와 시간축 (1440px)', async ({
  page,
}) => {
  await runScene('agent-deaf-night');
  await atWidth(page, 1440);
  const graph = page.getByTestId(TESTID.agent.pingGraph);
  await expectInFirstView(graph);
  // A deaf socket's age is far past the limit: the graph says it went off the top.
  await expect(graph).toContainText('off the top (over 60s)');

  await page.getByTestId(TESTID.testbed.layout.view('history')).click();
  const timeline = page.getByTestId(TESTID.agent.history.timeline);
  await expectInFirstView(timeline);
  // Connection #3 ended with a close mark; #4 runs on to now (nobody noticed).
  await expect(timeline.locator('.agent-timeline__close')).toHaveCount(1);
  await expect(timeline.locator('.agent-timeline__conn')).toHaveCount(2);
  await expect(timeline.locator('.agent-timeline__health--deaf')).toHaveCount(1);
});

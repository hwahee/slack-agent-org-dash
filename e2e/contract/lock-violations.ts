/**
 * Contract 4b (docs/spec.md §11 M19): with the lease held by someone else, a
 * person pressing everything on the dashboard must not send an operation.
 * Opens every area through the adapter, presses every visible button (copy
 * and unfold too), and returns the `/testbed/api` requests the page sent that
 * are neither GET nor a read-only (`mutating: false`) action (each distinct one once), and any uncaught
 * error a press raised in the page (it would also cover the page in dev).
 */
import type { Locator, Page } from '@playwright/test';

import { manifestCores } from '../helpers';
import type { LayoutAdapter } from '../layout/types';
import { allAreas } from './areas';

/** Marks a button as pressed, so later rounds (and the whole-page pass) skip it. */
const PRESSED = 'data-lock-check-pressed';
/** Pressing reveals more buttons (unfolded JSON, opened rows): go round again, this many times at most. */
const ROUNDS = 4;

/**
 * Presses every visible button in `scope` once. It works on a snapshot of
 * the buttons, not on indices: a press can add buttons in the middle (an
 * unfolded JSON node), which would shift the rest out of reach.
 */
async function pressAll(page: Page, scope: Locator | Page): Promise<void> {
  for (let round = 0; round < ROUNDS; round += 1) {
    const buttons = await scope.locator(`button:visible:not([${PRESSED}])`).elementHandles();
    if (buttons.length === 0) return;
    for (const button of buttons) {
      // Pressing one may hide or remove others (a fold, another view): skip those.
      if (!(await button.isVisible().catch(() => false))) continue;
      await button.evaluate((element: Element, name: string) => {
        element.setAttribute(name, '');
      }, PRESSED);
      // Not clickable in time (busy machine, something on top): press it anyway,
      // so a violation is never missed because a click was skipped.
      await button
        .click({ timeout: 1000 })
        .catch(() => button.click({ force: true, timeout: 1000 }))
        .catch(() => undefined);
      // A press that opened a dialog or menu over the page: close it again.
      if ((await page.locator('[role="dialog"]:visible, [role="menu"]:visible').count()) > 0) {
        await page.keyboard.press('Escape');
      }
    }
  }
}

export async function collectLockViolations(page: Page, adapter: LayoutAdapter): Promise<string[]> {
  const cores = await manifestCores();
  const readOnly = new Set(
    cores.flatMap((core) =>
      core.actions
        .filter((action) => !action.mutating)
        .map((action) => `/testbed/api/cores/${core.id}/actions/${action.name}`),
    ),
  );
  // Each distinct violation once: the same button is pressed in its area and on the page.
  const violations = new Set<string>();
  const onRequest = (request: { url(): string; method(): string }) => {
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith('/testbed/api')) return;
    if (request.method() === 'GET') return;
    if (request.method() === 'POST' && readOnly.has(pathname)) return;
    violations.add(`${request.method()} ${pathname}`);
  };
  const onError = (error: Error) => violations.add(`page error: ${error.message}`);
  page.on('request', onRequest);
  page.on('pageerror', onError);
  try {
    for (const target of await allAreas()) {
      const area = await adapter.reveal(page, target);
      await pressAll(page, area);
    }
    await pressAll(page, page);
    // Let anything a press started reach the network.
    await page.waitForTimeout(300);
  } finally {
    page.off('request', onRequest);
    page.off('pageerror', onError);
  }
  return [...violations];
}

/**
 * Scene test helpers (docs/testbed/verification.md §5): screen size, "seen
 * without scrolling or clicking", a scene's data, the lease.
 */
import { expect, type Locator, type Page } from '@playwright/test';

import { spawn, type ChildProcess } from 'node:child_process';

import { currentInstance, takeLease } from '../helpers';

const HEIGHTS: Record<number, number> = { 1440: 900, 1024: 768, 390: 844 };

/** Sets the screen size (`height` default: 1440→900, 1024→768, 390→844, else width × 0.625) and opens `/` again. */
export async function atWidth(page: Page, width: number, height?: number): Promise<void> {
  await page.setViewportSize({
    width,
    height: height ?? HEIGHTS[width] ?? Math.round(width * 0.625),
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-layout', /.+/);
}

/**
 * The element is in the first view: with the document and every scrolling
 * ancestor at the top (nothing scrolled), at least `minVisible` of it is on
 * screen, it is displayed (display, visibility, opacity, `hidden` up the
 * tree), and no other element covers it.
 */
export async function expectInFirstView(
  locator: Locator,
  { minVisible = 1 }: { minVisible?: number } = {},
): Promise<void> {
  await expect(locator).toBeAttached();
  const problem = await locator.evaluate((element, min) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (node.scrollTop !== 0 || node.scrollLeft !== 0)
        return `an ancestor is scrolled (${node.tagName})`;
      if (node instanceof HTMLElement && node.hidden) return 'it is inside a hidden element';
      const style = getComputedStyle(node);
      if (style.display === 'none') return 'display: none on it or an ancestor';
      if (style.visibility === 'hidden' || style.visibility === 'collapse')
        return 'visibility: hidden';
      if (Number(style.opacity) === 0) return 'opacity: 0';
    }
    if (window.scrollY !== 0 || window.scrollX !== 0) return 'the document is scrolled';
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return 'it has no size';
    // Clip by the viewport and by every ancestor that clips (overflow other than visible).
    let left = Math.max(box.left, 0);
    let top = Math.max(box.top, 0);
    let right = Math.min(box.right, window.innerWidth);
    let bottom = Math.min(box.bottom, window.innerHeight);
    for (let node = element.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const clip = node.getBoundingClientRect();
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
    const visible = Math.max(0, right - left) * Math.max(0, bottom - top);
    const share = visible / (box.width * box.height);
    if (share < min) return `only ${Math.round(share * 100)}% of it is on the first screen`;
    // Covered: the topmost element at the centre of the visible part is not it or inside it.
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== element && !element.contains(hit)) {
      return `covered by ${hit.tagName.toLowerCase()}${hit.className ? `.${String(hit.className).split(' ')[0]}` : ''}`;
    }
    return null;
  }, minVisible);
  expect(problem, 'expected in the first view without scrolling or clicking').toBeNull();
}

const running: ChildProcess[] = [];
/** From the repository root (Playwright's working directory). */
const RUNNER = ['e2e', 'support', 'run-scene.ts'].join('/');

/**
 * Runs scene `name`'s setup (`defineScene`, src/server/testbed/scenes) against this
 * project's instance; cleaned up after the test. The scene runs in a Bun
 * process (e2e/support/run-scene.ts): Playwright's tests run in Node.
 */
export async function runScene(name: string): Promise<void> {
  const child = spawn('bun', [RUNNER, currentInstance(), name], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('READY')) resolve();
    });
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('exit', (code) =>
      reject(new Error(`scene '${name}' (exit ${code}): ${output.trim()}`)),
    );
  });
  running.push(child);
}

/** The fixture calls this after each test: every scene run cleans up. */
export async function cleanUpScenes(): Promise<void> {
  for (const child of running.splice(0).reverse()) {
    const done = new Promise((resolve) => child.on('exit', resolve));
    child.stdin?.end();
    await done;
  }
}

/** Runs `fn` with an agent holding the lease, then gives it back. */
export async function withLease<T>(fn: () => Promise<T>): Promise<T> {
  const lease = await takeLease();
  try {
    return await fn();
  } finally {
    await lease.release();
  }
}

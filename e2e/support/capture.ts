/**
 * The screen capture (`bun run testbed:capture`, docs/testbed/verification.md §6).
 *
 * Starts the server the way `bun run test:ui` starts its `main` instance (the
 * testbed's `e2e/testbed.ts` preparation included), or uses `--url`; then for
 * each scene: `setup` → capture `/` at every size, light and dark, in Korean
 * (and again with an agent holding the lease with `--lease`) → clean up.
 * Writes `<out>/<scene>/<width>-<theme>[-<view>][-lease].png` and
 * `<out>/<scene>/index.md`. Runs in Bun (the scene modules use Bun APIs).
 */
import { chromium, type Browser } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { TESTID } from '../../src/client/testing/testids';
import { loadScenes, runSceneSetup, type LoadedScene } from '../../src/server/testbed/scenes';
import {
  captureIndex,
  captureShots,
  type CaptureOptions,
  type CaptureShot,
} from '../../src/server/testbed/scenes/capture';
import { restCall, type SmokeTarget } from '../../src/server/testbed/smoke/context';
import { StartError, type LocalTestbed } from '../../src/server/testbed/smoke/server';
import { startSetupTestbed, type UiTestbedSetup } from './testbed-setup';

/** 0 done, 1 no such scene (or a capture failed), 2 the server did not start. */
export type CaptureExitCode = 0 | 1 | 2;

interface CaptureRun {
  /** The testbed's preparation (`e2e/testbed.ts`); not used with `--url`. */
  setup: UiTestbedSetup;
  /**
   * The server it starts, when not this repository's (`src/server/index.ts`):
   * another entry and env, with the same setup. Not used with `--url`.
   */
  server?: { entry: string; env: Record<string, string> };
  /** Called with the server it started, before any capture (tests read its environment). */
  onServer?: (testbed: LocalTestbed) => Promise<void> | void;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

/** Opens `/` (with `?view=`) at the shot's size and theme, in Korean, and saves it. */
async function shoot(
  browser: Browser,
  target: SmokeTarget,
  options: CaptureOptions,
  shot: CaptureShot,
  file: string,
): Promise<void> {
  const context = await browser.newContext({
    viewport: shot.size,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    colorScheme: shot.theme,
  });
  await context.addInitScript((theme) => {
    localStorage.setItem('app.theme', theme);
    localStorage.setItem('app.locale', 'ko');
  }, shot.theme);
  const page = await context.newPage();
  try {
    const url = new URL('/', target.url);
    if (shot.view !== undefined) url.searchParams.set('view', shot.view);
    await page.goto(url.href);
    await page.locator('html[data-layout]').waitFor();
    await page.getByTestId(TESTID.testbed.statusBar.root).waitFor();
    await page
      .locator(`html[data-lease="${shot.lease ? 'agent' : 'none'}"]`)
      .waitFor({ timeout: 10_000 });
    // Let the first fetches land and the live updates settle.
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await page.screenshot({ path: file, fullPage: options.full, animations: 'disabled' });
  } finally {
    await context.close();
  }
}

async function captureScene(
  browser: Browser,
  target: SmokeTarget,
  options: CaptureOptions,
  scene: LoadedScene,
  log: (line: string) => void,
): Promise<void> {
  const { name } = scene.definition;
  const { skipped, cleanup } = await runSceneSetup(target, scene.definition);
  if (skipped !== undefined) {
    log(`SKIP ${name}: ${skipped}`);
    return;
  }
  try {
    const dir = resolve(options.out, name);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const shots = captureShots(options);
    let lease: string | undefined;
    try {
      for (const shot of shots) {
        if (shot.lease && lease === undefined) {
          const taken = await restCall<{ leaseId: string }>(target, 'POST', '/lease', {
            actor: 'agent',
          });
          if (taken.status !== 200) throw new Error(`lease: HTTP ${taken.status}`);
          lease = taken.body.leaseId;
        }
        await shoot(browser, target, options, shot, join(dir, shot.file));
      }
    } finally {
      if (lease !== undefined) {
        await restCall(target, 'DELETE', '/lease', { actor: 'agent', lease });
      }
    }
    await writeFile(join(dir, 'index.md'), captureIndex(scene.definition, shots, options));
    log(`${name}: ${shots.length} captures → ${join(options.out, name)}/`);
  } finally {
    await cleanup();
  }
}

export async function runCapture(
  options: CaptureOptions,
  { setup, server, onServer, log = console.log, error = console.error }: CaptureRun,
): Promise<CaptureExitCode> {
  const all = await loadScenes();
  const scenes =
    options.scene === undefined
      ? all
      : all.filter((scene) => scene.definition.name === options.scene);
  if (scenes.length === 0) {
    error(
      options.scene === undefined
        ? 'no scenes: write one in src/server/testbed/cores/<core>/scenes/*.scene.ts'
        : `no scene '${options.scene}'`,
    );
    error(`scenes: ${all.map((scene) => scene.definition.name).join(', ') || '(none)'}`);
    return 1;
  }

  let testbed: LocalTestbed | undefined;
  let target: SmokeTarget;
  if (options.url === undefined) {
    try {
      testbed = await startSetupTestbed(setup, server ?? {});
    } catch (failure) {
      error(failure instanceof StartError ? failure.message : String(failure));
      return 2;
    }
    target = { url: testbed.url };
  } else {
    const token = process.env.TESTBED_CONTROL_TOKEN;
    target = { url: options.url, ...(token ? { token } : {}) };
  }

  let browser: Browser | undefined;
  try {
    if (testbed !== undefined) await onServer?.(testbed);
    browser = await chromium.launch();
    for (const scene of scenes) await captureScene(browser, target, options, scene, log);
    return 0;
  } catch (failure) {
    error(failure instanceof Error ? failure.message : String(failure));
    return 1;
  } finally {
    await browser?.close();
    await testbed?.stop();
  }
}

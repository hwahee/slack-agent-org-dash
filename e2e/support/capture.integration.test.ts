/**
 * `bun run testbed:capture` end to end (docs/spec.md §11 M20): the captures
 * and `index.md` of `sample-busy`, the lease set, an unknown scene, and the
 * testbed's `prepare` env reaching the capture server (read from
 * `/proc/<pid>/environ`, as for the UI test server).
 *
 * The server is the variant one with the sample core and the default layout
 * (`e2e/fixtures/server.ts`): `sample-busy` is the sample core's scene, and a
 * testbed that dropped the sample core from `CORES` runs this test too (issue #30).
 *
 * It needs Chromium, so it runs only with `TESTBED_CAPTURE=1`
 * (`bun run test:capture`; CI runs it after installing the browser).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readdir, readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseCaptureArgs } from '../../src/server/testbed/scenes/capture';
import { runCapture } from './capture';

const ON = process.env.TESTBED_CAPTURE === '1';
const SAMPLE_SERVER = {
  entry: 'e2e/fixtures/server.ts',
  env: { FIXTURE_LAYOUT: 'default', FIXTURE_CORES: 'sample' },
};

async function processEnv(pid: number): Promise<Record<string, string>> {
  const raw = await readFile(`/proc/${pid}/environ`, 'utf8');
  return Object.fromEntries(
    raw
      .split('\0')
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]),
  );
}

describe.skipIf(!ON)('testbed:capture', () => {
  let out = '';
  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), 'testbed-capture-'));
  });
  afterAll(async () => {
    await rm(out, { recursive: true, force: true });
  });

  test('sample-busy: 6 captures and index.md; the prepare env is on the server', async () => {
    let env: Record<string, string> = {};
    const code = await runCapture(parseCaptureArgs(['--scene', 'sample-busy', '--out', out]), {
      setup: { env: { TESTBED_UI_PROBE: '1' }, prepare: () => ({ TESTBED_UI_PREPARED: 'yes' }) },
      server: SAMPLE_SERVER,
      onServer: async (testbed) => {
        if (process.platform === 'linux') env = await processEnv(testbed.pid);
      },
      log: () => undefined,
    });
    expect(code).toBe(0);
    const files = (await readdir(join(out, 'sample-busy'))).sort();
    expect(files).toEqual([
      '1024-dark.png',
      '1024-light.png',
      '1440-dark.png',
      '1440-light.png',
      '390-dark.png',
      '390-light.png',
      'index.md',
    ]);
    const index = await readFile(join(out, 'sample-busy', 'index.md'), 'utf8');
    expect(index).toContain('# 장면 `sample-busy`');
    if (process.platform === 'linux') {
      expect(env.TESTBED_UI_PROBE).toBe('1');
      expect(env.TESTBED_UI_PREPARED).toBe('yes');
    }
  }, 180_000);

  test('--lease: 12 captures', async () => {
    const code = await runCapture(
      parseCaptureArgs(['--scene', 'sample-busy', '--lease', '--out', out]),
      { setup: {}, server: SAMPLE_SERVER, log: () => undefined },
    );
    expect(code).toBe(0);
    const pngs = (await readdir(join(out, 'sample-busy'))).filter((file) => file.endsWith('.png'));
    expect(pngs).toHaveLength(12);
    expect(pngs.filter((file) => file.endsWith('-lease.png'))).toHaveLength(6);
  }, 240_000);

  test('an unknown scene: exit 1 and the list of scenes', async () => {
    const lines: string[] = [];
    const code = await runCapture(parseCaptureArgs(['--scene', 'none', '--out', out]), {
      setup: {},
      error: (line) => lines.push(line),
    });
    expect(code).toBe(1);
    expect(lines[0]).toBe("no scene 'none'");
    expect(lines[1]).toContain('sample-busy');
  });
});

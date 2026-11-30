/**
 * The downstream simulation (docs/spec.md §11 M15, issue #30): a testbed
 * repository that only did what the guide says — renamed the package, moved
 * the port block, dropped the sample core from `CORES` for a core of its own,
 * put a layout of its own in `cores/layout.tsx` — must still pass the common
 * runtime's tests. In a temporary copy of this working tree: `name` →
 * `testbed-demo`, `PORT_BLOCK` → 40990, `CORES` → the observer core, the
 * layout → the test layout `alt` (its adapter in `e2e/layout/adapter.ts`, its
 * styles in `cores/layout.css`); then `bun test` (no Python tests),
 * `bun run testbed:smoke` and, with `TESTBED_DOWNSTREAM_UI=1`,
 * `bun run test:ui` and `bun run test:capture`.
 *
 * It takes minutes, so it runs only with `TESTBED_DOWNSTREAM=1`
 * (`bun run test:downstream`; CI runs it). The copy does not set it, so the
 * copy does not run itself.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { REPO_ROOT } from './smoke/load';

const ON = process.env.TESTBED_DOWNSTREAM === '1';
const UI = process.env.TESTBED_DOWNSTREAM_UI === '1';

let copy = '';

/** The env the copy's commands run with: none of this run's switches. */
function copyEnv(): Record<string, string | undefined> {
  const {
    TESTBED_DOWNSTREAM: _on,
    TESTBED_DOWNSTREAM_UI: _ui,
    TESTBED_REQUIRE_PYTHON: _python,
    ...rest
  } = process.env;
  return { ...rest, TESTBED_SKIP_PYTHON: '1' };
}

async function run(command: string[]): Promise<{ code: number; output: string }> {
  const child = Bun.spawn(command, {
    cwd: copy,
    env: copyEnv(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, output: `${stdout}\n${stderr}` };
}

/** The last lines, for a failure message. */
function tail(output: string, lines = 60): string {
  return output.trim().split('\n').slice(-lines).join('\n');
}

describe.skipIf(!ON)('a downstream testbed (temporary copy)', () => {
  beforeAll(async () => {
    copy = await mkdtemp(join(tmpdir(), 'testbed-downstream-'));
    const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard', '-z'], {
      cwd: REPO_ROOT,
    });
    const files = listed.stdout.toString().split('\0').filter(Boolean);
    for (const file of files) {
      if (file.startsWith('.claude/')) continue;
      await mkdir(dirname(join(copy, file)), { recursive: true });
      await cp(join(REPO_ROOT, file), join(copy, file)).catch(() => undefined);
    }
    await symlink(join(REPO_ROOT, 'node_modules'), join(copy, 'node_modules'));

    const pkg = JSON.parse(await readFile(join(copy, 'package.json'), 'utf8')) as {
      name: string;
    };
    pkg.name = 'testbed-demo';
    await writeFile(join(copy, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
    const block = join(copy, 'src/server/testbed/cores/port-block.ts');
    await writeFile(
      block,
      (await readFile(block, 'utf8')).replace(/PORT_BLOCK = \d+/, 'PORT_BLOCK = 40990'),
    );
    await writeFile(
      join(copy, 'src/server/testbed/cores/index.ts'),
      [
        "import type { AnyCoreDefinition } from '../core-host';",
        "import { observerCore } from '../testing/observer-core';",
        '',
        'export const CORES: readonly AnyCoreDefinition[] = [observerCore];',
        '',
      ].join('\n'),
    );
    // A layout unlike the default one (id `alt`: views, folded regions, no tabs).
    await writeFile(
      join(copy, 'src/client/testbed/cores/layout.tsx'),
      "export { altLayout as layout } from '../../../../e2e/fixtures/alt-layout/layout';\n",
    );
    await writeFile(
      join(copy, 'src/client/testbed/cores/layout.css'),
      "@import '../../../../e2e/fixtures/alt-layout/alt.css';\n",
    );
    await writeFile(
      join(copy, 'e2e/layout/adapter.ts'),
      "export { altAdapter as adapter } from '../fixtures/alt-layout/adapter';\n",
    );
  }, 120_000);

  afterAll(async () => {
    if (copy !== '') await rm(copy, { recursive: true, force: true });
  });

  test('bun test (without the Python tests) passes', async () => {
    const { code, output } = await run(['bun', 'test']);
    expect(code, tail(output)).toBe(0);
    console.log(
      `downstream bun test: ${/\d+ pass\n\s*\d+ skip\n\s*\d+ fail|\d+ pass\n\s*\d+ fail/.exec(output)?.[0].replace(/\s+/g, ' ') ?? '?'}`,
    );
    // The common tests really ran there.
    expect(Number(/(\d+) pass/.exec(output)?.[1] ?? 0)).toBeGreaterThan(200);
    expect(output).toMatch(/\b0 fail/);
  }, 600_000);

  test('bun run testbed:smoke passes; the sample scenarios SKIP', async () => {
    const { code, output } = await run(['bun', 'run', 'testbed:smoke']);
    expect(code, tail(output)).toBe(0);
    expect(output).toContain('PASS observer-peek');
    expect(output).toMatch(/SKIP sample-echo/);
  }, 300_000);

  test.skipIf(!UI)(
    'bun run test:ui: the contract tests pass on the observer core and its layout, the sample-core tests skip',
    async () => {
      const { code, output } = await run(['bun', 'run', 'test:ui']);
      expect(code, tail(output)).toBe(0);
      expect(output).not.toMatch(/\d+ failed/);
      // Every sample-core test skipped (`-`), none ran (`✓`).
      expect(output).toMatch(/-\s+\d+ \[sample\] › e2e\/sample\//);
      expect(output).not.toMatch(/✓\s+\d+ \[sample\]/);
      // The testbed's own instance (`main`, the observer core here) ran the contracts.
      expect(output).toMatch(/✓\s+\d+ \[contract\] › e2e\/contract\/lock\.e2e\.ts:\d+:\d+ › 4b\./);
      expect(output).toMatch(/✓\s+\d+ \[contract\] › e2e\/contract\/cores\.e2e\.ts:\d+:\d+ › 6\./);
      // The common runtime's own instances draw the default layout whatever the testbed's is.
      for (const project of ['contract-observer', 'contract-worker']) {
        expect(output).toMatch(
          new RegExp(`✓\\s+\\d+ \\[${project}\\] › e2e/contract/lock\\.e2e\\.ts:\\d+:\\d+ › 4b\\.`),
        );
      }
      console.log(
        `downstream test:ui: ${/\d+ (passed|skipped)[\s\S]*$/.exec(output)?.[0].replace(/\s+/g, ' ') ?? '?'}`,
      );
    },
    600_000,
  );

  test.skipIf(!UI)(
    'bun run test:capture: the sample-core scene on the variant server',
    async () => {
      const { code, output } = await run(['bun', 'run', 'test:capture']);
      expect(code, tail(output)).toBe(0);
      expect(output).toMatch(/\b0 fail/);
      expect(output).not.toMatch(/\b0 pass/);
    },
    600_000,
  );
});

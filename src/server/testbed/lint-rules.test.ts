/**
 * The ESLint rule that keeps cores reproducible: `Math.random()` fails lint
 * under `src/server/testbed/cores/**` and the common runtime's test cores
 * `src/server/testbed/testing/*-core/**` (docs/testbed/faults-and-seed.md §2).
 * Lints source text against the repository's own config; type-aware rules
 * are off because the text is not a file in the TypeScript project.
 */
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

const root = join(import.meta.dir, '../../..');
const eslint = new ESLint({ cwd: root, overrideConfig: [tseslint.configs.disableTypeChecked] });

async function ruleIds(code: string, file: string): Promise<(string | null)[]> {
  const [result] = await eslint.lintText(code, { filePath: join(root, file) });
  return result?.messages.map((message) => message.ruleId) ?? [];
}

describe('no Math.random in cores', () => {
  test('a core using Math.random() fails lint', async () => {
    expect(
      await ruleIds(
        'export const roll = Math.random();\n',
        'src/server/testbed/cores/sample/roll.ts',
      ),
    ).toEqual(['no-restricted-properties']);
  });

  test('the common runtime’s test cores (testing/*-core) are cores too', async () => {
    expect(
      await ruleIds(
        'export const roll = Math.random();\n',
        'src/server/testbed/testing/sample-core/roll.ts',
      ),
    ).toEqual(['no-restricted-properties']);
  });

  test('outside cores it is not this rule’s business', async () => {
    expect(
      await ruleIds('export const roll = Math.random();\n', 'src/server/testbed/events/roll.ts'),
    ).toEqual([]);
  });
});

describe('layouts use the common dashboard through widgets.ts only', () => {
  const restricted = '@typescript-eslint/no-restricted-imports';

  test('a layout file importing ../views/event-log fails lint; widgets.ts and registry.ts pass', async () => {
    const file = 'src/client/testbed/cores/try-layout.tsx';
    expect(await ruleIds("export { EventLog } from '../views/event-log';\n", file)).toEqual([
      restricted,
    ]);
    expect(await ruleIds("export { EventLog } from '../widgets';\n", file)).toEqual([]);
    expect(await ruleIds("export type { DashboardLayout } from '../registry';\n", file)).toEqual(
      [],
    );
  });

  test('the client boundaries still hold there (server runtime code), and in the test layouts', async () => {
    expect(
      await ruleIds(
        "export { CORES } from '../../../server/testbed/cores';\n",
        'src/client/testbed/cores/try-layout.tsx',
      ),
    ).toEqual([restricted]);
    expect(
      await ruleIds(
        "export { StatsPanel } from '../../../src/client/testbed/views/stats-panel';\n",
        'e2e/fixtures/alt-layout/try.tsx',
      ),
    ).toEqual([restricted]);
  });

  test('the rest of the client is not limited this way', async () => {
    expect(
      await ruleIds(
        "export { EventLog } from '../views/event-log';\n",
        'src/client/testbed/dashboard/try.tsx',
      ),
    ).toEqual([]);
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkNames, defineScene, loadScenes, missingCores, runSceneSetup } from './index';

const scene = (name: string, cores?: string[]) =>
  defineScene({
    name,
    title: name,
    spec: 'docs/spec.md §10.1',
    ...(cores === undefined ? {} : { requires: { cores } }),
    setup: () => Promise.resolve(),
  });

describe('scenes', () => {
  let root = '';
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'scenes-'));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('a repeated name is an error that names both files', () => {
    expect(() =>
      checkNames([
        { definition: scene('busy'), file: 'a.scene.ts' },
        { definition: scene('busy'), file: 'b.scene.ts' },
      ]),
    ).toThrow("scene name 'busy' is used twice: a.scene.ts and b.scene.ts");
    expect(() => checkNames([{ definition: scene('busy'), file: 'a.scene.ts' }])).not.toThrow();
  });

  test('the cores a scene needs that the instance lacks', () => {
    expect(missingCores(scene('any'), ['sample'])).toEqual([]);
    expect(missingCores(scene('two', ['sample', 'py-echo']), ['sample'])).toEqual(['py-echo']);
  });

  test('a scene whose cores the instance lacks is skipped; its setup does not run', async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json({ name: 'testbed-demo', version: '0', cores: [{ id: 'observer' }] }),
    });
    try {
      let ran = false;
      const result = await runSceneSetup(
        { url: server.url.href },
        defineScene({
          name: 'needs-sample',
          title: '',
          spec: '',
          requires: { cores: ['sample'] },
          setup: () => {
            ran = true;
            return Promise.resolve();
          },
        }),
      );
      expect(result.skipped).toBe('requires core sample');
      expect(ran).toBe(false);
      await result.cleanup();
    } finally {
      await server.stop(true);
    }
  });

  test('loads the scene files of testbed cores and test cores, in path order', async () => {
    const write = async (dir: string, file: string, body: string) => {
      await mkdir(join(root, dir), { recursive: true });
      await writeFile(join(root, dir, file), body);
    };
    const body = (name: string) =>
      `export default { name: '${name}', title: '', spec: '', setup: async () => {} };\n`;
    await write('src/server/testbed/cores/demo/scenes', 'b.scene.ts', body('demo-b'));
    await write('src/server/testbed/cores/demo/scenes', 'a.scene.ts', body('demo-a'));
    await write('src/server/testbed/testing/sample-core/scenes', 'x.scene.ts', body('sample-x'));
    await write('src/server/testbed/cores/demo/scenes', 'notes.ts', 'export default 1;\n');
    const scenes = await loadScenes(root);
    expect(scenes.map((entry) => [entry.definition.name, entry.file])).toEqual([
      ['demo-a', 'src/server/testbed/cores/demo/scenes/a.scene.ts'],
      ['demo-b', 'src/server/testbed/cores/demo/scenes/b.scene.ts'],
      ['sample-x', 'src/server/testbed/testing/sample-core/scenes/x.scene.ts'],
    ]);

    await write('src/server/testbed/cores/demo/scenes', 'bad.scene.ts', 'export default 1;\n');
    await expect(loadScenes(root)).rejects.toThrow(
      'src/server/testbed/cores/demo/scenes/bad.scene.ts: default export is not defineScene({...})',
    );
  });
});

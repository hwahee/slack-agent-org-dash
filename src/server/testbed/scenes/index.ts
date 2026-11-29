/**
 * Scenes (docs/testbed/verification.md §5.5): the
 * state a screen is looked at in — for scene tests (`runScene`) and the screen
 * capture (`bun run testbed:capture`). A scene file default-exports
 * `defineScene({...})`; its `setup` gets the same `t` as a smoke scenario,
 * and what it leaves (an open Run, the lease, connections) is cleaned up after.
 *
 *   src/server/testbed/cores/<core>/scenes/*.scene.ts     (a testbed's)
 *   src/server/testbed/testing/<core>/scenes/*.scene.ts   (the common runtime's test cores')
 */
import { relative } from 'node:path';

import { cleanUp, createContext, ScenarioState, type SmokeTarget } from '../smoke/context';
import type { SmokeContext } from '../smoke/index';
import { REPO_ROOT } from '../smoke/load';
import { fetchManifest } from '../smoke/runner';

export interface SceneDefinition {
  /** Unique among all scenes. */
  name: string;
  title: string;
  /** The spec line it comes from, e.g. `docs/spec.md §10.1 장면 1`. */
  spec: string;
  /** Skipped when the manifest lacks one of these cores. */
  requires?: { cores?: string[] };
  setup(t: SmokeContext): Promise<void>;
}

/** @public the scene contract */
export function defineScene(definition: SceneDefinition): SceneDefinition {
  return definition;
}

export interface LoadedScene {
  definition: SceneDefinition;
  file: string;
}

const SCENE_GLOBS = [
  'src/server/testbed/cores/*/scenes/*.scene.ts',
  'src/server/testbed/testing/*/scenes/*.scene.ts',
];

function isScene(value: unknown): value is SceneDefinition {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as SceneDefinition).name === 'string' &&
    typeof (value as SceneDefinition).setup === 'function'
  );
}

/** Every scene, in path order; a repeated name is an error. */
export async function loadScenes(root = REPO_ROOT): Promise<LoadedScene[]> {
  const files = SCENE_GLOBS.flatMap((glob) =>
    [...new Bun.Glob(glob).scanSync({ cwd: root, absolute: true })].sort(),
  );
  const scenes: LoadedScene[] = [];
  for (const path of files) {
    const module = (await import(path)) as { default?: unknown };
    const file = relative(root, path);
    if (!isScene(module.default))
      throw new Error(`${file}: default export is not defineScene({...})`);
    scenes.push({ definition: module.default, file });
  }
  checkNames(scenes);
  return scenes;
}

/** Throws when two scenes share a name. */
export function checkNames(scenes: readonly LoadedScene[]): void {
  const seen = new Map<string, string>();
  for (const { definition, file } of scenes) {
    const other = seen.get(definition.name);
    if (other !== undefined) {
      throw new Error(`scene name '${definition.name}' is used twice: ${other} and ${file}`);
    }
    seen.set(definition.name, file);
  }
}

/** The cores a scene needs that the instance does not run (empty: it can run). */
export function missingCores(scene: SceneDefinition, cores: readonly string[]): string[] {
  return (scene.requires?.cores ?? []).filter((core) => !cores.includes(core));
}

/**
 * Runs a scene's `setup` against an instance, then gives back the lease its
 * sessions took (what it built stays: the open Run, connections). Resolves
 * with `cleanup` (ends the Run it left open, closes its sessions and
 * connections), or with `skipped` when the instance lacks a core it needs.
 */
export async function runSceneSetup(
  target: SmokeTarget,
  scene: SceneDefinition,
): Promise<{ skipped?: string; cleanup: () => Promise<void> }> {
  const manifest = await fetchManifest(target);
  const missing = missingCores(
    scene,
    manifest.cores.map((core) => core.id),
  );
  if (missing.length > 0) {
    return { skipped: `requires core ${missing.join(', ')}`, cleanup: () => Promise.resolve() };
  }
  const state = new ScenarioState(target, `scene:${scene.name}`);
  try {
    const t = await createContext(state, manifest);
    await scene.setup(t);
    // An MCP session takes the lease with its first operation. The scene is
    // the data; whether the lease is held is the caller's (`--lease`, `withLease`).
    for (const session of state.sessions) await session.tool('release_control');
  } catch (error) {
    await cleanUp(state);
    throw error;
  }
  return { cleanup: () => cleanUp(state) };
}

/**
 * Runs one scene's setup for a UI test, in Bun (the scene and smoke modules
 * use Bun APIs; Playwright's tests run in Node):
 *
 *   bun e2e/support/run-scene.ts <instance url> <scene name>
 *
 * Prints `READY` once set up (or `SKIP <reason>` / an error and exit 1), then
 * waits for stdin to close and cleans up (ends the Run it left open, gives
 * back the lease, closes its sessions and connections).
 */
import { loadScenes, runSceneSetup } from '../../src/server/testbed/scenes';

const [url, name] = Bun.argv.slice(2);
if (url === undefined || name === undefined) {
  console.error('usage: bun e2e/support/run-scene.ts <instance url> <scene name>');
  process.exit(2);
}
const scenes = await loadScenes();
const scene = scenes.find((entry) => entry.definition.name === name);
if (!scene) {
  console.error(
    `no scene '${name}'; there are: ${scenes.map((entry) => entry.definition.name).join(', ') || '(none)'}`,
  );
  process.exit(1);
}
const { skipped, cleanup } = await runSceneSetup({ url }, scene.definition);
if (skipped !== undefined) {
  console.log(`SKIP ${skipped}`);
  process.exit(1);
}
console.log('READY');
for await (const _ of Bun.stdin.stream()) {
  // Wait for the test to close stdin.
}
await cleanup();
process.exit(0);

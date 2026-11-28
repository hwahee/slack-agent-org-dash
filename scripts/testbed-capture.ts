/**
 * `bun run testbed:capture` — screen captures of each scene
 * (docs/testbed/verification.md §6; the work is in e2e/support/capture.ts).
 *
 *   bun run testbed:capture                          # every scene, 1440/1024/390, light and dark
 *   bun run testbed:capture --scene sample-busy --lease
 *   bun run testbed:capture --url http://localhost:40000 --views live,history
 *
 * Exit codes: 0 done, 1 no such scene (or a bad option), 2 the server did not start.
 */
import { runCapture } from '../e2e/support/capture';
import { setup } from '../e2e/testbed';
import {
  CAPTURE_USAGE,
  CaptureUsageError,
  parseCaptureArgs,
} from '../src/server/testbed/scenes/capture';

try {
  process.exit(await runCapture(parseCaptureArgs(Bun.argv.slice(2)), { setup }));
} catch (error) {
  if (!(error instanceof CaptureUsageError)) throw error;
  console.error(`${error.message}\n\n${CAPTURE_USAGE}`);
  process.exit(1);
}

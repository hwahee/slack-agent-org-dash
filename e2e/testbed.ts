/**
 * This testbed's UI test environment (docs/testbed/verification.md §5). The
 * file is the testbed's: a testbed repository fills it in and the common
 * runtime never edits it again.
 *
 * The agent core reads an empty folder of its own here, never a real agent's.
 * Scenes (src/server/testbed/cores/agent/scenes/) write synthetic records
 * into it and reset the core.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SCENE_MARKER } from '../src/server/testbed/cores/agent/scenes/scene-data';
import type { UiTestbedSetup } from './support/testbed-setup';

/** UI 시험(`bun run test:ui`)과 화면 캡처(`bun run testbed:capture`)가 띄우는 서버의 준비. */
export const setup: UiTestbedSetup = {
  // 지난 기록 시간축이 24시간을 그릴 수 있게 하루치를 읽음
  env: { AGENT_BACKFILL_MINUTES: '1440' },
  async prepare({ tmpDir }) {
    const dataDir = join(tmpDir, 'agent-data');
    await mkdir(join(dataDir, 'diag'), { recursive: true });
    // Scenes write only a folder that carries this marker (scene-data.ts).
    await writeFile(join(dataDir, SCENE_MARKER), 'synthetic agent data for UI tests\n');
    return { AGENT_DATA_DIR: dataDir };
  },
};

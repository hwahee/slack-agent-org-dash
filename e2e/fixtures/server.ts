/**
 * The UI tests' variant servers (docs/spec.md §2, M17 result): the same
 * server start as `src/server/index.ts` with another client entry or core
 * list. Not part of `dist/`.
 *
 *   bun e2e/fixtures/server.ts            # FIXTURE_LAYOUT=alt|default, FIXTURE_CORES=sample|observer|worker|none
 *
 * `default` is the default layout itself (`./default-layout/`), not the
 * testbed's `cores/layout.tsx`: these instances check the common runtime, so a
 * testbed that changed its layout gets the same instances (issue #30).
 * `worker`: the sample core and `fake-remote`, a worker core (its workers are
 * the fake core run with `--worker`, src/server/testbed/external/fake-core.ts).
 * `none`: no core of its own, only the example cores `TESTBED_EXAMPLE_CORES` names.
 */
import altHomepage from './alt-layout/index.html';
import defaultHomepage from './default-layout/index.html';
import { startServer } from '../../src/server/start';
import type { AnyCoreDefinition } from '../../src/server/testbed/core-host';
import { defineExternalCore } from '../../src/server/testbed/external/define';
import { observerCore } from '../../src/server/testbed/testing/observer-core';
import { sampleCore } from '../../src/server/testbed/testing/sample-core';

const fakeRemote = defineExternalCore({
  id: 'fake-remote',
  kind: 'passive',
  title: 'Fake (remote workers)',
  transport: 'worker',
});

const CORE_SETS: Record<string, readonly AnyCoreDefinition[]> = {
  sample: [sampleCore],
  observer: [observerCore],
  worker: [sampleCore, fakeRemote],
  none: [],
};

const layout = process.env.FIXTURE_LAYOUT ?? 'alt';
const cores = CORE_SETS[process.env.FIXTURE_CORES ?? 'sample'];
if (!cores) throw new Error(`FIXTURE_CORES: one of ${Object.keys(CORE_SETS).join(', ')}`);

await startServer({ cores, homepage: layout === 'alt' ? altHomepage : defaultHomepage });

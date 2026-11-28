/**
 * The UI tests' variant servers (docs/spec.md §2, M17 result): the same
 * server start as `src/server/index.ts` with another client entry or core
 * list. Not part of `dist/`.
 *
 *   bun e2e/fixtures/server.ts            # FIXTURE_LAYOUT=alt|default, FIXTURE_CORES=sample|observer
 */
import altHomepage from './alt-layout/index.html';
import defaultHomepage from '../../src/client/index.html';
import { startServer } from '../../src/server/start';
import type { AnyCoreDefinition } from '../../src/server/testbed/core-host';
import { observerCore } from '../../src/server/testbed/testing/observer-core';
import { sampleCore } from '../../src/server/testbed/testing/sample-core';

const CORE_SETS: Record<string, readonly AnyCoreDefinition[]> = {
  sample: [sampleCore],
  observer: [observerCore],
};

const layout = process.env.FIXTURE_LAYOUT ?? 'alt';
const cores = CORE_SETS[process.env.FIXTURE_CORES ?? 'sample'];
if (!cores) throw new Error(`FIXTURE_CORES: one of ${Object.keys(CORE_SETS).join(', ')}`);

await startServer({ cores, homepage: layout === 'alt' ? altHomepage : defaultHomepage });

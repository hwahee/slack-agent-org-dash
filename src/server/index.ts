/**
 * Server entrypoint.
 *
 *   bun --watch src/server/index.ts   # development (client HMR included)
 *   bun dist/index.js                 # production (client bundled in)
 *
 * The HTML import below makes Bun bundle and serve the React client from this
 * same process: with `bun build --target bun` the built server artifact
 * CONTAINS the built client, so one deployable unit always ships matching
 * client and server code (see @shared/api/version for the skew handshake).
 */
import homepage from '../client/index.html';
import { startServer } from './start';
import { CORES } from './testbed/cores';

await startServer({ cores: CORES, homepage });

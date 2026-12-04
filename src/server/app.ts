/**
 * Assembles the HTTP surface (API routes) as plain data, separate from
 * `Bun.serve` so integration tests can boot the exact same app on an
 * ephemeral port. The static client routes are added only by the real
 * entrypoint (src/server/index.ts).
 */
import type { Container } from './container';
import type { HttpDeps } from './http/respond';
import { apiFallbackRoutes } from './routes/api-fallback';
import { authRoutes } from './routes/auth';
import { fileCollectionRoutes, fileContentRoute, fileItemRoutes } from './routes/files';
import { livenessRoute, readinessRoute, type AppState } from './routes/health';
import { sitemapRoute } from './routes/sitemap';
import type { WorkerSocketData } from './testbed/external/workers';
import { testbedRoutes, type SocketData, type TestbedHttp } from './testbed/http/routes';

/** A worker's JSON-RPC message is at most 1 MiB; a bigger frame closes with 1009. */
const MAX_FRAME_BYTES = 1024 * 1024;

function isWorker(
  ws: Bun.ServerWebSocket<SocketData>,
): ws is Bun.ServerWebSocket<WorkerSocketData> {
  return ws.data.kind === 'worker';
}

/** `testbed` is the control plane mounted under `/testbed/*`. */
export function buildApp(container: Container, state: AppState, testbed: TestbedHttp) {
  const deps: HttpDeps = { config: container.config, log: container.log };

  return {
    routes: {
      '/api/health/live': livenessRoute(),
      '/api/health/ready': readinessRoute(container, state),
      '/api/files': fileCollectionRoutes(container, deps),
      '/api/files/:id': fileItemRoutes(container, deps),
      ...(container.config.authDriver === 'oidc' ? authRoutes(container, deps) : {}),
      /** Unknown API paths/methods → JSON 404, never the SPA's index.html. */
      '/api/*': apiFallbackRoutes(deps),
      /**
       * Public service directory (NOT the crawler's sitemap.xml). Lives
       * outside /api because it is a static, cacheable document rather than
       * part of the application API.
       */
      '/sitemap.json': sitemapRoute(deps),
      ...testbedRoutes(testbed, deps),
      /** Uploaded files' bytes — the origin a CDN pulls from (routes/files.ts). */
      '/files/:name': fileContentRoute(container, deps),
    },

    websocket: {
      maxPayloadLength: MAX_FRAME_BYTES,
      open(ws: Bun.ServerWebSocket<SocketData>) {
        if (isWorker(ws)) testbed.workers.open(ws);
        else testbed.hub.open(ws);
      },
      message(ws: Bun.ServerWebSocket<SocketData>, message: string | Buffer) {
        // The dashboard operates over REST; only workers speak over WS.
        if (isWorker(ws)) testbed.workers.message(ws, message);
      },
      close(ws: Bun.ServerWebSocket<SocketData>, code: number, reason: string) {
        if (isWorker(ws)) testbed.workers.close(ws, code, reason);
        else testbed.hub.close(ws);
      },
    },

    /** Fallback for anything no route matched (API-only mode, e.g. tests). */
    fetch: () => new Response('Not Found', { status: 404 }),
  };
}

/**
 * Everything the testbed mounts on the HTTP server: REST, MCP, the WS upgrade and
 * the local-only emergency lease release used by `bun run testbed:release`.
 */
import { json, type HttpDeps } from '../../http/respond';
import type { ControlService } from '../control/service';
import { isLoopback, type WorkerGateway, type WorkerSocketData } from '../external/workers';
import type { McpEndpoint } from '../mcp/endpoint';
import { humanCaller, type ControlAuth } from './auth';
import { testbedRestRoutes } from './rest';
import type { TestbedSocketHub } from './ws';

const RELEASE_PATH = '/testbed/internal/release';

export interface TestbedHttp {
  control: ControlService;
  hub: TestbedSocketHub;
  mcp: McpEndpoint;
  auth: ControlAuth;
  workers: WorkerGateway;
}

/** What a dashboard WebSocket carries. */
export interface TestbedSocketData {
  kind: 'testbed';
}

/** What each socket carries: a dashboard stream or a remote worker. */
export type SocketData = TestbedSocketData | WorkerSocketData;

export function testbedRoutes(testbed: TestbedHttp, deps: HttpDeps) {
  return {
    ...testbedRestRoutes(testbed.control, deps, testbed.auth),
    /** MCP Streamable HTTP (agents); auth and sessions inside. */
    '/testbed/mcp': (req: Request, server: Bun.Server<SocketData>) =>
      testbed.mcp.handle(req, server),
    /** Dashboard stream (signed-in people only when sign-in is on). */
    '/testbed/ws': (req: Request, server: Bun.Server<SocketData>) => {
      try {
        humanCaller(req, testbed.auth);
      } catch {
        return new Response('Unauthorized', { status: 401 });
      }
      return server.upgrade(req, { data: { kind: 'testbed' } })
        ? undefined
        : new Response('WebSocket upgrade required', { status: 426 });
    },
    /** Remote workers of `transport: 'worker'` cores (docs/testbed/external-core-protocol.md §7.2). */
    '/testbed/workers': (req: Request, server: Bun.Server<SocketData>) =>
      testbed.workers.upgrade(req, server),
    /**
     * Forced lease release — only from this machine, never through a proxy
     * (docs/testbed/control-plane.md §2: the emergency exit besides the TTL).
     */
    [RELEASE_PATH]: {
      POST: (req: Request, server: Bun.Server<SocketData>) => {
        const address = server.requestIP(req)?.address;
        if (!isLoopback(address) || req.headers.has('x-forwarded-for')) {
          return json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 });
        }
        return json({ released: testbed.control.lease.forceRelease() });
      },
    },
  };
}

/**
 * Starts the server (docs/spec.md §2, M17 result): the testbed runtime with
 * `cores`, the web role serving `homepage` (the client's HTML import), the
 * worker role, and the graceful shutdown on SIGTERM/SIGINT.
 *
 * `src/server/index.ts` calls it with this testbed's `CORES` and client. The
 * UI tests' variant server (docs/testbed/verification.md §5) calls it with
 * another core list or client entry; it is not part of `dist/`.
 */
import type { HTMLBundle } from 'bun';

import { buildApp } from './app';
import { loadServerConfig } from './config';
import { createContainer } from './container';
import type { AppState } from './routes/health';
import { loadTestbedConfig } from './testbed/config';
import type { AnyCoreDefinition } from './testbed/core-host';
import { createControlPlane, createTestbedRuntime } from './testbed/runtime';

export async function startServer(options: {
  cores: readonly AnyCoreDefinition[];
  homepage: HTMLBundle;
}): Promise<void> {
  const { cores, homepage } = options;
  // Policy: the server process itself lives in UTC; time-zone conversion only
  // happens at the client boundary (@shared/time).
  process.env.TZ = 'UTC';

  const config = loadServerConfig();
  const container = createContainer(config);
  const { log } = container;
  const state: AppState = { shuttingDown: false };

  const stopHooks: (() => Promise<void>)[] = [];

  // ── Testbed ─────────────────────────────────────────────────────────────────
  // Cores open their data-plane ports here; shutdown stops them all.
  const testbedConfig = loadTestbedConfig(process.env, config.port);
  const testbed = await createTestbedRuntime({
    config: testbedConfig,
    env: process.env,
    log: container.log,
    cores,
  });
  await testbed.host.startAutoStart();
  for (const core of testbed.host.statusAll()) {
    log.info('testbed core', {
      core: core.id,
      state: core.state,
      ...(core.detail === undefined ? {} : { detail: core.detail }),
      endpoints: core.endpoints.map((endpoint) => endpoint.url),
    });
  }
  const controlPlane = createControlPlane(testbed, { config: testbedConfig, server: config });
  stopHooks.push(async () => {
    await controlPlane.dispose();
    await testbed.host.stopAll();
    // External cores: shutdown → SIGTERM → SIGKILL, so no child process outlives the server.
    await testbed.host.shutdown();
  });

  // ── Web role ────────────────────────────────────────────────────────────────
  if (config.serverRole === 'web' || config.serverRole === 'all') {
    const app = buildApp(container, state, controlPlane);

    const server = Bun.serve({
      port: config.port,
      development:
        config.appEnv === 'local'
          ? { hmr: true, console: true } // client HMR + browser console echo
          : false,
      routes: {
        ...app.routes,
        // SPA catch-all: every non-API path serves the client (index.html),
        // so client-side routes like /design-system deep-link correctly.
        // Unknown /api/* paths never reach it — see routes/api-fallback.ts.
        '/*': homepage,
      },
      websocket: app.websocket,
    });

    stopHooks.push(async () => {
      // Stop accepting new connections, then wait for in-flight requests to
      // finish (graceful; `server.stop(true)` would abort them instead).
      await server.stop();
    });

    log.info('server listening', { url: String(server.url), env: config.appEnv });
  }

  // ── Worker role ─────────────────────────────────────────────────────────────
  if (config.serverRole === 'worker' || config.serverRole === 'all') {
    const { startWorker } = await import('./worker');
    const stopWorker = await startWorker(container);
    stopHooks.push(stopWorker);
  }

  // ── Graceful shutdown ───────────────────────────────────────────────────────
  // On SIGTERM/SIGINT: flip readiness to 503 so the load balancer drains this
  // instance, wait for the drain window, finish in-flight requests, then close
  // every resource. A second signal force-exits.
  let shutdownStarted = false;
  async function shutdown(signal: string): Promise<void> {
    if (shutdownStarted) {
      log.warn('forced shutdown', { signal });
      process.exit(1);
    }
    shutdownStarted = true;
    state.shuttingDown = true;
    log.info('shutdown initiated', { signal, drainMs: config.shutdownDrainMs });

    await Bun.sleep(config.shutdownDrainMs);
    for (const stop of stopHooks) await stop();
    await container.dispose();

    log.info('shutdown complete');
    process.exit(0);
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

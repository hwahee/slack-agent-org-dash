/**
 * Composition root — a tiny, typed service container.
 *
 * Everything resolved through the container is a per-process SINGLETON:
 * the factory runs once (lazily, on first access) and the instance is
 * memoized. When a future service must be a singleton (a scheduler, a cache,
 * a metrics registry, …), register it here the same way — consumers never
 * construct services themselves.
 *
 * The container also owns driver selection (postgres vs memory persistence,
 * memory vs redis pub/sub, local vs S3 vs Google Drive file storage), so swapping infrastructure is invisible to
 * services and routes.
 */
import { createOidcClient, type OidcClient } from './auth/oidc';
import type { ServerConfig } from './config';
import { createPostgresDb, type PostgresDb } from './db/postgres';
import { createLogger, type Logger } from './lib/log';
import { createPubSub, type PubSub } from './pubsub';
import { createMemoryFileRepository } from './repositories/memory';
import { createPostgresFileRepository } from './repositories/postgres';
import type { FileRepository } from './repositories/types';
import { FileService } from './services/file-service';
import { createBlobStore, type BlobStore } from './storage';

export interface Container {
  readonly config: ServerConfig;
  readonly log: Logger;
  /** Signs members in through the member server; only with AUTH_DRIVER=oidc. */
  oidcClient(): OidcClient;
  /** Uploads: bytes in the blob store (STORAGE_DRIVER), the rest in the database. */
  fileService(): FileService;
  pubsub(): PubSub;
  /** Health probe: is the persistence layer reachable? */
  dbPing(): Promise<boolean>;
  /** Closes every held resource (DB pool, pub/sub connections). */
  dispose(): Promise<void>;
}

/** Memoizes a factory — the singleton primitive used for every service. */
function lazy<T>(factory: () => T): () => T {
  let created = false;
  let value: T;
  return () => {
    if (!created) {
      value = factory();
      created = true;
    }
    return value;
  };
}

export interface ContainerOverrides {
  log?: Logger;
  pubsub?: PubSub;
  blobs?: BlobStore;
}

export function createContainer(
  config: ServerConfig,
  overrides: ContainerOverrides = {},
): Container {
  const log = overrides.log ?? createLogger('app');

  // Persistence wiring, chosen once from configuration.
  let postgresCreated = false;
  const postgres = lazy<PostgresDb>(() => {
    if (!config.databaseUrl) throw new Error('DATABASE_URL is not configured');
    postgresCreated = true;
    return createPostgresDb(config.databaseUrl);
  });

  const fileRepository = lazy<FileRepository>(() =>
    config.dbDriver === 'postgres'
      ? createPostgresFileRepository(postgres())
      : createMemoryFileRepository(),
  );

  const pubsub = lazy<PubSub>(() => overrides.pubsub ?? createPubSub(config));

  const oidcClient = lazy<OidcClient>(() => {
    if (!config.oidc) throw new Error('AUTH_DRIVER=oidc is not configured');
    return createOidcClient(config.oidc);
  });

  const fileService = lazy(
    () =>
      new FileService({
        files: fileRepository(),
        blobs: overrides.blobs ?? createBlobStore(config),
        config,
        log,
      }),
  );

  return {
    config,
    log,
    oidcClient,
    fileService,
    pubsub,
    async dbPing() {
      if (config.dbDriver === 'memory') return true;
      return postgres().ping();
    },
    async dispose() {
      await pubsub().close();
      if (postgresCreated) await postgres().close();
    },
  };
}

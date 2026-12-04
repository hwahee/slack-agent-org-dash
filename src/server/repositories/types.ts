/**
 * Persistence contracts.
 *
 * Services depend only on these interfaces; the concrete driver (Postgres via
 * Bun's built-in SQL client, or the in-memory implementation used by tests
 * and DB-less local hacking) is chosen by the container from configuration.
 *
 * testbed-base keeps only the uploads' contract: the boilerplate's Todos and
 * chat repositories are demo code it removed
 * (docs/upgrade-guides/2026-11-testbed-demo-removal.md).
 */
import type { UtcIsoString } from '@shared/time';

/** An uploaded file as this service keeps it; its bytes are in the blob store. */
export interface FileRecord {
  id: string;
  /** The member who uploaded it; `null` when uploaded without sign-in (AUTH_DRIVER=none). */
  ownerId: string | null;
  /** The name it was uploaded under — for display and downloads, never a path. */
  name: string;
  contentType: string;
  size: number;
  /** Hex SHA-256 of the bytes; served as the ETag. */
  sha256: string;
  /** What the blob store returned from `put` (src/server/storage/types.ts). */
  storageRef: string;
  createdAt: UtcIsoString;
}

export interface FileRepository {
  insert(file: FileRecord): Promise<void>;
  findById(id: string): Promise<FileRecord | null>;
  /** Returns `false` when no row matched. */
  deleteById(id: string): Promise<boolean>;
}

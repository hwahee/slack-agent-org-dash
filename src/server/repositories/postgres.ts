/**
 * Postgres implementations of the persistence contracts.
 *
 * Column mapping: snake_case in SQL ⇄ camelCase in the domain. Timestamps are
 * `timestamptz` and always read/written as UTC (`UtcIsoString`).
 */
import { toUtcIso } from '@shared/time';

import type { PostgresDb } from '../db/postgres';
import type { FileRecord, FileRepository } from './types';

interface FileRow {
  id: string;
  owner_id: string | null;
  name: string;
  content_type: string;
  size_bytes: string | number;
  sha256: string;
  storage_ref: string;
  created_at: Date;
}

function rowToFile(row: FileRow): FileRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    contentType: row.content_type,
    size: Number(row.size_bytes),
    sha256: row.sha256,
    storageRef: row.storage_ref,
    createdAt: toUtcIso(row.created_at),
  };
}

export function createPostgresFileRepository(db: PostgresDb): FileRepository {
  const { sql } = db;
  return {
    async insert(file) {
      await sql`
        INSERT INTO files (id, owner_id, name, content_type, size_bytes, sha256, storage_ref, created_at)
        VALUES (${file.id}, ${file.ownerId}, ${file.name}, ${file.contentType}, ${file.size},
                ${file.sha256}, ${file.storageRef}, ${file.createdAt})
      `;
    },

    async findById(id) {
      const rows = await sql<FileRow[]>`
        SELECT id, owner_id, name, content_type, size_bytes, sha256, storage_ref, created_at
          FROM files WHERE id = ${id}
      `;
      const row = rows[0];
      return row ? rowToFile(row) : null;
    },

    async deleteById(id) {
      const rows = await sql<{ id: string }[]>`DELETE FROM files WHERE id = ${id} RETURNING id`;
      return rows.length > 0;
    },
  };
}

/**
 * In-memory implementations of the persistence contracts.
 *
 * Used by the test suite (tests run with a single command, no external
 * services) and by DB-less local hacking (`DB_DRIVER=memory`, the testbed's
 * default). Semantics mirror the Postgres implementation.
 */
import type { FileRecord, FileRepository } from './types';

export function createMemoryFileRepository(): FileRepository {
  const files = new Map<string, FileRecord>();
  return {
    async insert(file) {
      files.set(file.id, structuredClone(file));
      return Promise.resolve();
    },
    async findById(id) {
      const file = files.get(id);
      return Promise.resolve(file ? structuredClone(file) : null);
    },
    async deleteById(id) {
      return Promise.resolve(files.delete(id));
    },
  };
}

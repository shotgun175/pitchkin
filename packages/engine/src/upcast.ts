import { EngineError } from './errors';
import type { OpRecord } from './schemas/op';
import { SCHEMA_VERSION } from './version';

/**
 * Lifts an op from the schema_v it was written at to SCHEMA_VERSION (spec 7.11, 8.13). Version 1
 * is the only one, so a version 1 op comes back as it is; the version that first changes a
 * payload adds its step here, with fixtures under test/upcast/v<N>/. An op newer than this
 * engine means the phone must update before reading it.
 */
export function upcast(op: OpRecord): OpRecord {
  if (op.schema_v > SCHEMA_VERSION) throw new EngineError('schema_too_new');
  if (op.schema_v < 1) throw new EngineError('schema_version');
  return op;
}

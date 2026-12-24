/**
 * One statement of the owner's screens, and what its answer shows: each column as table.column, and
 * table.count for a count of the rows of a table.
 */
export type OwnerStatement = { sql: string; shows: readonly `${string}.${string}`[] };

/**
 * Every statement that a route of the owner can run, by name; the database of such a route refuses all
 * others. The owner runs the server and still sees no group, so what these show is held against a
 * closed list (npm run check:owner-sql), which reads this file as it is: it imports nothing.
 */
export const OWNER_STATEMENTS: Readonly<Record<string, OwnerStatement>> = {};

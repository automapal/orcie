import type { DatabaseSync } from "node:sqlite";

/**
 * Speeds up a store's schema setup without weakening what it keeps [automapal-orcie-be-2].
 *
 * Every store opens its own connection to orcie.db and runs CREATE TABLE IF NOT EXISTS and column migrations in
 * autocommit, so a fresh data folder costs one fsync per statement (hundreds per start-up). On a busy disk that was
 * seconds per server start, which is what timed the server tests out under load.
 *
 * During setup the connection runs with `synchronous = NORMAL`: in WAL mode a power cut can then lose only the last
 * commits, never a middle one, and never corrupts the file. What is left is a state some earlier crash mid-setup could
 * already leave, and the setup is idempotent and redone at the next start. `setupDone` puts the connection back to the
 * default FULL before the store is used, so every later write is synced as before (and the first one syncs these too).
 */
export function beginSetup(db: DatabaseSync): () => void {
  db.exec("PRAGMA synchronous = NORMAL");
  return () => db.exec("PRAGMA synchronous = FULL");
}

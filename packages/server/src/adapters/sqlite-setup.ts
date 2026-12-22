import type { DatabaseSync } from "node:sqlite";

/**
 * Speeds up a store's schema setup without weakening what it keeps [automapal-orcie-be-2].
 *
 * Every store opens its own connection to orcie.db and runs CREATE TABLE IF NOT EXISTS and ALTER migrations in
 * autocommit. At synchronous=FULL each statement is an fsync, which on a fresh data folder (every test, every first
 * start) costs seconds per startServer on a busy disk. The setup runs at NORMAL instead: in WAL mode NORMAL can lose
 * only a suffix of commits after a power cut and never corrupts the file, which leaves a state a crash mid-setup
 * could already leave, and the setup is idempotent and reruns at the next start. setupDone() restores the store's
 * level before it is used; the next commit at FULL fsyncs the WAL and with it the setup's frames.
 */
export function beginSetup(db: DatabaseSync): () => void {
  db.exec("PRAGMA synchronous = NORMAL");
  const level = runLevel();
  return () => db.exec(`PRAGMA synchronous = ${level}`);
}

/**
 * The level a store runs at: FULL. The test suites set ORCIE_TEST_SQLITE_SYNC=OFF in their vitest config, because a
 * test's data folder is thrown away and a power cut never matters to it, while an fsync per commit made the suites
 * time out on a loaded machine. Only OFF is honoured, and only under vitest, so a stray variable can't weaken a
 * real server.
 */
export function runLevel(env: NodeJS.ProcessEnv = process.env): "FULL" | "OFF" {
  return env["ORCIE_TEST_SQLITE_SYNC"] === "OFF" && env["VITEST"] === "true" ? "OFF" : "FULL";
}

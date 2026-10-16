import type Database from "better-sqlite3";
import { performance } from "node:perf_hooks";

/** WAL mode changes can return SQLITE_BUSY without invoking SQLite's busy handler. */
export function enableWal(db: Database.Database, timeoutMs = 5000) {
  const previousTimeout = db.pragma("busy_timeout", { simple: true }) as number;
  const deadline = performance.now() + timeoutMs;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  // Bound each SQLite wait as well as retries; restore normal query behavior.
  db.pragma("busy_timeout = 0");
  try {
    for (;;) {
      try {
        const mode = db.pragma("journal_mode = WAL", { simple: true });
        if (mode !== "wal") throw new Error(`SQLite refused WAL journal mode: ${mode}`);
        return;
      } catch (error) {
        const remaining = deadline - performance.now();
        if (!(error instanceof Error) || !("code" in error) ||
            !(["SQLITE_BUSY", "SQLITE_BUSY_RECOVERY", "SQLITE_BUSY_SNAPSHOT", "SQLITE_BUSY_TIMEOUT"].includes(String(error.code))) || remaining <= 0) throw error;
        // This runs only at synchronous connection startup, never per request.
        Atomics.wait(sleeper, 0, 0, Math.min(25, remaining));
      }
    }
  } finally {
    db.pragma(`busy_timeout = ${previousTimeout}`);
  }
}

import { db } from "./db";
import { withdrawRemoteJob } from "./mesh";

const batch = 8;

// Run in the deletion transaction. Keep only the remote key after the
// project, reference and local job have gone.
export function rememberWithdrawals(ids: string[]) {
  const add = db.prepare("INSERT OR IGNORE INTO mesh_withdrawals(remote_id, created_at) VALUES (?, ?)");
  for (const id of ids) add.run(id, Date.now());
}

/** A failed delivery stays pending. The mesh endpoint tolerates duplicates. */
export async function deliverWithdrawals(ids?: string[]): Promise<boolean> {
  const now = Date.now();
  const keys = ids ? ids.slice(0, batch) : (db.prepare(
    "SELECT remote_id FROM mesh_withdrawals WHERE retry_at <= ? ORDER BY retry_at, rowid LIMIT ?"
  ).all(now, batch) as {remote_id:string}[]).map(row => row.remote_id);
  if (!keys.length) return true;
  const defer = db.prepare("UPDATE mesh_withdrawals SET retry_at = ? WHERE remote_id = ?");
  const clear = db.prepare("DELETE FROM mesh_withdrawals WHERE remote_id = ?");
  const confirmed = await Promise.all(keys.map(async key => {
    // Advance before transport so one bad ID cannot strand later requests.
    if (!defer.run(now + 5000, key).changes) return true;
    try {
      await withdrawRemoteJob(key);
      clear.run(key);
      return true;
    } catch {
      console.warn("[mesh] Withdrawal pending. Cleanup will retry automatically.");
      return false;
    }
  }));
  return (!ids || ids.length <= batch) && confirmed.every(Boolean);
}

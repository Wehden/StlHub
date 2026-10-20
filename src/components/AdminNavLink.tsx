import { headers } from "next/headers";
import Link from "next/link";
import { isAdminIdentity, requestIdentity } from "@/lib/identity";

/** Use the same trusted identity and allowlist as the admin APIs. */
export default async function AdminNavLink() {
  const identity = requestIdentity({ headers: await headers() });
  if (!identity || !isAdminIdentity(identity)) return null;
  return <Link href="/admin" className="text-sm text-neutral-300 hover:text-accent">Admin</Link>;
}

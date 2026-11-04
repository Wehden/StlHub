import type { AdminUserSummary } from "./queries";
import { requestIdentity } from "./identity";

export type ApprovalStatus = "approved" | "not_approved" | "unknown";
export type AdminAccount = Omit<AdminUserSummary, "first_project_at" | "last_activity_at"> & {
  first_project_at: number | null;
  last_activity_at: number | null;
  approval_status: ApprovalStatus;
};
export type ApprovalDirectory = {
  status: "available" | "unavailable";
  observed_at: string | null;
  emails: string[];
};

// This credential can read only the STL Hub roster. It cannot manage access.
export async function readApprovalDirectory(): Promise<ApprovalDirectory> {
  const url = process.env.LAMINARAUTH_DIRECTORY_URL;
  const token = process.env.LAMINARAUTH_DIRECTORY_TOKEN;
  const unavailable: ApprovalDirectory = { status: "unavailable", observed_at: null, emails: [] };
  if (!url || !token) return unavailable;
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      redirect: "error", signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return unavailable;
    const data = await response.json();
    const observed = Date.parse(data.observed_at);
    if (data.route_id !== "stlhub-main" || !Number.isFinite(observed)
        || Date.now() - observed > 60_000 || observed > Date.now() + 5_000
        || !Array.isArray(data.users) || data.users.length > 10_000) return unavailable;
    const emails = new Set<string>();
    for (const user of data.users) {
      if (typeof user?.email !== "string" || user.approval_status !== "approved") return unavailable;
      const headers = new Headers({ "X-Laminarauth-Identity": user.email,
        "X-Laminarauth-Identity-Kind": "email", "X-Laminarauth-Route": "stlhub-main" });
      if (!requestIdentity({ headers })) return unavailable;
      emails.add(user.email.toLowerCase());
    }
    return { status: "available", observed_at: data.observed_at, emails: [...emails] };
  } catch {
    // Do not log tokens or upstream bodies. Unavailable is never an empty roster.
    return unavailable;
  }
}

export function mergeAdminAccounts(activity: AdminUserSummary[], directory: ApprovalDirectory): AdminAccount[] {
  const approved = new Set(directory.emails);
  const existing = new Set(activity.map(row => row.owner_identity.toLowerCase()));
  const rows: AdminAccount[] = activity.map(row => ({ ...row,
    approval_status: directory.status === "unavailable" ? "unknown"
      : approved.has(row.owner_identity.toLowerCase()) ? "approved" : "not_approved",
  }));
  for (const email of approved) {
    if (existing.has(email)) continue;
    rows.push({ owner_identity: email, approval_status: "approved", project_count: 0,
      generation_count: 0, success_count: 0, error_count: 0, task_error_count: 0,
      job_error_count: 0, first_project_at: null, last_activity_at: null });
  }
  return rows.sort((a, b) => (b.last_activity_at ?? 0) - (a.last_activity_at ?? 0)
    || a.owner_identity.localeCompare(b.owner_identity));
}

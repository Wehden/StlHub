"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type AdminUserSummary = {
  owner_identity: string;
  project_count: number;
  generation_count: number;
  success_count: number;
  error_count: number;
  task_error_count: number;
  job_error_count: number;
  approval_status: "approved" | "not_approved" | "unknown";
  first_project_at: number | null;
  last_activity_at: number | null;
};

type ActivityEvent = {
  at: number;
  kind: "project" | "generation" | "job" | "task";
  status: "ok" | "warn" | "error" | "info";
  project_id: string;
  project_name: string;
  owner_identity: string;
  detail: string;
  generation_id: string | null;
};

type AdminActivitySummary = {
  windowMs: number;
  activeUsers: number;
  totalGenerations: number;
  successCount: number;
  errorCount: number;
  topErrors: { message: string; count: number; last_at: number; example: string }[];
  byMethod: { method: string; count: number }[];
  totalTasks: number;
  taskErrorCount: number;
  totalJobs: number;
  jobErrorCount: number;
};

const STATUS_DOT: Record<ActivityEvent["status"], string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  error: "bg-red-500",
  info: "bg-neutral-500",
};

function ago(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-border bg-surface px-3 py-2">
      <p className="text-[10px] uppercase tracking-wide text-neutral-500">{label}</p>
      <p className="mt-0.5 text-lg font-semibold text-neutral-100">{value}</p>
    </div>
  );
}

export default function AdminPage() {
  const [users, setUsers] = useState<AdminUserSummary[] | null>(null);
  const [directoryAvailable, setDirectoryAvailable] = useState(true);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [summary, setSummary] = useState<AdminActivitySummary | null>(null);
  const [days, setDays] = useState(7);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deletionNotice, setDeletionNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);

  // Fetches and returns data without touching state, so the effect can apply
  // it only inside a .then()/.catch() callback (react-hooks/set-state-in-effect
  // flags a hook that sets state anywhere in its body, even past an await, if
  // an effect calls it directly).
  const fetchAdmin = useCallback(async (windowDays: number) => {
    const [u, a] = await Promise.all([
      fetch("/api/admin/users", { cache: "no-store" }),
      fetch(`/api/admin/activity?limit=150&days=${windowDays}`, { cache: "no-store" }),
    ]);
    if (u.status === 403 || a.status === 403) return { forbidden: true as const };
    if (!u.ok || !a.ok) throw new Error("Could not load admin data.");
    const [uj, aj] = await Promise.all([u.json(), a.json()]);
    return { forbidden: false as const, users: uj.users ?? [], directoryAvailable: uj.directory?.status === "available", events: aj.events ?? [], summary: aj.summary ?? null };
  }, []);

  const applyAdmin = useCallback((data: Awaited<ReturnType<typeof fetchAdmin>>) => {
    if (data.forbidden) {
      setForbidden(true);
      return;
    }
    setUsers(data.users);
    setDirectoryAvailable(data.directoryAvailable);
    setEvents(data.events);
    setSummary(data.summary);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchAdmin(days)
      .then((data) => {
        if (!cancelled) applyAdmin(data);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchAdmin, applyAdmin, days]);

  const totalUsers = users?.length ?? 0;

  const windowLabel = useMemo(() => `${days}d`, [days]);

  async function confirmDelete() {
    if (!deleteTarget || confirmText !== deleteTarget) return;
    setDeleting(true);
    setDeletionNotice(null);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(deleteTarget)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmIdentity: deleteTarget }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? "Could not delete that account's data.");
        return;
      }
      if (!Number.isInteger(body.deleted) || !Array.isArray(body.failed))
        throw new Error("Could not confirm deletion. Refresh before trying again.");
      const pending = body.pending ?? 0;
      const removed = body.deleted + pending;
      setDeletionNotice([
        `${removed} ${removed === 1 ? "model" : "models"} removed.`,
        pending ? `Build cleanup continues automatically for ${pending}.` : "",
        body.unavailable ? `${body.unavailable} already unavailable. Cleanup status unknown.` : "",
        body.failed.length ? `${body.failed.length} could not be removed. Try again shortly.` : "",
      ].filter(Boolean).join(" "));
      setError(null);
      applyAdmin(await fetchAdmin(days));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not confirm deletion. Refresh before retrying.");
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
      setConfirmText("");
    }
  }

  if (forbidden) {
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-6 py-20 text-center">
        <p className="text-neutral-300">Admin access required.</p>
        <p className="mt-1 text-sm text-neutral-500">
          Your account isn&apos;t on the admin allowlist for this instance.
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
        <p className="mt-1 text-sm text-neutral-400">Account overview and recent activity across everyone.</p>
      </header>

      {deletionNotice && <p role="status" className="mb-4 text-sm text-neutral-200">{deletionNotice}</p>}
      {error && (
        <p className="mb-4 rounded-lg border border-red-900 bg-red-950/40 px-3 py-2 text-xs text-red-300">
          {error}
        </p>
      )}

      {/* ── Activity summary ──────────────────────────────────────────────── */}
      <section className="mb-8">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-medium uppercase tracking-wide text-neutral-500">
            Activity summary · last {windowLabel}
          </h2>
          <div className="flex gap-1">
            {[1, 7, 30, 90].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`rounded px-2 py-1 text-[11px] ${
                  days === d ? "bg-accent text-white" : "border border-border text-neutral-400 hover:border-accent"
                }`}
              >
                {d}d
              </button>
            ))}
          </div>
        </div>

        {summary && (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              <Stat label="Active users" value={summary.activeUsers} />
              <Stat label="Versions" value={summary.totalGenerations} />
              <Stat label="Succeeded" value={summary.successCount} />
              <Stat label="Version failures" value={summary.errorCount} />
              <Stat label="Requests" value={summary.totalTasks} />
              <Stat label="Request failures" value={summary.taskErrorCount} />
              <Stat label="Jobs" value={summary.totalJobs} />
              <Stat label="Job failures" value={summary.jobErrorCount} />
            </div>

            {summary.topErrors.length > 0 && (
              <div className="mt-3 rounded-lg border border-border bg-surface p-3">
                <p className="mb-2 text-[11px] font-medium text-neutral-400">
                  Most common failures — what&apos;s worth fixing
                </p>
                <ul className="space-y-1">
                  {summary.topErrors.map((e, i) => (
                    <li key={i} className="flex items-start justify-between gap-3 text-xs">
                      <details className="min-w-0 flex-1 text-neutral-300">
                        <summary className="cursor-pointer">{e.message} <span className="text-neutral-500">· last {ago(e.last_at)}</span></summary>
                        <pre className="mt-1 whitespace-pre-wrap break-all text-[11px] text-neutral-400">{e.example}</pre>
                      </details>
                      <span className="shrink-0 rounded bg-surface-2 px-1.5 text-neutral-400">{e.count}×</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {summary.byMethod.length > 0 && (
              <p className="mt-2 text-[11px] text-neutral-500">
                By method: {summary.byMethod.map((m) => `${m.method} ${m.count}`).join(" · ")}
              </p>
            )}
          </>
        )}
      </section>

      {/* ── Users ────────────────────────────────────────────────────────── */}
      <section className="mb-8">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
          Accounts · {totalUsers}
        </h2>
        <p className="mb-3 text-xs text-neutral-500">Approval is access to STL Hub. Activity reflects saved models and builds; it does not indicate approval.</p>
        {users !== null && !directoryAvailable && (
          <p role="status" className="mb-3 text-xs text-amber-400">Approval directory unavailable. Showing model owners only; approval status is unknown and approved users without models may be missing. Refresh to retry.</p>
        )}
        {users === null ? (
          <p className="text-xs text-neutral-500">Loading…</p>
        ) : users.length === 0 ? (
          <p className="rounded-lg border border-border bg-surface px-3 py-6 text-center text-xs text-neutral-500">
            No accounts yet.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-2 text-neutral-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Identity</th>
                  <th className="px-3 py-2 font-medium">Approval</th>
                  <th className="px-3 py-2 font-medium">Models</th>
                  <th className="px-3 py-2 font-medium">Versions</th>
                  <th className="px-3 py-2 font-medium">Succeeded</th>
                  <th className="px-3 py-2 font-medium">Version / request / job failures</th>
                  <th className="px-3 py-2 font-medium">Last activity</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-surface">
                {users.map((u) => (
                  <tr key={u.owner_identity}>
                    <td className="px-3 py-2 text-neutral-200">{u.owner_identity}</td>
                    <td className="px-3 py-2 text-neutral-400">{u.approval_status === "approved" ? "Approved" : u.approval_status === "not_approved" ? "Not approved" : "Unknown"}</td>
                    <td className="px-3 py-2 text-neutral-400">{u.project_count}</td>
                    <td className="px-3 py-2 text-neutral-400">{u.generation_count}</td>
                    <td className="px-3 py-2 text-emerald-400">{u.success_count}</td>
                    <td className="px-3 py-2 text-red-400">{u.error_count} / {u.task_error_count} / {u.job_error_count}</td>
                    <td className="px-3 py-2 text-neutral-500">{u.last_activity_at === null ? "No activity yet" : ago(u.last_activity_at)}</td>
                    <td className="px-3 py-2 text-right">
                      {u.project_count > 0 && <button
                        onClick={() => {
                          setDeleteTarget(u.owner_identity);
                          setConfirmText("");
                        }}
                        className="text-[11px] text-red-400 hover:text-red-300"
                      >
                        Delete data
                      </button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ── Activity feed ────────────────────────────────────────────────── */}
      <section>
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
          Activity feed
        </h2>
        {events.length === 0 ? (
          <p className="rounded-lg border border-border bg-surface px-3 py-6 text-center text-xs text-neutral-500">
            Nothing in this window.
          </p>
        ) : (
          <ol className="max-h-[32rem] divide-y divide-border overflow-y-auto rounded-lg border border-border bg-surface">
            {events.map((e, i) => (
              <li key={`${e.kind}-${e.at}-${i}`} className="flex items-start gap-3 px-3 py-2">
                <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[e.status]}`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs text-neutral-300">
                    {e.owner_identity} · {e.project_name}
                  </span>
                  <span className="block truncate text-xs text-neutral-500">{e.detail}</span>
                </span>
                <span className="shrink-0 text-[10px] text-neutral-600">{ago(e.at)}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* ── Delete confirmation ──────────────────────────────────────────── */}
      {deleteTarget && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 px-4">
          <div className="w-full max-w-sm rounded-xl border border-border bg-surface p-5">
            <p className="text-sm text-neutral-200">
              Delete every model and file owned by <strong>{deleteTarget}</strong>?
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              This cannot be undone. It does not revoke their ability to sign in. Type their identity to
              confirm.
            </p>
            <input
              autoFocus
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder={deleteTarget}
              className="mt-3 w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs outline-none focus:border-accent"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                disabled={deleting}
                onClick={() => {
                  setDeleteTarget(null);
                  setConfirmText("");
                }}
                className="rounded-lg border border-border px-3 py-1.5 text-xs text-neutral-300"
              >
                Cancel
              </button>
              <button
                onClick={() => void confirmDelete()}
                disabled={confirmText !== deleteTarget || deleting}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                {deleting ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

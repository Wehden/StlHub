"use client";

import { cleanupMessage, deletionReceipt } from "@/lib/deleteModel";
import Link from "next/link";
import { pendingImages, submitImages } from "@/lib/imageRequest";
import { StlImport } from "@/components/StlImport";
import { GUIDED_DRAFT_KEY, parseGuidedDraft } from "@/lib/guidedStart";
import { BriefExamples } from "@/components/GuidedStart";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  MethodInfo,
  ModelAvailability,
  ModelChoice,
  ProjectSummary,
} from "@/lib/types";

type ActivityEvent = {
  at: number;
  kind: "project" | "generation" | "job";
  status: "ok" | "warn" | "error" | "info";
  project_id: string;
  project_name: string;
  detail: string;
  generation_id: string | null;
};


function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const tags = JSON.parse(raw);
    return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function ago(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

const STATUS_DOT: Record<ActivityEvent["status"], string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  error: "bg-red-500",
  info: "bg-neutral-500",
};

export default function HomePage() {
  const router = useRouter();

  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [methods, setMethods] = useState<MethodInfo[]>([]);

  const [method, setMethod] = useState<"generated-image" | "uploaded-image" | null>(null);
  const [model, setModel] = useState<ModelChoice | null>(null);
  const [prompt, setPrompt] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uncertainUpload, setUncertainUpload] = useState<string | null>(null);
  const [uncertainProject, setUncertainProject] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guidedDraftLoaded, setGuidedDraftLoaded] = useState(false);
  const [previousBrief, setPreviousBrief] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [deletionNotice, setDeletionNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // An object URL for the chosen file, so the upload is confirmed by sight and
  // not just by a filename. Held in state and revoked on replace, because a URL
  // that is never revoked keeps the whole image alive for the tab's lifetime.
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const fetchVersion = useRef(0);

  const fetchAll = useCallback(async () => {
    const [p, a] = await Promise.all([
      fetch("/api/projects", { cache: "no-store", redirect: "error" }),
      fetch("/api/activity?limit=40", { cache: "no-store", redirect: "error" }),
    ]);
    if (!p.ok || !a.ok) throw new Error("Your models are unavailable. Sign in again.");
    return { p: await p.json(), a: await a.json() };
  }, []);

  const apply = useCallback(
    (data: { p: Record<string, unknown>; a: { events?: ActivityEvent[] } }) => {
      const owned = (data.p.projects as ProjectSummary[]) ?? [];
      setProjects(owned);
      setUncertainProject(owned.find(item => pendingImages(item.id))?.id ?? null);
      const available = (data.p.models as ModelAvailability[]) ?? [];
      const choices = (data.p.methods as MethodInfo[]) ?? [];
      setMethods(choices);
      // A refresh must never move an upload or a guided draft into a paid flow.
      setMethod(current => current ?? (choices.some(m => m.available && m.value === "generated-image")
        ? "generated-image"
        : choices.some(m => m.available && m.value === "uploaded-image") ? "uploaded-image" : null));
      setModel((prev) => {
        if (prev) return prev;
        const preferred = available.find((m) => m.value === data.p.defaultModel && m.available);
        return (preferred ?? available.find((m) => m.available))?.value ?? "qwen";
      });
      setEvents(data.a.events ?? []);
    },
    []
  );

  // Draft transfer is independent of network refreshes and their version counter.
  // Deferring lets Strict Mode cancel its first mount before consuming storage.
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (new URLSearchParams(window.location.search).get("guided") === "1") {
        try {
          const draft = parseGuidedDraft(sessionStorage.getItem(GUIDED_DRAFT_KEY));
          if (draft) {
            setMethod(draft.method === "auto" ? "generated-image" : draft.method);
            setPrompt(draft.prompt);
            setGuidedDraftLoaded(true);
          }
          sessionStorage.removeItem(GUIDED_DRAFT_KEY);
          window.history.replaceState(window.history.state, "", "/app");
        } catch { /* Storage restrictions do not prevent using the workspace. */ }
      }
    });
    return () => { cancelled = true; };
  }, []);

  // setState happens only inside the callback — react-hooks/set-state-in-effect
  // rejects calling a state-setting function directly from an effect body.
  useEffect(() => {
    let cancelled = false;
    const version = ++fetchVersion.current;
    fetchAll()
      .then((d) => {
        if (!cancelled && version === fetchVersion.current) {
          apply(d);

        }
      })
      .catch((error) => {
        if (!cancelled && version === fetchVersion.current) {
          setProjects([]);
          setEvents([]);
          setError(error.message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fetchAll, apply]);

  useEffect(() => {
    let active = true;
    const refresh = (clear = false) => {
      const current = ++fetchVersion.current;
      if (clear) { setProjects(null); setEvents([]); }
      fetchAll().then((data) => {
        if (active && current === fetchVersion.current) apply(data);
      }).catch(() => {
        if (active && current === fetchVersion.current) {
          setProjects([]); setEvents([]);
          setError("Your models are unavailable. Sign in again.");
        }
      });
    };
    const visible = () => { if (!document.hidden) refresh(true); };
    const timer = setInterval(() => refresh(), 10000);
    window.addEventListener("pageshow", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("pageshow", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [fetchAll, apply]);

  const active = methods.find(m => m.value === method);
  const upload = method === "uploaded-image";
  const uncertain = upload ? uncertainUpload : uncertainProject;

  const visible = useMemo(() => {
    if (!projects) return null;
    const needle = query.trim().toLowerCase();
    if (!needle) return projects;
    return projects.filter((p) =>
      [p.name, p.caption ?? "", ...parseTags(p.caption_tags)]
        .join(" ")
        .toLowerCase()
        .includes(needle)
    );
  }, [projects, query]);

  /** The single way the chosen file changes, so the preview cannot get out of step. */
  function chooseFile(next: File | null) {
    setFilePreview((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return next ? URL.createObjectURL(next) : null;
    });
    setFile(next);
    if (!next && fileRef.current) fileRef.current.value = "";
  }

  // What a method needs before it can start: an upload needs its image (text is
  // optional there), every other method needs text. One rule, used by both the
  // button and the handler, so they cannot disagree.
  const ready = upload ? file !== null : prompt.trim().length > 0;

  async function start() {
    const text = prompt.trim();
    if (starting || uncertain || !model || !active?.available) return;
    if (!ready) {
      setError(upload ? "Choose an image for this method." : "Describe the part first.");
      return;
    }
    setError(null);
    setStarting(true);

    const label = text || file?.name || "Untitled model";
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: label.length > 40 ? `${label.slice(0, 40)}…` : label,
          model,
          brief: text || null,
        }),
      });
      const created = await res.json().catch(() => ({}));
      if (!res.ok || !created.project) {
        setError(created.error ?? "Could not create that model.");
        setStarting(false);
        return;
      }
      const { project } = created;
      // Ignore gallery reads that started before this project existed.
      ++fetchVersion.current;

      // Opening a project never buys images. Only a deliberate submission starts work.
      if (!upload) {
        const outcome = await submitImages(project.id, { message: text, model }, "none");
        if (!outcome.task) {
          if (outcome.pending) setUncertainProject(project.id);
          else setError(outcome.rejected ?? "Could not request images.");
          setStarting(false);
          return;
        }
        router.push(`/project/${project.id}`);
        return;
      }
      if (!file) return;
      const form = new FormData();
      form.append("image", file);
      form.append("mode", "auto");
      if (text) form.append("message", text);
      try {
        const queued = await fetch(`/api/projects/${project.id}/image`, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000), body: form,
        });
        if (queued.status !== 202) {
          const failure = await queued.json().catch(() => null);
          if (queued.status >= 400 && queued.status < 500 && failure?.error) {
            setError(failure.error);
            setStarting(false);
            return;
          }
          throw new Error("Unconfirmed submission");
        }
      } catch {
        // Even a gateway failure may follow a successful enqueue. Never delete or replay.
        setUncertainUpload(project.id);
        setStarting(false);
        return;
      }
      router.push(`/project/${project.id}`);
    } catch {
      setError("Could not start that build.");
      setStarting(false);
    }
  }

  async function deleteProject(projectId: string) {
    setDeleting(projectId);
    try {
      const res = await fetch(`/api/projects/${projectId}`, { method: "DELETE" });
      if (res.ok) {
        const result = await deletionReceipt(res);
        fetchVersion.current++;
        setDeletionNotice(result === "pending" ? cleanupMessage : null);
        setProjects((prev) => (prev ?? []).filter((p) => p.id !== projectId));
        if (projectId === uncertainUpload) setUncertainUpload(null);
        if (projectId === uncertainProject) setUncertainProject(null);
        setEvents((prev) => prev.filter((e) => e.project_id !== projectId));
      } else setDeletionNotice("Could not confirm deletion. Refresh before trying again.");
    } catch {
      setDeletionNotice("Could not confirm deletion. Refresh before trying again.");
    } finally {
      setDeleting(null);
      setConfirmDelete(null);
    }
  }

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6 sm:py-8">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="min-w-0 lg:col-start-1 lg:row-start-1">
          <div className="mx-auto w-full max-w-2xl">
            <h1 className="text-xl font-semibold tracking-tight sm:text-3xl">
              What do you want to print?
            </h1>
            {guidedDraftLoaded && <p role="status" className="mt-2 text-sm text-neutral-300">Edit your guided draft. Nothing has started.</p>}

            <div className="mb-2 mt-5 flex items-center justify-between gap-2">
              <p id="start-choice" className="text-sm font-medium">1 · Start with</p>
              <a href="#stl-import" className="text-sm text-accent underline underline-offset-4">Import an STL</a>
            </div>
            <div role="group" aria-labelledby="start-choice" className="grid grid-cols-2 gap-2">
              {(["generated-image", "uploaded-image"] as const).map(value => {
                const choice = methods.find(m => m.value === value);
                const selected = value === method;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => {
                      setMethod(value);
                      setError(null);
                      if (value === "generated-image") chooseFile(null);
                    }}
                    aria-pressed={selected}
                    disabled={starting || !choice?.available}
                    className={`rounded-xl border px-1 py-3 text-sm font-medium ${
                      selected ? "border-accent bg-accent/25 ring-1 ring-accent" : "border-border bg-surface enabled:hover:border-neutral-500"
                    }`}
                  >
                    {selected && <span aria-hidden="true" className="mr-1">✓</span>}
                    {value === "generated-image" ? "Describe an idea" : "Upload an image"}
                    {model && !choice?.available && <span className="block text-xs text-amber-200">Unavailable</span>}
                    {choice?.available && choice.note && <span className="block text-xs text-neutral-300">{choice.note}</span>}
                  </button>
                );
              })}
            </div>
            {model && !active?.available && (
              <p role="status" className="mt-3 text-sm text-amber-200">
                {methods.some(m => m.available && m.value === "uploaded-image")
                  ? "Image generation is unavailable. Choose Upload an image to keep your notes."
                  : methods.some(m => m.available && m.value === "generated-image")
                    ? "Uploads are unavailable. Describe an idea to generate paid images instead."
                    : "New builds are unavailable. You can still import an STL or open your models."}
              </p>
            )}
            {method && (
              <div className="mt-4 rounded-2xl border border-border bg-surface p-3 sm:p-4">
                <p className="mb-2 text-sm font-medium">
                  2 · {upload ? "Choose your image" : "Describe your model"}
                </p>
                {upload && (
                  <div className="mb-2">
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*"
                      disabled={starting}
                      className="hidden"
                      onChange={(e) => chooseFile(e.target.files?.[0] ?? null)}
                    />
                    {file ? (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-2 p-2">
                        {/* The picture that will actually be sent — the only way to
                            be sure the right file was picked. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={filePreview ?? ""}
                          alt={`preview of ${file.name}`}
                          className="h-14 w-14 shrink-0 rounded border border-border bg-black/30 object-contain"
                        />
                        <div className="min-w-24 flex-1">
                          <p className="truncate text-xs text-neutral-200" title={file.name}>
                            {file.name}
                          </p>
                          <p className="text-xs text-neutral-300">
                            {file.size < 1024 * 1024
                              ? `${Math.max(1, Math.round(file.size / 1024))} KB`
                              : `${(file.size / 1024 / 1024).toFixed(1)} MB`}
                            {file.type ? ` · ${file.type.replace("image/", "").toUpperCase()}` : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={starting}
                          onClick={() => fileRef.current?.click()}
                          className="shrink-0 rounded-lg border border-border px-2.5 py-1 text-xs text-neutral-300 hover:border-accent"
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          disabled={starting}
                          onClick={() => chooseFile(null)}
                          className="shrink-0 p-2 text-xs text-neutral-300 hover:text-white"
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        className="w-full rounded-lg border border-accent bg-surface-2 px-3 py-3 text-sm text-neutral-200 hover:border-accent hover:text-neutral-200"
                      >
                        Choose a photo or sketch
                      </button>
                    )}
                  </div>
                )}

                <textarea
                  value={prompt}
                  onChange={(e) => { setPrompt(e.target.value); setPreviousBrief(null); }}
                  disabled={starting}
                  rows={upload ? 2 : 3}
                  aria-label={upload ? "Image notes (optional)" : "Describe your model"}
                  placeholder={upload ? "Image notes (optional)" : "Describe the shape, base and details to keep…"}
                  className="block w-full resize-y rounded-lg border border-border bg-background p-3 text-base placeholder:text-neutral-400 focus:border-accent"
                />
                {!upload && !starting && (
                  <div className="mt-3">
                    <BriefExamples onChoose={text => {
                      if (prompt.trim() && text !== prompt) setPreviousBrief(previousBrief ?? prompt);
                      setPrompt(text);
                    }} />
                    {previousBrief && <button type="button" onClick={() => {
                      setPrompt(previousBrief);
                      setPreviousBrief(null);
                    }} className="mt-2 text-sm text-accent underline">Restore previous description</button>}
                  </div>
                )}
                <div className="mt-4 space-y-2 border-t border-border pt-3">
                  <p className="text-sm font-medium">3 · Review and start</p>
                  <p className="text-sm text-neutral-300">
                    Longest side ≈ 60 mm. Check size and fit in your slicer.
                  </p>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <div id="start-cost" className="flex-1 text-sm text-neutral-300">
                      {upload ? "Skips paid image generation." : "Three AI models receive your description. Pick one image to build in 3D."}
                      {" "}Leaving won’t cancel a request.
                    </div>
                    <button type="button" onClick={() => void start()} aria-describedby="start-cost"
                      disabled={starting || !!uncertain || !model || !ready || !active?.available}
                      className="rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-background enabled:hover:brightness-110 disabled:bg-surface-2 disabled:text-neutral-400">
                      {starting ? "Starting…" : upload ? "Build from image" : "Generate 3 paid images"}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {uncertain && (
              <p role="alert" className="mt-2 text-sm text-amber-200">
                The build may have started.{" "}
                <Link className="underline" href={`/project/${uncertain}`}>Check the saved project</Link>
                {" "}before submitting again.
              </p>
            )}
            {error && <p className="mt-2 text-sm text-red-400" role="alert">{error}</p>}
            <div id="stl-import" className="mt-5 scroll-mt-4"><StlImport /></div>
          </div>
        </section>

        {/* ── Model zoo ─────────────────────────────────────────────────────── */}
        <aside className="order-2 min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-l lg:border-border lg:pl-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wide text-neutral-300">
              Your models
            </h2>
            <span className="text-xs text-neutral-300">{projects?.length}</span>
          </div>

          {!!projects?.length && <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search your models"
            placeholder="Search names, captions, tags…"
            className="mt-2 w-full rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs outline-none placeholder:text-neutral-400 focus:border-accent"
          />}

          {deletionNotice && <p role="status" className="mt-2 text-sm text-amber-200">{deletionNotice}</p>}
          {projects === null && <p className="mt-4 text-xs text-neutral-500">Loading…</p>}

          {projects !== null && projects.length === 0 && (
            <p className="mt-4 rounded-lg border border-border bg-surface px-3 py-6 text-center text-sm text-neutral-300">
              You have no models yet.
            </p>
          )}

          {visible !== null && projects !== null && projects.length > 0 && visible.length === 0 && (
            <p className="mt-4 text-xs text-neutral-500">Nothing matches “{query}”.</p>
          )}

          {visible !== null && visible.length > 0 && (
            <div className="mt-3 grid max-h-[70vh] grid-cols-2 gap-2 overflow-y-auto pr-1">
              {visible.map((project) => {
                const tags = parseTags(project.caption_tags);
                return (
                  <div
                    key={project.id}
                    className="group relative flex flex-col overflow-hidden rounded-lg border border-border bg-surface transition hover:border-accent"
                  >
                    {confirmDelete === project.id ? (
                      <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-surface/95 p-2 text-center">
                        <p className="text-[10px] text-neutral-300">Delete this model?</p>
                        <div className="flex flex-wrap justify-center gap-1">
                          <button
                            onClick={() => void deleteProject(project.id)}
                            disabled={deleting === project.id}
                            className="min-h-11 rounded bg-red-600 px-2 text-xs font-medium text-white disabled:opacity-50"
                          >
                            {deleting === project.id ? "…" : "Delete"}
                          </button>
                          <button
                            onClick={() => setConfirmDelete(null)}
                            className="min-h-11 rounded border border-border px-2 text-xs text-neutral-300"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        onClick={() => setConfirmDelete(project.id)}
                        title="Delete this model"
                        aria-label={`Delete ${project.name}`}
                        className="absolute right-1 top-1 z-10 grid size-9 place-items-center rounded-full bg-black/65 text-sm text-white hover:bg-red-600 pointer-coarse:size-11"
                      >
                        ✕
                      </button>
                    )}
                    <button
                      onClick={() => router.push(`/project/${project.id}`)}
                      className="flex flex-1 flex-col text-left"
                    >
                      <div className="flex aspect-square items-center justify-center bg-surface-2">
                        {project.latest_generation_id && project.has_thumbnail ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={`/api/files/${project.latest_generation_id}/thumbnail?private=1`}
                            alt={project.caption ?? project.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="text-2xl">🧊</span>
                        )}
                      </div>
                      <div className="p-2">
                        <p className="truncate text-[11px] font-medium">{project.name}</p>
                        {project.caption && (
                          <p className="mt-0.5 line-clamp-2 text-[10px] text-neutral-500">
                            {project.caption}
                          </p>
                        )}
                        {tags.length > 0 && (
                          <p className="mt-1 truncate text-[10px] text-neutral-600">
                            {tags.slice(0, 3).join(" · ")}
                          </p>
                        )}
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </aside>
        {/* ── Event log ──────────────────────────────────────────────────── */}
        {events.length > 0 && (
          <details className="order-3 mx-auto w-full max-w-2xl lg:col-start-1 lg:row-start-2">
            <summary className="mb-2 cursor-pointer text-sm font-medium text-neutral-300">Activity</summary>
            <ol className="divide-y divide-border max-h-80 overflow-y-auto rounded-lg border border-border bg-surface">
              {events.map((e, i) => (
                <li key={`${e.kind}-${e.at}-${i}`}>
                  <button
                    onClick={() => router.push(`/project/${e.project_id}`)}
                    className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-surface-2"
                  >
                    <span
                      className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[e.status]}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs text-neutral-300">
                        {e.project_name}
                      </span>
                      <span className="block truncate text-xs text-neutral-500">{e.detail}</span>
                    </span>
                    <span className="shrink-0 text-[10px] text-neutral-600">{ago(e.at)}</span>
                  </button>
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
    </main>
  );
}

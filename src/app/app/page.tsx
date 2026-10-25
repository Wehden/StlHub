"use client";

import Link from "next/link";
import { StlImport } from "@/components/StlImport";
import { GUIDED_DRAFT_KEY, parseGuidedDraft } from "@/lib/guidedStart";
import { ModelSelector } from "@/components/ModelSelector";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  BuildChoice,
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

type ImageModel = { value: string; label: string; note: string };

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
  const [models, setModels] = useState<ModelAvailability[]>([]);
  const [methods, setMethods] = useState<MethodInfo[]>([]);
  const [imageModels, setImageModels] = useState<ImageModel[]>([]);

  const [method, setMethod] = useState<BuildChoice>("auto");
  const [model, setModel] = useState<ModelChoice | null>(null);
  const [imageModel, setImageModel] = useState<string>("");
  const [prompt, setPrompt] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guidedDraftLoaded, setGuidedDraftLoaded] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [query, setQuery] = useState("");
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
      setProjects((data.p.projects as ProjectSummary[]) ?? []);
      const available = (data.p.models as ModelAvailability[]) ?? [];
      setModels(available);
      setMethods((data.p.methods as MethodInfo[]) ?? []);
      setImageModels((data.p.imageModels as ImageModel[]) ?? []);
      setImageModel((data.p.defaultImageModel as string) ?? "");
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
                setMethod(draft.method);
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

  const active = useMemo(() => methods.find((m) => m.value === method), [methods, method]);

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
  const ready = active?.needsUpload ? file !== null : prompt.trim().length > 0;

  async function start() {
    const text = prompt.trim();
    if (starting || !model) return;
    if (!ready) {
      setError(active?.needsUpload ? "Choose an image for this method." : "Describe the part first.");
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

      if (active?.needsUpload && file) {
        // Uploads must be sent from here — the file cannot survive navigation.
        const form = new FormData();
        form.append("image", file);
        form.append("mode", "auto");
        if (text) form.append("message", text);
        const upload = await fetch(`/api/projects/${project.id}/image`, {
          method: "POST",
          body: form,
        });
        if (!upload.ok) {
          // Rejected (too large, unreadable, TRELLIS refused it): nothing was
          // built, so do not navigate into an empty model that explains nothing.
          // Remove the shell we just made and say why, here, where the file
          // can still be changed.
          const failure = await upload.json().catch(() => ({}));
          await fetch(`/api/projects/${project.id}`, { method: "DELETE" }).catch(() => {});
          setError(failure.error ?? `The image was rejected (HTTP ${upload.status}).`);
          setStarting(false);
          return;
        }
        router.push(`/project/${project.id}`);
        return;
      }

      // Navigate first, build there: a parametric run takes seconds and a
      // reconstruction takes minutes, and neither belongs behind a spinner here.
      const params = new URLSearchParams({ q: text, method });
      if ((method === "generated-image" || method === "auto") && imageModel) params.set("imageModel", imageModel);
      router.push(`/project/${project.id}?${params.toString()}`);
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
        setProjects((prev) => (prev ?? []).filter((p) => p.id !== projectId));
        setEvents((prev) => prev.filter((e) => e.project_id !== projectId));
      }
    } finally {
      setDeleting(null);
      setConfirmDelete(null);
    }
  }

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-8">
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="min-w-0 lg:col-start-1 lg:row-start-1">
          <div className="mx-auto w-full max-w-2xl pt-2 lg:pt-8">
            <h1 className="text-center text-3xl font-semibold tracking-tight">
              What do you want to print?
            </h1>
            <p className="mt-2 text-center text-sm text-neutral-400">
              Pick how it should be built, describe the part, and it becomes an STL.
            </p>

            <div className="mt-5 rounded-xl border border-border bg-surface p-4 text-sm">
              {guidedDraftLoaded ? <p role="status">Your guided draft is ready. Review the method{method === "uploaded-image" ? ", attach your image," : " and model"} below, then select <strong>Design it</strong>. Nothing has been generated yet.</p> : <p>New here? <Link href="/getting-started" className="text-accent underline">Start with guidance</Link> to choose an approach and prepare your first brief.</p>}
            </div>

            <div id="stl-import" className="mt-5"><StlImport /></div>

            {/* ── Step 1: method (primary choice) ──────────────────────────── */}
            <div className="mt-6">
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
                1 · How to build it
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {methods.map((m) => {
                  const selected = m.value === method;
                  return (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => {
                        setMethod(m.value);
                        setError(null);
                        // The file input unmounts with the upload method. Left in
                        // state, a hidden file would count as input for a method
                        // that never sends it.
                        if (!m.needsUpload) chooseFile(null);
                      }}
                      disabled={!m.available}
                      title={m.unavailableReason ?? m.tagline}
                      className={`rounded-xl border p-3 text-left transition disabled:opacity-40 ${
                        selected
                          ? "border-accent bg-surface-2"
                          : "border-border bg-surface hover:border-neutral-600"
                      }`}
                    >
                      <p className="text-sm font-medium">{m.label}</p>
                      <p className="mt-1 text-[11px] leading-snug text-neutral-400">{m.tagline}</p>
                      <p className="mt-2 text-[10px] text-neutral-500">{m.speed}</p>
                      {!m.available && (
                        <p className="mt-1 text-[10px] text-amber-500">{m.unavailableReason}</p>
                      )}
                      {m.available && m.note && (
                        <p className="mt-1 text-[10px] leading-snug text-neutral-500">{m.note}</p>
                      )}
                    </button>
                  );
                })}
              </div>
              {active && (
                <p className="mt-2 text-[11px] text-neutral-500">
                  <span className="text-neutral-400">You get:</span> {active.output}.{" "}
                  <span className="text-neutral-400">Best for:</span> {active.bestFor}.
                </p>
              )}
            </div>

            {/* ── Step 2: describe it ──────────────────────────────────────── */}
            <div className="mt-5">
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
                2 · Describe the part
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void start();
                }}
                className="rounded-2xl border border-border bg-surface p-3 shadow-lg focus-within:border-accent"
              >
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void start();
                    }
                  }}
                  rows={3}
                  aria-label="Describe your model"
                  placeholder={
                    active?.needsUpload
                      ? "Optional: anything to add about the image…"
                      : "A 40mm cable clip for a 6mm cable, with a screw hole…"
                  }
                  className="w-full resize-none bg-transparent px-2 py-1 text-sm outline-none placeholder:text-neutral-600"
                />

                {active?.needsUpload && (
                  <div className="mb-2 px-2">
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => chooseFile(e.target.files?.[0] ?? null)}
                    />
                    {file ? (
                      <div className="flex items-center gap-3 rounded-lg border border-border bg-surface-2 p-2">
                        {/* The picture that will actually be sent — the only way to
                            be sure the right file was picked. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={filePreview ?? ""}
                          alt={`preview of ${file.name}`}
                          className="h-14 w-14 shrink-0 rounded border border-border bg-black/30 object-contain"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs text-neutral-200" title={file.name}>
                            {file.name}
                          </p>
                          <p className="text-[10px] text-neutral-500">
                            {file.size < 1024 * 1024
                              ? `${Math.max(1, Math.round(file.size / 1024))} KB`
                              : `${(file.size / 1024 / 1024).toFixed(1)} MB`}
                            {file.type ? ` · ${file.type.replace("image/", "").toUpperCase()}` : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => fileRef.current?.click()}
                          className="shrink-0 rounded-lg border border-border px-2.5 py-1 text-xs text-neutral-300 hover:border-accent"
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          onClick={() => chooseFile(null)}
                          className="shrink-0 text-xs text-neutral-500 hover:text-neutral-300"
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        className="w-full rounded-lg border border-dashed border-border px-3 py-3 text-xs text-neutral-400 hover:border-accent hover:text-neutral-200"
                      >
                        Choose an image — a photo, sketch or dimensioned drawing
                      </button>
                    )}
                  </div>
                )}

                {/* ── Step 3: model (secondary) ─────────────────────────────── */}
                <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2">
                  {active?.usesDesignModel && (
                    <ModelSelector models={models} value={model} onChange={setModel} disabled={starting} />
                  )}
                  {active?.usesImageModel && (
                    <label className="flex items-center gap-1.5 text-[11px] text-neutral-500">
                      Image model
                      <select
                        value={imageModel}
                        onChange={(e) => setImageModel(e.target.value)}
                        className="rounded-lg border border-border bg-surface-2 px-2 py-1.5 text-xs text-neutral-200 outline-none focus:border-accent"
                      >
                        {imageModels.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {!active?.usesDesignModel && !active?.usesImageModel && (
                    <span className="text-[11px] text-neutral-600">
                      No model choice — the shape comes from your image.
                    </span>
                  )}
                  <button
                    type="submit"
                    disabled={
                      starting ||
                      model === null ||
                      !ready ||
                      (active ? !active.available : false)
                    }
                    className="ml-auto rounded-lg bg-accent px-4 py-1.5 text-sm font-medium text-white disabled:opacity-40"
                  >
                    {starting ? "Starting…" : "Design it"}
                  </button>
                </div>
              </form>
              {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
            </div>

            <button
              onClick={() => setShowHelp((v) => !v)}
              className="mt-4 w-full text-center text-[11px] text-neutral-500 hover:text-neutral-300"
            >
              {showHelp ? "Hide" : "What can this do?"}
            </button>
            {showHelp && <Help methods={methods} />}
          </div>


        </section>

        {/* ── Model zoo ─────────────────────────────────────────────────────── */}
        <aside className="order-2 min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-l lg:border-border lg:pl-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wide text-neutral-500">
              Your models
            </h2>
            <span className="text-[10px] text-neutral-600">{projects?.length ?? 0}</span>
          </div>

          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search your models"
            placeholder="Search names, captions, tags…"
            className="mt-2 w-full rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs outline-none placeholder:text-neutral-600 focus:border-accent"
          />

          {projects === null && <p className="mt-4 text-xs text-neutral-500">Loading…</p>}

          {projects !== null && projects.length === 0 && (
            <p className="mt-4 rounded-lg border border-border bg-surface px-3 py-6 text-center text-xs text-neutral-500">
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
                        <div className="flex gap-1.5">
                          <button
                            onClick={() => void deleteProject(project.id)}
                            disabled={deleting === project.id}
                            className="rounded bg-red-600 px-2 py-0.5 text-[10px] font-medium text-white disabled:opacity-50"
                          >
                            {deleting === project.id ? "…" : "Delete"}
                          </button>
                          <button
                            onClick={() => setConfirmDelete(null)}
                            className="rounded border border-border px-2 py-0.5 text-[10px] text-neutral-300"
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
                        className="absolute right-1 top-1 z-10 hidden rounded bg-black/60 px-1 text-[10px] text-neutral-300 hover:bg-red-600 hover:text-white group-hover:block"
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
          <section className="order-3 mx-auto w-full max-w-2xl lg:col-start-1 lg:row-start-2">
            <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
              Activity
            </h2>
            {events.length === 0 ? (
              <p className="rounded-lg border border-border bg-surface px-3 py-6 text-center text-xs text-neutral-500">
                Nothing yet. Your first design will show up here.
              </p>
            ) : (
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
            )}
          </section>
      </div>
    </main>
  );
}

function Help({ methods }: { methods: MethodInfo[] }) {
  return (
    <div className="mt-3 space-y-4 rounded-xl border border-border bg-surface p-4 text-xs leading-relaxed text-neutral-400">
      <div>
        <h3 className="text-sm font-medium text-neutral-200">Choose a build method</h3>
        <p className="mt-1">
          A <strong className="text-neutral-300">model</strong> here is a group: one brief, and as
          many versions as you like. You can build the same brief by every method and compare the
          results side by side.
        </p>
        <ul className="mt-2 space-y-2">
          {methods.map((m) => (
            <li key={m.value}>
              <span className="text-neutral-200">{m.label}</span> — {m.tagline}.
              <br />
              <span className="text-neutral-500">
                {m.speed}. {m.output}. Best for {m.bestFor.toLowerCase()}.
                {m.note ? ` ${m.note}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h3 className="text-sm font-medium text-neutral-200">What happens to every version</h3>
        <ul className="mt-1 list-inside list-disc space-y-1">
          <li>
            <span className="text-neutral-300">Generated and rendered</span> — you get an STL and a
            preview. New builds reconstruct a generated or uploaded reference image. Parametric generation is temporarily disabled.
          </li>
          <li>
            <span className="text-neutral-300">Visually checked</span> — a vision model describes
            the render without being told what you asked for, then a second model compares that
            description to your brief. A mismatch is fed back like a compile error.
          </li>
          <li>
            <span className="text-neutral-300">Captioned and tagged</span> — which is what makes the
            model zoo searchable.
          </li>
          <li>
            <span className="text-neutral-300">Critiqued for printing</span> — visible overhangs,
            thin walls, footprint, and a suggested bed orientation.
          </li>
          <li>
            <span className="text-neutral-300">Reconstructions are also conditioned</span> — split
            into bodies, re-oriented, hole-repaired and checked watertight, with a report of what
            changed.
          </li>
        </ul>
      </div>

      <div>
        <h3 className="text-sm font-medium text-neutral-200">Tips</h3>
        <ul className="mt-1 list-inside list-disc space-y-1">
          <li>Check dimensions before printing — image-based generation does not guarantee exact sizes.</li>
          <li>
            Keep refining in the chat on a model&apos;s page; each reply becomes a new version.
          </li>
          <li>
            Stuck on a shape scripted CAD handles badly? Open the model and use{" "}
            <span className="text-neutral-300">Try another method</span> on the same brief.
          </li>
          <li>Enter sends, Shift+Enter starts a new line.</li>
        </ul>
      </div>
    </div>
  );
}

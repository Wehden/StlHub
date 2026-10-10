"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ModelSelector, ModelProvenance } from "@/components/ModelSelector";
import { ModelViewer } from "@/components/ModelViewer";
import type {
  BuildMethod,
  Generation,
  Job,
  MeshReport,
  Message,
  MethodInfo,
  ModelAvailability,
  ModelChoice,
  PrintabilityCritique,
  Project,
  RenderReview,
} from "@/lib/types";

const METHOD_BADGE: Record<BuildMethod, string> = {
  parametric: "Parametric",
  "generated-image": "Generated image",
  "uploaded-image": "Your image",
};

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

const SEVERITY_COLOR: Record<string, string> = {
  high: "text-red-400",
  medium: "text-amber-400",
  low: "text-neutral-400",
};

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  return <ProjectWorkspace key={id} id={id} />;
}

function ProjectWorkspace({ id }: { id: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [project, setProject] = useState<Project | null>(null);
  const [models, setModels] = useState<ModelAvailability[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Held rather than uploaded on pick, so the build path is an explicit choice:
  // "auto" lets the vision model decide, but organic shapes and parametric parts
  // want opposite pipelines and only the user really knows which they meant.
  const [pendingImage, setPendingImage] = useState<File | null>(null);
  const [imageMode, setImageMode] = useState<"auto" | "openscad" | "trellis">("auto");
  // Which pipeline a typed request goes down. Parametric writes an OpenSCAD
  // script; reconstruct has a frontier model draw a reference image, then
  // rebuilds geometry from it with TRELLIS — for organic shapes that scripted
  // CAD cannot express.
  const [methods, setMethods] = useState<MethodInfo[]>([]);
  const [imageModels, setImageModels] = useState<{ value: string; label: string }[]>([]);
  const [imageModel, setImageModel] = useState("");
  // Which version the viewer is showing. Null follows the newest, so a fresh
  // build takes over; picking one pins it so methods can be compared.
  const [pinnedGenerationId, setPinnedGenerationId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<BuildMethod | null>(null);
  // A build whose visual check outlived the response. The check still finishes
  // server-side; this is how long the page keeps looking for its verdict.
  const [reviewWatch, setReviewWatch] = useState<{ id: string; until: number } | null>(null);
  // Advice from the route check, when a brief looks better suited to another
  // method. Held rather than auto-applied — the method was an explicit choice.
  const [recommendation, setRecommendation] = useState<{
    suggested: BuildMethod;
    requested: BuildMethod;
    reason: string;
    detail: string;
    prompt?: string;
  } | null>(null);
  // Two-step, because this removes the thread and every generated file with it.
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // The landing page navigates here with ?q=…&path=…; this fires that first
  // request exactly once. A ref, not state, because a remount must not resend.
  const autoSent = useRef(false);
  const accessVersion = useRef(0);

  // Fetching and applying are split so the mount effect can call a function that
  // touches no state, and setState happens only in its .then callback —
  // react-hooks/set-state-in-effect rejects a setState-calling function invoked
  // directly from an effect body.
  const fetchProject = useCallback(async () => {
    const version = accessVersion.current;
    const res = await fetch(`/api/projects/${id}`, { cache: "no-store", redirect: "error" });
    if (version !== accessVersion.current) return undefined;
    if (!res.ok) return null;
    const data = await res.json();
    return version === accessVersion.current ? data : undefined;
  }, [id]);

  const apply = useCallback((data: Record<string, unknown> | null | undefined) => {
    if (data === undefined) return;
    if (data === null) {
      accessVersion.current++;
      setProject(null);
      setMessages([]);
      setGenerations([]);
      setJobs([]);
      setNotFound(true);
      return;
    }
    setNotFound(false);
    setProject(data.project as Project);
    setMessages(data.messages as Message[]);
    setGenerations(data.generations as Generation[]);
    setJobs((data.jobs as Job[]) ?? []);
    setModels((data.models as ModelAvailability[]) ?? []);
    setMethods((data.methods as MethodInfo[]) ?? []);
    setImageModels((data.imageModels as { value: string; label: string }[]) ?? []);
    setImageModel((prev) => prev || ((data.defaultImageModel as string) ?? ""));
  }, []);

  const load = useCallback(async () => {
    apply(await fetchProject().catch(() => null));
  }, [fetchProject, apply]);

  useEffect(() => {
    let cancelled = false;
    fetchProject()
      .then((data) => {
        if (!cancelled) apply(data);
      })
      .catch(() => {
        if (!cancelled) apply(null);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchProject, apply]);

  useEffect(() => {
    let active = true;
    const visible = () => {
      if (document.hidden) return;
      apply(null);
      fetchProject().then((data) => { if (active) apply(data); }).catch(() => {});
    };
    window.addEventListener("pageshow", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      window.removeEventListener("pageshow", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [fetchProject, apply]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);


  const activeJobs = useMemo(
    () => jobs.filter((j) => j.status === "queued" || j.status === "running"),
    [jobs]
  );

  // TRELLIS reconstructions take minutes on a single shared Jetson, so the page
  // polls rather than holding a request open.
  useEffect(() => {
    if (activeJobs.length === 0) return;
    const timer = setInterval(async () => {
      const version = accessVersion.current;
      let anyFinished = false;
      for (const job of activeJobs) {
        const res = await fetch(`/api/jobs/${job.id}`, { cache: "no-store", redirect: "error" }).catch(() => null);
        if (version !== accessVersion.current) return;
        if (!res?.ok) { apply(null); return; }
        const data = await res.json();
        if (version !== accessVersion.current) return;
        setJobs((prev) => prev.map((j) => (j.id === data.job.id ? data.job : j)));
        if (data.job.status === "done" || data.job.status === "error") anyFinished = true;
      }
      if (anyFinished) void load();
    }, 4000);
    return () => clearInterval(timer);
  }, [activeJobs, load, apply]);

  useEffect(() => {
    if (!reviewWatch) return;
    const timer = setInterval(async () => {
      const data = await fetchProject().catch(() => null);
      if (data === undefined) return;
      if (data === null) { apply(null); setReviewWatch(null); return; }
      apply(data);
      const watched = (data.generations as Generation[]).find((g) => g.id === reviewWatch.id);
      if (!watched || watched.review_json !== null || Date.now() > reviewWatch.until) {
        setReviewWatch(null);
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [reviewWatch, fetchProject, apply]);

  /** Seven minutes covers the vision client's worst case: three endpoints at 120s. */
  function watchForReview(data: { reviewPending?: boolean; generation?: Generation | null }) {
    if (data.reviewPending && data.generation) {
      setReviewWatch({ id: data.generation.id, until: Date.now() + 7 * 60 * 1000 });
    }
  }

  const latestGeneration = useMemo(() => {
    if (pinnedGenerationId) {
      const pinned = generations.find((g) => g.id === pinnedGenerationId);
      if (pinned) return pinned;
    }
    for (let i = generations.length - 1; i >= 0; i--) {
      if (generations[i].has_stl) return generations[i];
    }
    return null;
  }, [generations, pinnedGenerationId]);

  /** Every renderable version, newest first, for the version strip. */
  const versions = useMemo(
    () => generations.filter((g) => g.has_stl).slice().reverse(),
    [generations]
  );

  /** Methods not yet tried on this brief — the interesting ones to offer. */
  const untried = useMemo(() => {
    const done = new Set(generations.map((g) => g.method));
    return methods.filter((m) => m.available && !done.has(m.value));
  }, [methods, generations]);

  const lastGeneration = generations[generations.length - 1] ?? null;

  // The job that produced the selected version. Its card leaves the thread once
  // the job is done, and the reference image and conditioning report on it are
  // exactly what you need when the finished reconstruction looks wrong — so they
  // stay reachable here, attached to the version they explain.
  const sourceJob = latestGeneration
    ? (jobs.find((j) => j.generation_id === latestGeneration.id) ?? null)
    : null;
  const sourceReport = parseJson<MeshReport>(sourceJob?.report_json ?? null);

  const review = parseJson<RenderReview>(latestGeneration?.review_json ?? null);
  const printability = parseJson<PrintabilityCritique>(
    latestGeneration?.printability_json ?? null
  );

  function renameIfFirstTurn(text: string) {
    if (!project || messages.length > 0) return;
    const autoName = text.length > 40 ? `${text.slice(0, 40)}…` : text;
    fetch(`/api/projects/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: autoName }),
    })
      .then((r) => r.json())
      .then((d) => setProject(d.project))
      .catch(() => {});
  }

  async function deleteProject() {
    setDeleting(true);
    try {
      const res = await fetch(`/api/projects/${id}`, { method: "DELETE" });
      if (res.ok) {
        router.push("/app");
        return;
      }
      setError("Could not delete this model.");
    } catch {
      setError("Could not delete this model.");
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  async function changeModel(model: ModelChoice) {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not save model selection.");
      setProject(data.project);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save model selection.");
    } finally {
      setSending(false);
    }
  }

  function sendMessage() {
    const text = input.trim();
    if (!text || sending) return;
    setInput("");
    void refine(text);
  }

  /** A follow-up in the thread: carries history and previous-attempt feedback. */
  async function refine(text: string) {
    if (!text) return;
    setError(null);
    setSending(true);
    setMessages((prev) => [
      ...prev,
      {
        id: `temp-${Date.now()}`,
        project_id: id,
        role: "user",
        content: text,
        model_attribution: null,
        created_at: Date.now(),
      },
    ]);
    try {
      const res = await fetch(`/api/projects/${id}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Something went wrong.");
        await load();
        return;
      }
      setMessages((prev) => [...prev, data.assistantMessage]);
      if (data.generation) setGenerations((prev) => [...prev, data.generation]);
      watchForReview(data);
      if (data.modelFellBackFrom) {
        setError(
          `The ${data.modelFellBackFrom} model is unavailable here; used ${data.modelUsed} instead.`
        );
      }
      // A new build should be what you see.
      setPinnedGenerationId(null);
      renameIfFirstTurn(text);
    } catch {
      setError("Failed to reach the server.");
    } finally {
      setSending(false);
    }
  }

  /**
   * Build another version of THIS brief by a different method.
   *
   * The brief is the project's, not the thread's, so every method is answering
   * the same question and the results are comparable.
   */
  async function runMethod(
    m: BuildMethod,
    promptOverride?: string,
    force = false,
    // Passed explicitly by the landing-page handover: `setImageModel` only
    // schedules an update, so a call made in the same tick still closes over the
    // previous value and the server would fall back to its default.
    imageModelOverride?: string
  ) {
    if (m === "uploaded-image") {
      fileRef.current?.click();
      return;
    }
    setError(null);
    setRecommendation(null);
    setRetrying(m);
    setSending(true);
    try {
      const res = await fetch(`/api/projects/${id}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          method: m,
          message: promptOverride ?? undefined,
          model: project?.model,
          imageModel: m === "generated-image" ? imageModelOverride || imageModel : undefined,
          force,
        }),
      });
      const data = await res.json();
      // 409: the brief looks better suited to another method. Offer, don't decide.
      if (res.status === 409 && data.recommendation) {
        setRecommendation({ ...data.recommendation, prompt: promptOverride });
        return;
      }
      if (!res.ok) {
        setError(data.error ?? "That build could not be started.");
      }
      watchForReview(data);
      setPinnedGenerationId(null);
      await load();
      if (promptOverride) renameIfFirstTurn(promptOverride);
    } catch {
      setError("Failed to reach the server.");
    } finally {
      setRetrying(null);
      setSending(false);
    }
  }

  // First build handed over from the landing page (?q=…&method=…).
  //
  // Declared after `runMethod` deliberately: the lint rule rejects an effect that
  // references a function declared below it. The call is deferred into a
  // microtask so the setState inside `runMethod` happens in a callback rather
  // than synchronously in the effect body. The ref guard makes it run exactly
  // once, which is why `runMethod` is not in the dependency list.
  useEffect(() => {
    if (autoSent.current) return;
    const q = searchParams.get("q");
    const raw = searchParams.get("method");
    if (!q && !raw) return;
    autoSent.current = true;
    const m: BuildMethod =
      raw === "generated-image" || raw === "uploaded-image" || raw === "parametric"
        ? raw
        : "parametric";
    const chosenImageModel = searchParams.get("imageModel");
    // Drop the query string so a refresh does not re-run the build.
    router.replace(`/project/${id}`);
    Promise.resolve().then(() => {
      if (chosenImageModel) setImageModel(chosenImageModel);
      void runMethod(m, q ?? undefined, false, chosenImageModel ?? undefined);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, id, router]);

  async function uploadImage(file: File, mode: "auto" | "openscad" | "trellis") {
    setError(null);
    setSending(true);
    const instruction = input.trim();
    setInput("");
    setPendingImage(null);
    try {
      const form = new FormData();
      form.append("image", file);
      form.append("mode", mode);
      if (instruction) form.append("message", instruction);

      const res = await fetch(`/api/projects/${id}/image`, { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "The image could not be processed.");
        return;
      }
      // Either path may have added messages, a generation, or a job.
      watchForReview(data);
      await load();
      renameIfFirstTurn(instruction || file.name);
    } catch {
      setError("Failed to upload the image.");
    } finally {
      setSending(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  if (notFound) {
    return (
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center px-6 py-10 text-center">
        <p className="text-neutral-300">This model is unavailable.</p>
        <Link
          href="/app"
          className="mt-4 text-sm text-accent hover:underline"
        >
          Back to gallery
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-6 py-6">
      <header className="mb-4 flex items-center gap-3">
        <Link
          href="/app"
          className="text-sm text-neutral-400 hover:text-neutral-200"
        >
          ← Gallery
        </Link>
        <h1 className="truncate text-lg font-medium">{project?.name ?? "Loading…"}</h1>
        {project && (
          <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-xs text-neutral-400">
            {models.find((c) => c.value === project.model)?.label ?? project.model}
          </span>
        )}
        {latestGeneration?.source === "trellis" && (
          <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-xs text-neutral-400">
            reconstructed
          </span>
        )}

        <div className="ml-auto flex items-center gap-2">
          {confirmDelete ? (
            <>
              <span className="text-xs text-neutral-400">
                Delete this model and all its versions?
              </span>
              <button
                onClick={() => void deleteProject()}
                disabled={deleting}
                className="rounded bg-red-600 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
              >
                {deleting ? "Deleting…" : "Delete"}
              </button>
              <button
                onClick={() => setConfirmDelete(false)}
                className="rounded border border-border px-2.5 py-1 text-xs text-neutral-300"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              onClick={() => setConfirmDelete(true)}
              className="rounded border border-border px-2.5 py-1 text-xs text-neutral-400 hover:border-red-600 hover:text-red-400"
            >
              Delete model
            </button>
          )}
        </div>
      </header>
      {project && (
        <div className="mb-4">
          <ModelSelector models={models} value={project.model} onChange={(value) => void changeModel(value)} disabled={sending} />
        </div>
      )}

      <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-[1.2fr_1fr]">
        <section className="flex min-h-[420px] flex-col self-start rounded-xl border border-border bg-surface lg:sticky lg:top-6 lg:h-[calc(100dvh-3rem)] lg:min-h-0">
          <div className="h-[clamp(280px,55dvh,560px)] shrink-0 overflow-hidden rounded-t-xl lg:h-auto lg:min-h-0 lg:flex-1">
            <ModelViewer
              url={latestGeneration ? `/api/files/${latestGeneration.id}/stl?private=1` : null}
              colorUrl={latestGeneration?.scad_code ? `/api/files/${latestGeneration.id}/preview` : undefined}
            />
          </div>
          <div className="min-h-0 overflow-y-auto lg:max-h-[40%] lg:shrink-0">
          {versions.length > 1 && (
            <div className="border-t border-border px-4 py-2">
              <p className="mb-1.5 text-[10px] uppercase tracking-wide text-neutral-500">
                Versions · {versions.length}
              </p>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {versions.map((v) => {
                  const selected = v.id === latestGeneration?.id;
                  return (
                    <button
                      key={v.id}
                      onClick={() => setPinnedGenerationId(v.id)}
                      title={`${METHOD_BADGE[v.method] ?? v.method} · ${new Date(
                        v.created_at
                      ).toLocaleString()}`}
                      className={`shrink-0 overflow-hidden rounded-lg border transition ${
                        selected ? "border-accent" : "border-border hover:border-neutral-600"
                      }`}
                    >
                      <span className="block h-14 w-14 bg-surface-2">
                        {v.has_thumbnail ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={`/api/files/${v.id}/thumbnail?private=1`}
                            alt={v.caption ?? "version"}
                            className="h-full w-full object-cover"
                          />
                        ) : null}
                      </span>
                      <span className="block truncate px-1 py-0.5 text-[9px] text-neutral-400">
                        {METHOD_BADGE[v.method] ?? v.method}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-border px-4 py-3">
            <span className="text-xs text-neutral-500">
              {lastGeneration?.error
                ? "Last generation failed to compile"
                : latestGeneration
                  ? `Version ${generations.indexOf(latestGeneration) + 1}`
                  : "No successful render yet"}
            </span>
            <div className="flex gap-3">
              <button
                onClick={() => setShowCode((v) => !v)}
                disabled={!latestGeneration?.scad_code}
                className="text-xs text-neutral-400 hover:text-neutral-200 disabled:opacity-40"
              >
                {showCode ? "Hide code" : "View code"}
              </button>
              {latestGeneration && (
                <a
                  href={`/api/files/${latestGeneration.id}/stl?private=1`}
                  className="text-xs font-medium text-accent hover:underline"
                >
                  Download STL
                </a>
              )}
            </div>
          </div>
          {/* The SELECTED version's source, like the viewer and the download
              beside it — not the newest generation's, which may be a mesh with
              no source at all while an older scripted version is on screen. */}
          <ModelProvenance value={latestGeneration?.model_attribution ?? null} />
          {showCode && latestGeneration?.scad_code && (
            <pre className="max-h-64 overflow-auto border-t border-border bg-black/30 p-4 text-xs text-neutral-300">
              {latestGeneration.scad_code}
            </pre>
          )}

          {sourceJob && (
            <details className="border-t border-border px-4 py-3 text-xs">
              <summary className="cursor-pointer font-medium text-neutral-300">
                Reconstruction details
              </summary>
              <p className="mt-2 text-neutral-500">
                {sourceJob.reference_source === "generated"
                  ? `Reference drawn by ${sourceJob.reference_model ?? "an image model"}`
                  : "Reference uploaded"}
                {" — this is what TRELLIS actually saw."}
              </p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/jobs/${sourceJob.id}/reference?private=1`}
                alt="reference this version was reconstructed from"
                className="mt-2 max-h-48 rounded border border-border object-contain"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
              {sourceReport ? (
                <div className="mt-2 space-y-1 text-neutral-400">
                  <p>
                    {sourceReport.watertight ? "Watertight" : "Not watertight"} ·{" "}
                    {sourceReport.bodies_in} → {sourceReport.bodies_out} bodies ·{" "}
                    {sourceReport.faces_in.toLocaleString()} →{" "}
                    {sourceReport.faces_out.toLocaleString()} faces
                    {sourceReport.volume_drift_pct !== null &&
                      ` · volume ${sourceReport.volume_drift_pct >= 0 ? "+" : ""}${sourceReport.volume_drift_pct.toFixed(1)}%`}
                  </p>
                  <ul className="space-y-0.5">
                    {sourceReport.rungs.map((rung, i) => (
                      <li key={`${rung.name}-${i}`}>
                        <span className="text-neutral-300">{rung.name}</span>: {rung.result}
                        {rung.detail ? ` — ${rung.detail}` : ""}
                      </li>
                    ))}
                  </ul>
                  {sourceReport.refused && (
                    <p className="text-amber-400">Ladder refused: {sourceReport.refused}</p>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-neutral-500">No conditioning report was kept.</p>
              )}
            </details>
          )}

          {(review || printability) && (
            <div className="space-y-3 border-t border-border p-4">
              {review && (
                <div>
                  <p className="text-xs font-medium text-neutral-300">
                    Visual check:{" "}
                    <span className={review.matches ? "text-emerald-400" : "text-amber-400"}>
                      {review.matches ? "looks right" : "possible mismatch"}
                    </span>
                    <span className="ml-1 text-neutral-500">
                      ({review.confidence} confidence)
                    </span>
                  </p>
                  <p className="mt-1 text-xs text-neutral-400">{review.observations}</p>
                  {review.problems.length > 0 && (
                    <ul className="mt-1 list-inside list-disc text-xs text-amber-400/90">
                      {review.problems.map((p) => (
                        <li key={p}>{p}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {printability && (
                <div>
                  <p className="text-xs font-medium text-neutral-300">
                    Printability
                    {printability.supports_needed ? " — supports needed" : " — no supports"}
                  </p>
                  <p className="mt-1 text-xs text-neutral-400">
                    Orientation: {printability.recommended_orientation}
                  </p>
                  {printability.concerns.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 text-xs">
                      {printability.concerns.map((c) => (
                        <li key={c.issue} className={SEVERITY_COLOR[c.severity] ?? "text-neutral-400"}>
                          <span className="font-medium">{c.issue}</span> — {c.advice}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-xs text-emerald-400">
                      No printability concerns spotted.
                    </p>
                  )}
                </div>
              )}

              {latestGeneration?.vlm_endpoint && (
                <p className="text-[10px] text-neutral-600">
                  Inspected by {latestGeneration.vlm_endpoint}
                </p>
              )}
            </div>
          )}
          </div>
        </section>

        <section className="flex min-h-[420px] flex-col rounded-xl border border-border bg-surface">
          <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.length === 0 && (
              <p className="text-sm text-neutral-500">
                Describe the part you want — e.g. &ldquo;a 40mm cable clip for a 6mm
                cable&rdquo; — or attach a photo to reconstruct one.
              </p>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                className={`max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap ${
                  m.role === "user"
                    ? "ml-auto bg-accent text-white"
                    : "bg-surface-2 text-neutral-200"
                }`}
              >
                {m.content}
                <ModelProvenance value={m.model_attribution} />
              </div>
            ))}

            {jobs
              .filter((j) => j.status !== "done")
              .map((job) => {
                const report = parseJson<MeshReport>(job.report_json);
                return (
                  <div
                    key={job.id}
                    className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs"
                  >
                    <p className="font-medium text-neutral-300">
                      {job.reference_source === "generated"
                        ? "Generated image → 3D"
                        : "Image → 3D"}{" "}
                      ({job.status})
                    </p>
                    {job.reference_model && (
                      <p className="mt-0.5 text-[10px] text-neutral-500">
                        reference drawn by {job.reference_model}
                      </p>
                    )}
                    {/* The reference is what TRELLIS actually saw — usually the
                        first place to look when a reconstruction is wrong. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/jobs/${job.id}/reference?private=1`}
                      alt="reference the reconstruction was built from"
                      className="mt-2 max-h-32 rounded border border-border object-contain"
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                    />
                    <p className="mt-1 text-neutral-400">{job.stage ?? "waiting"}</p>
                    {job.status !== "error" && (
                      <div className="mt-2 h-1 w-full overflow-hidden rounded bg-black/40">
                        <div
                          className="h-full bg-accent transition-all"
                          style={{ width: `${Math.round((job.progress ?? 0) * 100)}%` }}
                        />
                      </div>
                    )}
                    {job.error && <p className="mt-1 text-red-400">{job.error}</p>}
                    {report?.refused && (
                      <p className="mt-1 text-amber-400">Ladder refused: {report.refused}</p>
                    )}
                  </div>
                );
              })}

            {sending && <div className="text-xs text-neutral-500">Working…</div>}
            {error && <div className="text-xs text-red-400">{error}</div>}
          </div>

          {pendingImage && (
            <div className="space-y-2 border-t border-border bg-surface-2/50 p-3">
              <p className="truncate text-xs text-neutral-300">
                📎 {pendingImage.name}{" "}
                <span className="text-neutral-500">
                  ({Math.round(pendingImage.size / 1024)} KB)
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs text-neutral-400">Build as</label>
                <select
                  value={imageMode}
                  onChange={(e) =>
                    setImageMode(e.target.value as "auto" | "openscad" | "trellis")
                  }
                  className="rounded-lg border border-border bg-surface px-2 py-1.5 text-xs outline-none focus:border-accent"
                >
                  <option value="auto">Auto — let the vision model choose</option>
                  <option value="openscad">Parametric — OpenSCAD script</option>
                  <option value="trellis">Reconstruct — TRELLIS mesh</option>
                </select>
                <button
                  type="button"
                  onClick={() => void uploadImage(pendingImage, imageMode)}
                  disabled={sending}
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  Build
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingImage(null);
                    if (fileRef.current) fileRef.current.value = "";
                  }}
                  disabled={sending}
                  className="text-xs text-neutral-400 hover:text-neutral-200 disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
              <p className="text-[11px] text-neutral-500">
                {imageMode === "trellis"
                  ? "Reconstruction runs on a single shared GPU and takes minutes; it is queued as a job."
                  : imageMode === "openscad"
                    ? "The image is read into a geometric brief, then built as an editable OpenSCAD script."
                    : "Parametric for geometric parts, reconstruction for organic or scanned shapes."}
              </p>
            </div>
          )}

          {recommendation && (
            <div className="border-t border-border bg-amber-950/20 px-3 py-3">
              <p className="text-xs font-medium text-amber-300">
                This looks like a job for the {recommendation.suggested} method
              </p>
              {recommendation.reason && (
                <p className="mt-1 text-[11px] text-neutral-400">{recommendation.reason}</p>
              )}
              <p className="mt-1 text-[11px] leading-snug text-neutral-500">
                {recommendation.detail}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void runMethod(recommendation.suggested, recommendation.prompt, true)
                  }
                  disabled={sending}
                  className="rounded-lg bg-accent px-3 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                >
                  Use {recommendation.suggested}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void runMethod(recommendation.requested, recommendation.prompt, true)
                  }
                  disabled={sending}
                  className="rounded-lg border border-border px-3 py-1 text-[11px] text-neutral-300 disabled:opacity-50"
                >
                  Reconstruct anyway
                </button>
                <button
                  type="button"
                  onClick={() => setRecommendation(null)}
                  className="px-1 text-[11px] text-neutral-500 hover:text-neutral-300"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Build another version of the same brief by a different method. */}
          <div className="border-t border-border px-3 pt-3">
            <p className="text-[11px] text-neutral-500">
              {untried.length > 0
                ? "Try this same brief another way:"
                : "Every method has been tried on this brief. Run one again:"}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {(untried.length > 0 ? untried : methods.filter((m) => m.available)).map((m) => (
                <button
                  key={m.value}
                  type="button"
                  onClick={() => void runMethod(m.value)}
                  disabled={sending || !project?.brief}
                  title={
                    project?.brief
                      ? `${m.tagline} · ${m.speed}${m.note ? ` · ${m.note}` : ""}`
                      : "This model has no brief yet — send a message first."
                  }
                  className="rounded-lg border border-border bg-surface-2 px-2 py-1 text-[11px] text-neutral-300 hover:border-accent disabled:opacity-40"
                >
                  {retrying === m.value ? "Starting…" : m.label}
                </button>
              ))}
              {methods.some((m) => m.value === "generated-image" && m.available) && (
                <select
                  value={imageModel}
                  onChange={(e) => setImageModel(e.target.value)}
                  title="Image model used by the generated-image method"
                  className="rounded-lg border border-border bg-surface-2 px-1.5 py-1 text-[10px] text-neutral-400 outline-none focus:border-accent"
                >
                  {imageModels.map((im) => (
                    <option key={im.value} value={im.value}>
                      {im.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="flex gap-2 border-t border-border p-3"
          >
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) setPendingImage(file);
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={sending}
              title="Attach a photo or sketch"
              className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-neutral-300 hover:border-accent disabled:opacity-50"
            >
              📎
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Describe the part or a change to make…"
              className="flex-1 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Send
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}

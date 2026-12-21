"use client";
import { clearImages, isImageReceipt, pendingImages, sameOrder, submitImages, type ImageIntent, type ImageOrder } from "@/lib/imageRequest";
import ReferenceChoices from "@/components/ReferenceChoices";
import type { ReferenceSet } from "@/lib/referenceChoices";
import { JobTiming, RequestTiming } from "@/components/JobTiming";

import { active, confirmsBuild, mergeProgress, projectSnapshot, taskResult, unconfirmedChoice, type ExpectedBuild, type ProjectSnapshot } from "@/lib/buildProgress";
import type { BuildTask } from "@/lib/buildTasks";
import { readApiResponse, requestFailure } from "@/lib/clientResponse";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { cleanupMessage, deletionReceipt } from "@/lib/deleteModel";
import { ModelSelector, ModelProvenance } from "@/components/ModelSelector";
import { MessageContent } from "@/components/MessageContent";
import EngineeringReview from "@/components/EngineeringReview";
import GuidedInspection from "@/components/GuidedInspection";
import { MeshTools, useMeshEditor, MeshReport as OperationReportView } from "@/components/MeshTools";
import type { MeshPreview, OperationReport } from "@/lib/meshOperations";
import { suggestThickening, type StlCheck } from "@/lib/stlCheck";
import { ModelViewer } from "@/components/ModelViewer";
import { COLLECTION_HELD } from "@/lib/types";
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
  "imported-stl": "Imported STL",
};

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// A closed interior can look identical to its hollow parent in a thumbnail.
function editCaption(report: OperationReport | null) {
  switch (report?.operation) {
    case "cavities": {
      const volumes = report.cavities?.voids_mm3;
      if (!Array.isArray(volumes) || !volumes.length || volumes.length > 7 ||
          !volumes.every(v => Number.isFinite(v) && v > 0)) return null;
      return volumes.length === 1 ? "Filled 1 sealed space" : `Filled ${volumes.length} sealed spaces`;
    }
    case "solidify": return "Rebuilt and filled";
    case "orient": return "Rotated";
    case "repair": return "Repaired";
    case "smooth": return "Smoothed";
    case "thicken": return "Thickened walls";
    case "resize": {
      const mm = report.resize?.target_longest_mm;
      return mm && Number.isFinite(mm) && mm > 0 ? `Resized to ${mm} mm` : "Resized";
    }
    default: return null;
  }
}

const SEVERITY_COLOR: Record<string, string> = {
  high: "text-red-400",
  medium: "text-amber-400",
  low: "text-neutral-400",
};

type Refresh = { expected: ExpectedBuild; failures: number; checking: boolean; missing?: boolean };

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  return <ProjectWorkspace key={id} id={id} />;
}

function ProjectWorkspace({ id }: { id: string }) {
  const router = useRouter();

  const [layers, setLayers] = useState(false);
  const [project, setProject] = useState<Project | null>(null);
  const [models, setModels] = useState<ModelAvailability[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [guided, setGuided] = useState(false);
  const [meshPreview, setMeshPreview] = useState<MeshPreview | null>(null);
  const [input, setInput] = useState("");
  const [unconfirmed, setUnconfirmed] = useState<ImageIntent | null>(null);
  const [resend, setResend] = useState<ImageOrder | null>(null);
  const [checking, setChecking] = useState(false);
  const [receiptMessage, setReceiptMessage] = useState("");
  const [tasks, setTasks] = useState<BuildTask[]>([]);
  const completedTasks = useRef(new Set<string>());
  const [refresh, setRefresh] = useState<Refresh | null>(null);
  const required = useRef<ExpectedBuild | null>(null);
  const projectRead = useRef<AbortController | null>(null);
  const appliedJobs = useRef(0);
  const [sending, setSending] = useState(false);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null);
  const dismissalKey = `stlhub-dismissed-draft:${id}`;
  function dismissDraft(taskId: string) {
    setDismissedDraft(taskId);
    try { sessionStorage.setItem(dismissalKey, taskId); } catch { /* Keep the in-memory dismissal. */ }
  }
  const [showCode, setShowCode] = useState(false);
  const [viewEpoch, setViewEpoch] = useState(0);
  const [notFound, setNotFound] = useState(false);
  const [access, setAccess] = useState<"ready" | "checking" | "retry">("checking");
  const verifiedOwner = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Hold the upload until the user explicitly submits reconstruction.
  const [pendingImage, setPendingImage] = useState<File | null>(null);
  // Available image pipelines are advertised by the server.
  const [methods, setMethods] = useState<MethodInfo[]>([]);
  const [referenceSets, setReferenceSets] = useState<ReferenceSet[]>([]);
  // Which version the viewer is showing. Null follows the newest, so a fresh
  // build takes over; picking one pins it so methods can be compared.
  const [pinnedGenerationId, setPinnedGenerationId] = useState<string | null>(null);

  // A build whose visual check outlived the response. The check still finishes
  // server-side; this is how long the page keeps looking for its verdict.
  const [reviewWatch, setReviewWatch] = useState<{ id: string; until: number } | null>(null);
  // Two-step, because this removes the thread and every generated file with it.
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [cleanupFor, setCleanupFor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const accessVersion = useRef(0);
  // Full project reads include task progress captured before the server awaits model discovery.
  const readSequence = useRef(0);
  const latestProjectRead = useRef(0);
  const appliedProgress = useRef(0);

  // Fetching and applying are split so the mount effect can call a function that
  // touches no state, and setState happens only in its .then callback —
  // react-hooks/set-state-in-effect rejects a setState-calling function invoked
  // directly from an effect body.
  const fetchProject = useCallback(async (optional = false): Promise<ProjectSnapshot | null | undefined> => {
    if (optional && (projectRead.current || required.current)) return undefined;
    const version = accessVersion.current;
    const sequence = ++readSequence.current;
    latestProjectRead.current = sequence;
    projectRead.current?.abort();
    const controller = new AbortController();
    projectRead.current = controller;
    const stale = () => version !== accessVersion.current || sequence !== latestProjectRead.current;
    try {
      const res = await fetch(`/api/projects/${id}`, {
        cache: "no-store", redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (version !== accessVersion.current) return undefined;
      if ([401, 403, 404].includes(res.status)) return null;
      if (stale()) return undefined;
      if (!res.ok) throw new Error("Couldn’t refresh this model.");
      const data = projectSnapshot(await res.json(), id, sequence);
      if (stale()) return undefined;
      if (verifiedOwner.current && verifiedOwner.current !== data.project.owner_identity) return data;
      if (required.current && !confirmsBuild(data, required.current)) throw new Error("Waiting for the build.");
      return data;
    } catch (error) {
      if (stale() || controller.signal.aborted) return undefined;
      throw error;
    } finally {
      if (controller === projectRead.current) projectRead.current = null;
    }
  }, [id]);

  const apply = useCallback((data: ProjectSnapshot | null | undefined, checking = false) => {
    function forgetOwner() {
      completedTasks.current.clear();
      verifiedOwner.current = null;
      setMeshPreview(null);
      setPinnedGenerationId(null);
      setReviewWatch(null);
      setConfirmDelete(false);
      setInput("");
      setPendingImage(null);
      setError(null);
    }
    if (data === undefined || (data && data.sequence !== latestProjectRead.current)) return;
    required.current = null;
    setRefresh(null);
    if (data === null) {
      projectRead.current?.abort();
      latestProjectRead.current = ++readSequence.current;
      setSending(false);
      setChecking(false);
      setViewEpoch(++accessVersion.current);
      setProject(null);
      setMessages([]);
      setGenerations([]);
      setJobs([]);
      setTasks([]);
      setResend(null);
      setReceiptMessage("");
      setUnconfirmed(null);
      setSubmittingId(null);
      setReferenceSets([]);
      // Returning to the tab unmounts private views while we check access.
      // A confirmed denial also forgets the pending edit.
      if (!checking) forgetOwner();
      setNotFound(!checking);
      setAccess(checking ? "checking" : "ready");
      return;
    }
    try {
      const dismissed = sessionStorage.getItem(dismissalKey);
      if (dismissed) setDismissedDraft(dismissed);
    } catch { /* Storage may be disabled. */ }
    setUnconfirmed(pendingImages(id));
    setNotFound(false);
    setLayers(data.layerPreview === true);
    const snapshot = data.project as Project;
    if (verifiedOwner.current && verifiedOwner.current !== snapshot.owner_identity) {
      setViewEpoch(++accessVersion.current);
      forgetOwner();
      appliedProgress.current = 0;
      appliedJobs.current = 0;
      setSending(false);
      setChecking(false);
      setSubmittingId(null);
      setResend(null);
      setReceiptMessage("");
    }
    if (!snapshot.owner_identity) setMeshPreview(null);
    verifiedOwner.current = snapshot.owner_identity ?? null;
    setAccess("ready");
    const staleProgress = data.sequence < appliedProgress.current;
    setProject(previous => previous && staleProgress
      ? { ...snapshot, brief: previous.brief } : snapshot);
    setMessages(data.messages as Message[]);
    setGenerations(data.generations as Generation[]);
    if (data.sequence > appliedJobs.current) {
      appliedJobs.current = data.sequence;
      setJobs(data.jobs);
    } else {
      setJobs(previous => mergeProgress(data.jobs, previous));
    }
    if (data.sequence > appliedProgress.current) {
      appliedProgress.current = data.sequence;
      setTasks((data.tasks as BuildTask[]) ?? []);
      setReferenceSets((data.referenceSets as ReferenceSet[]) ?? []);
    }
    setModels((data.models as ModelAvailability[]) ?? []);
    setMethods((data.methods as MethodInfo[]) ?? []);
  }, [dismissalKey, id]);

  // A status read never authorizes another purchase or reconstruction. Carry
  // its obligation across effect cleanup, background reads and slow responses.
  const load = useCallback(async (expectation?: ExpectedBuild) => {
    if (expectation && !required.current) required.current = expectation;
    const expected = required.current;
    if (expected) setRefresh(previous => ({ expected, failures: previous?.failures ?? 0, checking: true }));
    const version = accessVersion.current;
    try {
      const data = await fetchProject();
      if (version !== accessVersion.current) return;
      if (data && expected && verifiedOwner.current === (data.project.owner_identity ?? null) && unconfirmedChoice(data, expected)) {
        setRefresh(previous => ({ expected, failures: (previous?.failures ?? 0) + 1, checking: false, missing: true }));
        return;
      }
      apply(data);
    } catch (error) {
      if (version !== accessVersion.current) return;
      if (expected) {
        setRefresh(previous => ({ expected, failures: (previous?.failures ?? 0) + 1, checking: false }));
      } else setError(requestFailure(error));
    }
  }, [fetchProject, apply]);

  useEffect(() => {
    if (!refresh || refresh.checking || refresh.failures > 3) return;
    const timer = setTimeout(() => {
      if (required.current === refresh.expected && !projectRead.current) void load();
    }, 1000 * 2 ** refresh.failures);
    return () => clearTimeout(timer);
  }, [refresh, load]);

  useEffect(() => {
    let cancelled = false;
    fetchProject()
      .then((data) => {
        if (!cancelled) apply(data);
      })
      .catch(() => {
        if (!cancelled) setAccess("retry");
      });
    return () => {
      cancelled = true;
      projectRead.current?.abort();
    };
  }, [fetchProject, apply]);

  const revalidate = useCallback(() => {
    apply(null, true);
    const version = accessVersion.current;
    fetchProject().then(data => apply(data)).catch(() => {
      if (version === accessVersion.current) setAccess("retry");
    });
  }, [fetchProject, apply]);

  useEffect(() => {
    const visible = () => { if (!document.hidden) revalidate(); };
    window.addEventListener("pageshow", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("pageshow", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [revalidate]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages.length]);


  const activeJobs = useMemo(
    () => jobs.filter((j) => j.status === "queued" || j.status === "running"),
    [jobs]
  );

  const lastTask = tasks[0];
  const draft = lastTask?.kind === "chat" && lastTask.status === "done"
    ? parseJson<{ proposedBrief?: string }>(lastTask.result)?.proposedBrief : undefined;
  const showDraft = typeof draft === "string" && !!draft.trim() && lastTask.id !== dismissedDraft &&
    !generations.some(generation => generation.created_at > lastTask.created_at);
  const activeTask = tasks.find(t => t.status === "queued" || t.status === "running");
  const working = Boolean(activeTask);
  const busy = sending || working || !!refresh;
  useEffect(() => {
    if (!working || refresh) return;
    let cancelled = false;
    const controller = new AbortController();
    let polling = false;
    const epoch = accessVersion.current;
    const timer = setInterval(async () => {
      if (epoch !== accessVersion.current) return;
      if (polling || required.current) return;
      polling = true;
      const sequence = ++readSequence.current;
      const version = accessVersion.current;
      try {
        const response = await fetch(`/api/projects/${id}/tasks`, {
          cache: "no-store", redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        if (cancelled || version !== accessVersion.current) return;
        if ([401, 403, 404].includes(response.status)) { apply(null); return; }
        if (sequence < appliedProgress.current || required.current) return;
        const data = await readApiResponse(response);
        if (cancelled || version !== accessVersion.current || sequence < appliedProgress.current) return;
        if (required.current) return;
        if (!Array.isArray(data.tasks)) throw new Error("No build status.");
        // Keep the observed task (and selected image) until its replacement
        // snapshot includes any job created by the worker.
        for (const task of tasks.filter(active)) {
          const next = data.tasks.find((t: BuildTask) => t.id === task.id);
          if (!next || !active(next)) {
            void load(next ? taskResult(next) : {});
            return;
          }
        }
        appliedProgress.current = sequence;
        if (typeof data.brief === "string" || data.brief === null) {
          setProject(previous => previous && { ...previous, brief: data.brief });
        }
        if (Array.isArray(data.referenceSets)) setReferenceSets(data.referenceSets);
        setTasks(data.tasks);
      } catch {
        if (!cancelled && version === accessVersion.current && !required.current && sequence >= appliedProgress.current)
          void load({});
      } finally {
        polling = false;
      }
    }, 2000);
    return () => { cancelled = true; controller.abort(); clearInterval(timer); };
  }, [working, tasks, id, apply, load, refresh]);

  useEffect(() => {
    const task = tasks[0];
    if (!task || task.status !== "done" || !task.result || completedTasks.current.has(task.id)) return;
    completedTasks.current.add(task.id);
    const result = parseJson<{preview?: MeshPreview; generation?: Generation; reviewPending?: boolean}>(task.result);
    if (!result) return;
    const version = accessVersion.current;
    Promise.resolve().then(() => {
      if (version !== accessVersion.current) return;
      const preview = result.preview as MeshPreview | undefined;
      // Task results are immutable. A direct mesh save can supersede a preview
      // without adding a later chat task, including after a page reload.
      if (preview && !preview.savedId && Date.now() - preview.created < 30 * 60_000 &&
          generations.some(g => g.id === preview.parent) &&
          !generations.some(g => g.created_at >= preview.created && g.has_stl)) {
        setMeshPreview(preview);
      }
      if (result.reviewPending && result.generation && Date.now() - task.updated_at < 7 * 60_000)
        setReviewWatch({ id: result.generation.id, until: task.updated_at + 7 * 60_000 });
    });
  }, [tasks, generations]);

  // Keep a stable cadence across progress updates. The job route also
  // reattaches the watcher after an app restart.
  const attempts = JSON.stringify(activeJobs.map(({ id, created_at }) => ({ id, created_at })));
  useEffect(() => {
    const pending: Pick<Job, "id" | "created_at">[] = JSON.parse(attempts);
    if (!pending.length || refresh || access !== "ready") return;
    const controller = new AbortController();
    const epoch = accessVersion.current;
    const stopped = () => controller.signal.aborted || epoch !== accessVersion.current;
    let polling = false;
    const timer = setInterval(async () => {
      if (stopped() || polling || required.current) return;
      polling = true;
      const sequence = ++readSequence.current;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
      try {
        const updates = new Map<string, Job>();
        for (const attempt of pending) {
          const response = await fetch(`/api/jobs/${attempt.id}`, { cache: "no-store", redirect: "error", signal });
          if (stopped()) return;
          if ([401, 403, 404].includes(response.status)) { apply(null); return; }
          const { job } = await readApiResponse(response) as { job: Job };
          if (stopped() || required.current || sequence < appliedJobs.current) return;
          if (job.id !== attempt.id || job.project_id !== id || job.created_at !== attempt.created_at)
            throw new Error("Build changed.");
          if (!active(job)) {
            void load({ jobId: job.id, terminalAttempt: job.created_at, generationId: job.generation_id });
            return;
          }
          updates.set(job.id, job);
        }
        appliedJobs.current = sequence;
        setJobs(previous => previous.map(job => updates.get(job.id) ?? job));
      } catch {
        // A bad sibling must not prevent discovery of a finished build.
        if (!stopped() && !required.current && sequence >= appliedJobs.current) void load({});
      } finally { polling = false; }
    }, 4000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [attempts, refresh, access, viewEpoch, id, load, apply]);

  useEffect(() => {
    if (!reviewWatch || access !== "ready") return;
    const epoch = accessVersion.current;
    const timer = setInterval(async () => {
      if (epoch !== accessVersion.current) return;
      if (Date.now() > reviewWatch.until) { setReviewWatch(null); return; }
      const data = await fetchProject(true).catch(() => undefined);
      if (data === undefined) return;
      if (data === null) { apply(null); setReviewWatch(null); return; }
      apply(data);
      const watched = (data.generations as Generation[]).find((g) => g.id === reviewWatch.id);
      if (!watched || (watched.review_json !== null && watched.caption !== null && watched.printability_json !== null) || Date.now() > reviewWatch.until) {
        setReviewWatch(null);
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [reviewWatch, access, fetchProject, apply]);

  const missingPreviews = generations.some(g => g.has_stl && !g.has_thumbnail);
  useEffect(() => {
    if (!missingPreviews || access !== "ready") return;
    const epoch = accessVersion.current;
    const timer = setInterval(() => {
      if (epoch !== accessVersion.current) return;
      void fetchProject(true).then(data => {
        if (data === undefined) return;
        if (data === null) { apply(null); return; }
        apply(data);
        const pending = (data.generations as Generation[]).find(g =>
          g.has_thumbnail && (!g.review_json || !g.caption || !g.printability_json)
        );
        if (pending) setReviewWatch({ id: pending.id, until: Date.now() + 7 * 60 * 1000 });
      }).catch(() => {});
    }, 10000);
    return () => clearInterval(timer);
  }, [missingPreviews, access, fetchProject, apply]);

  /** Seven minutes covers the vision client's worst case: three endpoints at 120s. */
  function watchForReview(data: { reviewPending?: boolean; generation?: Generation | null }) {
    if (data.generation?.has_stl) {
      setReviewWatch({ id: data.generation.id, until: Date.now() + 7 * 60 * 1000 });
    }
  }

  const latestGeneration = useMemo(() => {
    if (pinnedGenerationId) {
      // A missing selection must never make another STL the edit or download target.
      return generations.find(g => g.id === pinnedGenerationId) ?? null;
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

  const selectionMissing = !!pinnedGenerationId && !latestGeneration;
  const showViewer = Boolean(latestGeneration || selectionMissing || guided || (!referenceSets.length && !showDraft && !working));
  const canGenerate = methods.some(m => m.available && m.value === "generated-image");

  const lastGeneration = generations[generations.length - 1] ?? null;

  // The job that produced the selected version. Its card leaves the thread once
  // the job is done, and the reference image and conditioning report on it are
  // exactly what you need when the finished reconstruction looks wrong — so they
  // stay reachable here, attached to the version they explain.
  const sourceJob = latestGeneration
    ? (jobs.find((j) => j.generation_id === latestGeneration.id) ?? null)
    : null;
  const editReport = parseJson<OperationReport>(latestGeneration?.operation_report ?? null);
  const selectedEdit = editCaption(editReport);
  const sourceReport = parseJson<MeshReport>(sourceJob?.report_json ?? null);

  // Results only live for one uninterrupted view of these saved bytes.
  const scope = JSON.stringify([project?.owner_identity, id, latestGeneration?.id, !!latestGeneration?.scad_code, layers]);
  const [inspection, setInspection] = useState<{ scope: string; result?: StlCheck }>({ scope });
  if (inspection.scope !== scope) setInspection({ scope });
  const checked = inspection.scope === scope ? inspection.result : undefined;
  const selectedReport = checked ? { ...sourceReport, ...checked } : editReport ?? sourceReport;
  const editor = useMeshEditor(id, latestGeneration, meshPreview, setMeshPreview, child => {
    // The save receipt already includes the complete version. Invalidate older
    // reads and select it before refreshing optional project data.
    latestProjectRead.current = ++readSequence.current;
    setGenerations(previous => previous.some(item => item.id === child.id)
      ? previous.map(item => item.id === child.id ? child : item)
      : [...previous, child]);
    setPinnedGenerationId(child.id);
    void load();
  }, accessVersion);
  const version = latestGeneration ? generations.indexOf(latestGeneration) + 1 : 0;
  const review = parseJson<RenderReview>(latestGeneration?.review_json ?? null);
  const printability = parseJson<PrintabilityCritique>(
    latestGeneration?.printability_json ?? null
  );

  function renameIfFirstTurn(text: string) {
    if (!project || messages.length > 0) return;
    const version = accessVersion.current;
    const autoName = text.length > 40 ? `${text.slice(0, 40)}…` : text;
    fetch(`/api/projects/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: autoName }),
    })
      .then((r) => r.json())
      .then((d) => { if (version === accessVersion.current && d.project) setProject(d.project); })
      .catch(() => {});
  }

  async function deleteProject() {
    const version = accessVersion.current;
    setDeleting(true);
    try {
      const res = await fetch(`/api/projects/${id}`, { method: "DELETE" });
      if (version !== accessVersion.current) return;
      if (res.ok) {
        const outcome = await deletionReceipt(res);
        if (version !== accessVersion.current) return;
        apply(null);
        if (outcome === "pending") {
          setCleanupFor(id);
          setNotFound(true);
          return;
        }
        router.push("/app");
        return;
      }
      setError("Could not delete this model.");
    } catch {
      if (version === accessVersion.current) setError("Could not delete this model.");
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  async function changeModel(model: ModelChoice) {
    const version = accessVersion.current;
    if (busy) return;
    setSending(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      });
      const data = await response.json();
      if (version !== accessVersion.current) return;
      if (!response.ok) throw new Error(data.error ?? "Could not save model selection.");
      setProject(data.project);
    } catch (error) {
      if (version === accessVersion.current) setError(error instanceof Error ? error.message : "Could not save model selection.");
    } finally {
      if (version === accessVersion.current) setSending(false);
    }
  }

  function sendMessage() {
    const text = input.trim();
    if (!text || busy || selectionMissing || editor.busy) return;
    setInput("");
    void refine(text);
  }

  /** A follow-up in the thread: carries history and previous-attempt feedback. */
  async function refine(text: string) {
    if (!text) return;
    const version = accessVersion.current;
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
        body: JSON.stringify({ message: text, generationId: latestGeneration?.id }),
      });
      const data = await readApiResponse(res);
      if (version !== accessVersion.current) return;
      if (!res.ok) {
        setError(data.error ?? "Something went wrong.");
        await load();
        return;
      }
      if (data.task) {
        appliedProgress.current = ++readSequence.current;
        setTasks(prev => [data.task, ...prev.filter(t => t.id !== data.task.id)]);
        return;
      }
      setMessages((prev) => [...prev, data.assistantMessage]);
      if (data.preview) setMeshPreview(data.preview);
      if (data.generation) setGenerations((prev) => [...prev, data.generation]);
      watchForReview(data);
      if (data.modelFellBackFrom) {
        setError(
          `The ${data.modelFellBackFrom} model is unavailable here; used ${data.modelUsed} instead.`
        );
      }
      // A new build should be what you see.
      if (data.generation?.has_stl) setPinnedGenerationId(null);
      renameIfFirstTurn(text);
    } catch (error) {
      if (version === accessVersion.current) setError(requestFailure(error));
    } finally {
      if (version === accessVersion.current) setSending(false);
    }
  }

  async function checkImageRequest(intent: ImageIntent) {
    const version = accessVersion.current;
    const sequence = ++readSequence.current;
    const current = () => version === accessVersion.current && sequence >= appliedProgress.current &&
      pendingImages(id)?.id === intent.id;
    setChecking(true);
    setResend(null);
    setReceiptMessage("");
    try {
      const response = await fetch(`/api/projects/${id}/tasks?requestId=${intent.id}`, {
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000),
      });
      if (version !== accessVersion.current) return;
      if ([401, 403, 404].includes(response.status)) { apply(null); return; }
      const result = await readApiResponse(response);
      if (!current()) return;
      if (!Array.isArray(result.tasks) || !Array.isArray(result.referenceSets)) throw new Error();
      if (isImageReceipt(result.receipt, id)) {
        clearImages(id, intent);
        setUnconfirmed(null);
        appliedProgress.current = sequence;
        setTasks(result.tasks);
        setReferenceSets(result.referenceSets);
        setProject(previous => previous && { ...previous, brief: result.brief });
        if (result.receipt.status === "error") setError(result.receipt.error || "The image request failed.");
        await load();
        return;
      }
      if (result.receipt !== null) throw new Error();
      const latest = result.tasks[0];
      if ((latest?.id ?? "none") !== intent.previous) {
        // Newer work supersedes the submission's precondition. A delayed
        // arrival must now be rejected by the server under the same lock.
        appliedProgress.current = sequence;
        setTasks(result.tasks);
        setReferenceSets(result.referenceSets);
        setProject(previous => previous && { ...previous, brief: result.brief });
        clearImages(id, intent);
        setUnconfirmed(null);
        setError("The project changed. Review the latest results before ordering images.");
        return;
      }
      const offer = latest?.kind === "chat" && latest.status === "done"
        ? parseJson<{ proposedBrief?: string }>(latest.result)?.proposedBrief : null;
      const orders: ImageOrder[] = [];
      if (offer) orders.push({ message: offer, draftTaskId: latest.id, model: intent.model });
      if (typeof result.brief === "string") orders.push({ message: result.brief, model: intent.model });
      for (const order of orders) {
        if (await sameOrder(intent, order)) {
          if (!current()) return;
          setResend(order);
          setReceiptMessage("No confirmation yet. Resending can start a paid request if the first one never arrived.");
          return;
        }
      }
      if (current()) setReceiptMessage("The brief or model changed. Check the original request again before ordering more images.");
    } catch {
      if (current()) setReceiptMessage("Status unavailable. Try checking again in a moment.");
    } finally {
      if (version === accessVersion.current) setChecking(false);
    }
  }

  async function generateImages(brief: string, draftTaskId?: string, retry?: ImageIntent) {
    if (!project || busy || checking || activeJobs.length || !canGenerate || !brief.trim() || (unconfirmed && !retry)) return;
    const version = accessVersion.current;
    setError(null);
    setSending(true);
    setResend(null);
    setReceiptMessage("");
    try {
      const result = await submitImages(id, {message: brief, draftTaskId, model: retry?.model ?? project.model}, lastTask?.id ?? "none", retry);
      if (version !== accessVersion.current) return;
      if (result.pending) {
        setUnconfirmed(result.pending);
        await checkImageRequest(result.pending);
        return;
      }
      setUnconfirmed(null);
      if (result.task) {
        if (draftTaskId) dismissDraft(draftTaskId);
        const receipt = result.task;
        appliedProgress.current = ++readSequence.current;
        setTasks(prev => [receipt, ...prev.filter(t => t.id !== receipt.id)]);
      } else {
        setError(result.rejected ?? "Could not request images.");
      }
      await load();
    } catch (error) {
      if (version === accessVersion.current) setError(requestFailure(error));
    } finally {
      if (version === accessVersion.current) setSending(false);
    }
  }

  async function selectReference(candidateId: string) {
    if (busy || activeJobs.length) return;
    const version = accessVersion.current;
    const uncertain = { candidateId, beforeSelection: lastTask?.id ?? null };
    setSubmittingId(candidateId);
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${id}/generate`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "generated-image", candidateId }),
      });
      if (version !== accessVersion.current) return;
      if (res.status === 401 || res.status === 403) { apply(null); return; }
      const data = await res.json();
      if (version !== accessVersion.current) return;
      if (res.ok && data?.task?.id) {
        appliedProgress.current = ++readSequence.current;
        setTasks(prev => [{ ...data.task, candidateId }, ...prev.filter(t => t.id !== data.task.id)]);
      } else if (res.status >= 400 && res.status < 500) {
        setError(data?.error || "Couldn’t use that image.");
      }
      await load(res.ok && data?.task?.id || (res.status >= 400 && res.status < 500)
        ? { candidateId } : uncertain);
    } catch {
      // An accepted selection may have lost its acknowledgement. Reconcile
      // via GET even after the original submitting state is released.
      if (version === accessVersion.current) await load(uncertain);
    } finally {
      if (version === accessVersion.current) {
        setSubmittingId(null);
        setSending(false);
      }
    }
  }

  async function uploadImage(file: File, mode: "auto" | "trellis") {
    const version = accessVersion.current;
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
      const data = await readApiResponse(res);
      if (version !== accessVersion.current) return;
      if (!res.ok) {
        setError(data.error ?? "The image could not be processed.");
        return;
      }
      if (data.task) {
        appliedProgress.current = ++readSequence.current;
        setTasks(prev => [data.task, ...prev.filter(t => t.id !== data.task.id)]);
      }
      // Either path may have added messages, a generation, or a job.
      watchForReview(data);
      await load();
      if (version === accessVersion.current) renameIfFirstTurn(instruction || file.name);
    } catch (error) {
      if (version === accessVersion.current) setError(requestFailure(error));
    } finally {
      if (version === accessVersion.current) setSending(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  if (access === "checking" || access === "retry") {
    return <main className="m-auto p-6 text-center">
      <p role="status">{access === "checking" ? "Checking access…" : "Couldn’t refresh this model."}</p>
      {access === "retry" && <button type="button" className="mt-3 min-h-11 rounded-md border border-border px-4" onClick={revalidate}>Try again</button>}
    </main>;
  }

  if (notFound) {
    return (
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center px-6 py-10 text-center">
        <p className="text-neutral-300" role="status">{cleanupFor === id ? cleanupMessage : "This model is unavailable."}</p>
        <Link
          href="/app"
          className="mt-4 text-sm text-accent hover:underline"
        >
          Back to gallery
        </Link>
      </main>
    );
  }

  const chosenJob = activeJobs.find(job => referenceSets.some(set =>
    set.job_id === job.id && set.candidates.some(c => c.id === set.selected_id)
  ));
  const compactHeader = !latestGeneration && !!referenceSets.length;
  const projectView = (
    <div role="group" aria-label="Project view" className="flex flex-wrap gap-2">
      <button aria-pressed={!guided} onClick={() => setGuided(false)} className="rounded border border-border px-3 py-2 text-xs aria-pressed:border-accent aria-pressed:text-accent">Expert</button>
      <button aria-pressed={guided} onClick={() => setGuided(true)} className="rounded border border-border px-3 py-2 text-xs aria-pressed:border-accent aria-pressed:text-accent">Guided inspection</button>
    </div>
  );

  return (
    <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col px-3 py-3 sm:px-6 sm:py-5">
      <header className="mb-3 flex flex-wrap items-center gap-2 max-sm:[&>[role=group]]:order-last max-sm:[&>[role=group]]:w-full">
        <Link
          href="/app"
          className="text-sm text-neutral-400 hover:text-neutral-200"
        >
          ← Gallery
        </Link>
        <h1 className="min-w-0 max-w-[calc(100%-11rem)] truncate text-lg font-medium sm:max-w-full">{project?.name ?? "Loading…"}</h1>
        {(latestGeneration?.source === "trellis" || latestGeneration?.source === "imported") && (
          <span className="hidden sm:inline max-w-full break-words rounded-full border border-border bg-surface-2 px-2 py-0.5 text-xs text-neutral-400">
            {latestGeneration?.source === "imported" ? "Imported STL" : "reconstructed"}
          </span>
        )}

        {!compactHeader && projectView}
        <details className="relative ml-auto text-sm">
          <summary className="cursor-pointer px-2 py-2 text-neutral-400">More</summary>
          <div className="absolute right-0 z-20 flex w-60 flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-3 shadow-xl">
          {compactHeader && projectView}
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
        </details>
      </header>
      {showViewer && showDraft && <a href="#image-brief" className="mb-3 self-start rounded-md border border-border px-3 py-2 text-sm text-accent">Review image draft ↓</a>}
      {unconfirmed && <section role="alert" className="mb-4 space-y-2 rounded-xl border border-amber-700/60 bg-amber-950/20 p-4 text-sm text-amber-100">
        <p>We couldn’t confirm your paid image request. It may still be running.</p>
        {receiptMessage && <p>{receiptMessage}</p>}
        {resend && <p className="max-h-28 overflow-auto whitespace-pre-wrap break-words text-neutral-200">{resend.message}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="min-h-11 rounded border border-current px-3 disabled:opacity-50" disabled={checking || sending}
            onClick={() => void checkImageRequest(unconfirmed)}>{checking ? "Checking…" : "Check status"}</button>
          {resend && canGenerate && <button type="button" disabled={busy || checking || activeJobs.length > 0}
            className="min-h-11 underline disabled:opacity-50" onClick={() => void generateImages(resend.message, resend.draftTaskId, unconfirmed)}>Resend same paid request</button>}
        </div>
      </section>}
      {refresh && <div role="status" className="mb-2 flex flex-wrap items-center gap-x-3 text-sm">
        {refresh.checking ? "Checking build status…" :
          refresh.missing ? "No selection confirmed yet." :
          refresh.expected.generationId ? "Build finished. Couldn’t load the version." : "Can’t confirm progress."}
        {!refresh.checking && <button type="button" className="min-h-11 text-accent underline"
          onClick={() => void load()}>{refresh.expected.generationId ? "Refresh versions" : "Check build status"}</button>}
        {refresh.missing && refresh.failures > 3 && <button type="button"
          className="min-h-11 underline" onClick={() => {
            required.current = null;
            setRefresh(null);
          }}>Back to images</button>}
      </div>}
      <ReferenceChoices sourceJobId={sourceJob?.id} refreshing={!!refresh} projectId={id} brief={project?.brief} task={activeTask} submittingId={submittingId ?? refresh?.expected.candidateId} activeJob={chosenJob} sets={referenceSets} busy={busy || activeJobs.length > 0} canGenerate={canGenerate && !showDraft && !unconfirmed && !refresh} onSelect={candidateId=>void selectReference(candidateId)} onGenerate={brief=>void generateImages(brief)} />

      <div className={showViewer ? "grid flex-1 grid-cols-1 content-start gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" : "mx-auto w-full max-w-3xl"}>
        {showViewer && (
        <section className="flex min-w-0 flex-col self-start rounded-xl border border-border bg-surface lg:sticky lg:top-4">
          <div className="shrink-0 overflow-hidden rounded-t-xl">
            {selectionMissing ? (
              <div role="alert" className="p-4 text-sm">
                <p>The selected version is unavailable. Refresh or select a saved version.</p>
                <button type="button" className="min-h-11 underline" onClick={() => void load()}>Refresh versions</button>
              </div>
            ) : <ModelViewer key={scope}
              checkTarget={latestGeneration?.has_stl ? {
                id: latestGeneration.id, version, disabled: !!meshPreview || editor.busy,
                // A fresh STL check cannot compare the edited shape with its parent.
                openingRisk: editReport?.operation === "thicken" && !!editReport.thicken &&
                  editReport.thicken.genus_before > editReport.thicken.genus_after,
                onResult: result => setInspection({ scope, result }),
              } : undefined}
              layerVersion={layers && latestGeneration ? { id: latestGeneration.id, version } : undefined}
              report={selectedReport ?? undefined}
              repair={editor.repair}
              thicken={suggestThickening(checked) ? editor.thicken : null}
              showMeasurements
              url={latestGeneration ? `/api/files/${latestGeneration.id}/stl?private=1` : null}
              colorUrl={latestGeneration?.scad_code ? `/api/files/${latestGeneration.id}/preview` : undefined}
            />}
          </div>
          <div className="min-w-0">
          {(versions.length > 1 || selectionMissing) && (
            <div className="border-t border-border px-4 py-2">
              <p className="mb-1.5 text-[10px] uppercase tracking-wide text-neutral-500">
                Versions · {versions.length}
                {selectedEdit && <span className="ml-3 text-xs normal-case tracking-normal text-neutral-300">
                  Version {version} · {selectedEdit}
                </span>}
              </p>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {versions.map((v) => {
                  const selected = v.id === latestGeneration?.id;
                  const label = editCaption(parseJson<OperationReport>(v.operation_report)) ??
                    (v.operation_report ? "Mesh edit" : METHOD_BADGE[v.method] ?? v.method);
                  return (
                    <button
                      key={v.id}
                      onClick={() => setPinnedGenerationId(v.id)}
                      aria-pressed={selected}
                      aria-label={`Version ${generations.indexOf(v) + 1}, ${label}`}
                      title={`${label} · ${new Date(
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
                        Version {generations.indexOf(v) + 1}
                      </span>
                      <span className="block px-1 pb-1 text-[9px] text-neutral-500">{new Date(v.created_at).toLocaleDateString()}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
            {!latestGeneration && <span className="text-xs text-neutral-400">
              {selectionMissing ? "Choose a saved version" : lastGeneration?.error ? "Last generation failed to compile" : "No saved STL yet"}
            </span>}
            {meshPreview && latestGeneration && <span role="status" className="text-xs text-amber-300">Download includes only the saved version.</span>}
            <div className="ml-auto flex flex-wrap gap-3">
              {latestGeneration?.scad_code && <button
                onClick={() => setShowCode((v) => !v)}
                disabled={!latestGeneration?.scad_code}
                className="text-xs text-neutral-400 hover:text-neutral-200 disabled:opacity-40"
              >
                {showCode ? "Hide code" : "View code"}
              </button>}
              {latestGeneration?.has_stl && (
                <a
                  href={`/api/files/${latestGeneration.id}/stl?private=1`}
                  className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white"
                >
                  Download STL · Version {version}
                </a>
              )}
            </div>
          </div>
          </div>
        </section>
        )}
        <div key={viewEpoch} className="min-w-0 space-y-3">
        {showViewer && <section className="overflow-hidden rounded-xl border border-border bg-surface">
          <GuidedInspection active={guided} project={project} generation={latestGeneration} version={version}>
          <MeshTools version={version} quality={selectedReport?.quality} alternateView={guided ? "Expert" : "Guided inspection"} onToggleView={() => setGuided(value => !value)} onSelectSource={setPinnedGenerationId} projectId={id} generation={latestGeneration} preview={meshPreview} onPreview={setMeshPreview} editor={editor} />
          {editReport && <div className="px-4 pb-2"><OperationReportView key={latestGeneration?.id} report={editReport} saved/></div>}
          <EngineeringReview key={latestGeneration?.id} projectId={id} generation={latestGeneration} busy={busy} onQueued={task => {
            if (viewEpoch !== accessVersion.current) return;
            appliedProgress.current = ++readSequence.current;
            setTasks(previous => [task, ...previous.filter(t => t.id !== task.id)]);
          }} />
          </GuidedInspection>
          {latestGeneration && <details key={latestGeneration.id} className="border-t border-border px-4 py-3 text-xs text-neutral-300">
            <summary className="cursor-pointer text-sm">Version details</summary>
            <p className="mt-2 break-all">Version {version} · {new Date(latestGeneration.created_at).toLocaleString()} · {latestGeneration.id}</p>
            {latestGeneration.raw_available === 1 && <p>Original TRELLIS model available for repair and smoothing.</p>}
          {/* The SELECTED version's source, like the viewer and the download
              beside it — not the newest generation's, which may be a mesh with
              no source at all while an older scripted version is on screen. */}
          <ModelProvenance value={latestGeneration?.model_attribution ?? null} />
          {latestGeneration && !latestGeneration.has_thumbnail && <p role="status" className="border-t border-border px-4 py-3 text-xs text-amber-300">
            STL ready. Preview unavailable; visual checks have not run. The server will retry the preview automatically.
          </p>}
          </details>}
          {showCode && latestGeneration?.scad_code && (
            <pre className="max-h-64 overflow-auto border-t border-border bg-black/30 p-4 text-xs text-neutral-300">
              {latestGeneration.scad_code}
            </pre>
          )}

          {sourceJob && (
            <details key={sourceJob.id} className="border-t border-border px-4 py-3 text-xs">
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
                  {sourceReport.export_mode && <p>Export · {sourceReport.export_mode}</p>}
                  <ul className="space-y-0.5">
                    {sourceReport.rungs.map((rung, i) => (
                      <li key={`${rung.name}-${i}`}>
                        <span className="text-neutral-300">{rung.name}</span>: {rung.result}
                        {rung.detail ? ` — ${rung.detail}` : ""}
                      </li>
                    ))}
                  </ul>
                  {sourceReport.refused && (
                    <p className="text-amber-400">Repair note · {sourceReport.refused}</p>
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
                    <span className={review.matches ? "text-neutral-200" : "text-amber-400"}>
                      {review.matches ? "visible features appear consistent" : "possible mismatch"}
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
        </section>}
        <section aria-label="Conversation" className="flex min-w-0 flex-col rounded-xl border border-border bg-surface">
          <div ref={scrollRef} className="max-h-[55dvh] space-y-3 overflow-y-auto overscroll-contain empty:hidden p-4">
            {!latestGeneration && messages.length === 0 && !referenceSets.length && (
              <p className="text-sm text-neutral-400">Describe your idea or attach a photo.</p>
            )}
            {messages.map((m, index) => index === messages.length - 1 && m.role === "user" &&
              m.content === `[Reference choices] ${referenceSets[0]?.brief}` ? null : (
              <div
                key={m.id}
                className={`max-w-[95%] min-w-0 break-words rounded-lg px-3 py-2 text-sm ${
                  m.role === "user"
                    ? "ml-auto bg-accent text-white"
                    : "bg-surface-2 text-neutral-200"
                }`}
              >
                <MessageContent role={m.role} content={m.role === "user" && referenceSets.some(set =>
                  m.content === `[Reference choices] ${set.brief}`)
                  ? m.content.slice("[Reference choices] ".length) : m.content} />
                <ModelProvenance value={m.model_attribution} />
              </div>
            ))}

            {jobs
              .filter((j) => j.status !== "done" && j.id !== chosenJob?.id)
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
                        : "Your image → 3D"}{" "}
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
                    <JobTiming job={job} />
                    {job.status === "error" && <button type="button" disabled={busy} className="mt-2 rounded border border-border px-3 py-2" onClick={async () => {
                      const version = accessVersion.current;
                      setError(null);
                      setSending(true);
                      try {
                        const response = await fetch(`/api/jobs/${job.id}/retry`, {
                          method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
                        });
                        if (version !== accessVersion.current) return;
                        if ([401, 403, 404].includes(response.status)) { apply(null); return; }
                        const result = await response.json();
                        if (version !== accessVersion.current) return;
                        if (!response.ok) setError(result?.error || "Retry unavailable.");
                        await load(result.job ? { jobId: result.job.id, generationId: result.job.generation_id } : {});
                      } catch {
                        if (version === accessVersion.current) await load({});
                      } finally {
                        if (version === accessVersion.current) setSending(false);
                      }
                    }}>{job.stage === COLLECTION_HELD ? "Retry download" : "Retry saved reference"}</button>}
                    {job.error && <p className="mt-1 text-red-400">{job.error}</p>}
                    {report?.refused && (
                      <p className="mt-1 text-amber-400">Repair stopped. {report.refused}</p>
                    )}
                  </div>
                );
              })}

            {busy && !refresh && !activeTask?.candidateId && !submittingId && <div role="status" className="text-sm text-neutral-300">
              {activeTask ? <>
                {activeTask.status === "queued" ? "Queued" : "Processing"} · You can leave and return
                <RequestTiming createdAt={activeTask.created_at} />
              </> : "Submitting…"}
            </div>}
            {!working && tasks[0]?.status === "error" && (
              <p role="alert" className="text-sm text-red-400">{tasks[0].error}</p>
            )}
            {error && <div className="text-xs text-red-400">{error}</div>}
          </div>

          {showDraft && draft && (
            <section id="image-brief" tabIndex={-1} aria-label="Review image brief" className="space-y-2 border-t border-border p-3 text-sm">
              <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-neutral-300">{draft}</p>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" disabled={busy || !!unconfirmed || !canGenerate || activeJobs.length > 0}
                  onClick={() => void generateImages(draft, lastTask.id)}
                  className="rounded-lg bg-accent px-3 py-2 text-white disabled:opacity-50">Generate 3 paid images</button>
                <button type="button" disabled={busy} onClick={() => dismissDraft(lastTask.id)}>Dismiss</button>
                {!canGenerate && <span>Image generation unavailable</span>}
              </div>
            </section>
          )}

          {pendingImage && (
            <div className="space-y-2 border-t border-border bg-surface-2/50 p-3">
              <p className="truncate text-xs text-neutral-300">
                📎 {pendingImage.name}{" "}
                <span className="text-neutral-500">
                  ({Math.round(pendingImage.size / 1024)} KB)
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void uploadImage(pendingImage, "auto")}
                  disabled={busy}
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  Build from image
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingImage(null);
                    if (fileRef.current) fileRef.current.value = "";
                  }}
                  disabled={busy}
                  className="text-xs text-neutral-400 hover:text-neutral-200 disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>

            </div>
          )}

          <div className="flex flex-wrap items-start gap-3 border-t border-border p-3 text-xs">
            {project && (
              <details className="min-w-0 flex-1">
                <summary className="cursor-pointer text-neutral-300">Chat model</summary>
                <div className="mt-2">
                  <ModelSelector models={models} value={project.model} onChange={(value) => void changeModel(value)} disabled={busy} />
                </div>
              </details>
            )}
            {!unconfirmed && !showDraft && !referenceSets.length && canGenerate && project?.brief && (
              <div className="w-full space-y-2">
                <p className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-sm text-neutral-300">Current brief · {project.brief}</p>
                <button type="button" disabled={busy || activeJobs.length > 0} className="text-accent disabled:opacity-50" onClick={() => void generateImages(project.brief ?? "")}>
                  Generate 3 paid images
                </button>
              </div>
            )}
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
              disabled={busy}
              title="Attach a photo or sketch"
              aria-label="Attach a photo or sketch"
              className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-neutral-300 hover:border-accent disabled:opacity-50"
            >
              📎
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Describe the part or a change to make…"
              aria-label="Describe a part or change"
              className="min-w-0 flex-1 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={busy || selectionMissing || editor.busy || !input.trim()}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Send
            </button>
          </form>
        </section>
        </div>
      </div>
    </main>
  );
}

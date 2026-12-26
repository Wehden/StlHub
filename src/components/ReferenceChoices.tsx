"use client";

import { useRef, useState } from "react";
import type { Job } from "@/lib/types";
import { JobTiming, RequestTiming } from "./JobTiming";
import type { BuildTask } from "@/lib/buildTasks";
import type { ReferenceSet } from "@/lib/referenceChoices";

type Props = {
  projectId: string;
  sets: ReferenceSet[];
  busy: boolean;
  canGenerate?: boolean;
  onSelect: (id: string) => void;
  brief?: string | null;
  activeJob?: Job;
  refreshing?: boolean;
  sourceJobId?: string | null;
  task?: BuildTask;
  submittingId?: string | null;
  onGenerate: (brief: string) => void;
};

export default function ReferenceChoices({ refreshing, sourceJobId, projectId, sets, brief, activeJob, task, submittingId, busy, canGenerate = true, onSelect, onGenerate }: Props) {
  const [view, setView] = useState<{ latest: string; id: string } | null>(null);
  const [inspecting, setInspecting] = useState<{ setId: string; id: string } | null>(null);
  const [zoomError, setZoomError] = useState<string | null>(null);
  const [showing, setShowing] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [attempts, setAttempts] = useState<Record<string, number>>({});
  const dialog = useRef<HTMLDialogElement>(null);
  const latest = sets[0];
  const pendingId = task?.candidateId ?? submittingId;
  const pendingSet = pendingId && sets.find(s => s.candidates.some(c => c.id === pendingId));
  const activeSet = activeJob && sets.find(s => s.job_id === activeJob.id);
  const waitingForImages = task?.kind === "generate" && !pendingId && latest?.status !== "generating";
  const returnLink = <a className="underline underline-offset-4" href="/app">Return to projects</a>;
  const waiting = waitingForImages && (
    <p role="status" className="mb-3 text-sm text-neutral-300">
      {task.status === "queued" ? "Image request queued" : "Preparing image choices"}
      <RequestTiming createdAt={task.created_at} /> · Work continues if you leave. {returnLink}
    </p>
  );
  if (!latest) return waiting || null;
  const set = activeSet || pendingSet || (view?.latest === latest.id && sets.find(s => s.id === view.id)) || latest;
  const selected = set.candidates.find(c => c.id === (set.selected_id ?? pendingId));
  const position = selected ? set.candidates.indexOf(selected) + 1 : 0;
  const generating = set.status === "generating";
  const completed = set.candidates.filter(c => c.status !== "pending").length;
  const available = set.candidates.some(c => c.status === "ready");
  const src = (id: string) => `/api/projects/${projectId}/references/${id}${attempts[id] ? "?retry=" + attempts[id] : ""}`;
  const current = set.candidates.find(c => c.id === showing) ?? selected ??
    set.candidates.find(c => c.status === "ready") ?? set.candidates[0];
  const ready = set.candidates.filter(c => c.status === "ready" && !failed.has(c.id) && loaded.has(src(c.id)));
  function move(delta: number) {
    if (!focus || ready.length < 2) return;
    const next = ready[(ready.indexOf(focus) + delta + ready.length) % ready.length];
    setZoomError(null);
    setInspecting({ setId:set.id, id:next.id });
    setShowing(next.id);
  }

  const focus = inspecting?.setId === set.id ? set.candidates.find(c => c.id === inspecting.id && c.status === "ready") : null;
  const pending = !!(pendingSet || activeSet);
  const matchesVersion = !!sourceJobId && sourceJobId === set.job_id;
  const actions = (
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
        {!pending && canGenerate && brief && set.id === latest.id && latest.status !== "generating" && latest.status !== "starting" && (
          <div className="ml-auto max-w-full">
            {brief !== set.brief && <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-sm">Current brief · {brief}</p>}
            <button type="button" disabled={busy} onClick={() => onGenerate(brief)} className="ml-auto min-h-10 text-neutral-300 underline underline-offset-4 disabled:opacity-40">Generate 3 more paid images</button>
          </div>
        )}
      </div>
  );
  const grid = (
    <>
      <p className="my-3 max-h-28 overflow-auto whitespace-pre-wrap break-words text-sm text-neutral-300">{set.brief}</p>
      {available && set.candidates.length > 1 && <div role="group" aria-label="Compare images" className="mb-2 grid grid-cols-3 gap-2 sm:hidden">
        {set.candidates.map((c, i) => (
          <button key={c.id} aria-label={`Show image ${i + 1}${c.status === "ready" && !failed.has(c.id) ? "" : c.status === "pending" ? ", generating" : ", unavailable"}`}
            type="button" aria-pressed={current?.id === c.id} onClick={() => setShowing(c.id)}
            className="flex min-h-12 min-w-0 justify-center overflow-hidden rounded-lg border-2 border-transparent bg-surface text-xs aria-pressed:border-accent">
            {c.status === "ready" && !failed.has(c.id) ?
              // eslint-disable-next-line @next/next/no-img-element
              <img className="h-16 w-full object-contain" src={src(c.id)} alt=""/> :
              <span className="self-center break-words">{i+1} · {c.status === "pending" ? "Waiting" : "Failed"}</span>}
          </button>
        ))}
      </div>}
      <div className="grid gap-3 sm:grid-cols-3">
        {set.candidates.map((c, index) => (
          <article key={c.id} className={`${available && c.id !== current?.id ? "hidden sm:flex" : "flex"} min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3`}>
            <h3 className="text-sm font-medium">Image {index + 1}</h3>
            {failed.has(c.id) ? <div role="alert" className="my-auto text-sm">
              <p>Image unavailable.</p>
              <button type="button" className="min-h-11 underline" onClick={() => {
                setAttempts(prev => ({ ...prev,[c.id]:(prev[c.id] ?? 0) + 1 }));
                setFailed(prev => { const next = new Set(prev); next.delete(c.id); return next; });
              }}>Reload image {index+1}</button>
            </div> : c.status === "ready" ? <>
              <button type="button" aria-label={`Enlarge image ${index + 1}`} aria-haspopup="dialog" disabled={!loaded.has(src(c.id))} data-image={c.id}
                className="group relative cursor-zoom-in rounded-lg bg-black/20"
                onClick={() => { setInspecting({ setId:set.id, id:c.id }); dialog.current?.showModal(); }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img key={src(c.id)} className="aspect-square max-h-[35dvh] w-full rounded-lg object-contain sm:max-h-none"
                  src={src(c.id)} alt={`Reference image ${index + 1}`}
                  onLoad={event => {
                    if (event.currentTarget.naturalWidth > 0) setLoaded(prev => new Set(prev).add(src(c.id)));
                  }}
                  onError={() => setFailed(prev => new Set(prev).add(c.id))} />
                <span aria-hidden className="absolute bottom-2 right-2 rounded bg-black/70 p-1.5 text-xs text-white group-hover:bg-black">Enlarge</span>
              </button>
              {(!selected || selected.id === c.id) && <button type="button" onClick={() => onSelect(c.id)}
                disabled={!loaded.has(src(c.id)) || busy || set.status !== "ready" || !!selected}
                className="mt-auto min-h-11 rounded-lg border border-accent px-3 py-2 text-sm text-accent disabled:opacity-60">
                {selected ? "Selected for 3D build" : `Build 3D from image ${index + 1}`}
              </button>}
            </> : <p role="status" className="my-auto break-words py-4 text-sm text-neutral-300">{c.error || "Generating image…"}</p>}
            <details className="text-xs text-neutral-300">
              <summary className="cursor-pointer py-1">Model details</summary>
              <p className="break-words">{c.model}</p>
              {c.note && <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words">{c.note}</p>}
            </details>
          </article>
        ))}
      </div>
    </>
  );

  return (
    <section aria-label="Reference image choices" className={`mb-3 rounded-xl border border-border bg-surface-2 ${selected ? "px-3 py-1.5" : "p-4"}`}>
      <dialog key={set.id} ref={dialog} aria-label="Image preview" onClose={() => {
        setZoomError(null);
        setInspecting(null);
        if (focus) dialog.current?.parentElement?.querySelector<HTMLButtonElement>(
          `button[data-image="${CSS.escape(focus.id)}"]`,
        )?.focus();
      }}
        onKeyDown={e => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            move(e.key === "ArrowRight" ? 1 : -1);
          }
        }}
        className="m-auto max-h-[94dvh] w-[min(94vw,70rem)] rounded-2xl border border-border bg-surface p-3 text-white backdrop:bg-black/80">
        <div className="mb-2 flex items-center justify-between">
          <span aria-live="polite">{focus ? `Image ${set.candidates.indexOf(focus) + 1}` : "Preview unavailable"}</span>
          <button type="button" className="min-h-11 rounded-lg border border-border px-4" onClick={() => dialog.current?.close()}>Close preview</button>
        </div>
        {focus && (zoomError === focus.id ? <p role="alert">Couldn’t load the larger image. Close and try again.</p> :
          // eslint-disable-next-line @next/next/no-img-element
          <img key={focus.id} className="mx-auto max-h-[min(75dvh,calc(94dvh-9rem))] object-contain" alt="Enlarged reference" src={src(focus.id)} onError={() => setZoomError(focus.id)} />)}
        {ready.length > 1 && <div className="mt-2 flex justify-center gap-4">
          <button type="button" className="min-h-11 rounded border border-border px-3" onClick={() => move(-1)}>Previous image</button>
          <button type="button" className="min-h-11 rounded border border-border px-3" onClick={() => move(1)}>Next image</button>
        </div>}
      </dialog>
      {waiting}
      {sets.length > 1 && !pending && <label className="mb-1 flex flex-wrap items-center gap-2 text-sm">Recent proposals
        <select className="min-h-11 max-w-full rounded border border-border bg-surface p-2" value={set.id}
          onChange={e => setView({ latest: latest.id, id: e.target.value })}>
          {sets.map((s, i) => <option key={s.id} value={s.id}>{i ? `Set ${sets.length - i}` : "Latest"} · {s.candidates.filter(c => c.status === "ready").length} ready</option>)}
        </select>
      </label>}
      {selected && pending && !refreshing && (
        <p role="status" className="mt-1 text-sm font-medium text-accent">
          Image {position} · {activeSet ? (activeJob?.status === "queued" ? "Queued" : "Building in 3D") : task?.status === "queued" ? "Selection queued" : "Submitting selection"}
          {!activeSet && task && <RequestTiming createdAt={task.created_at} />}
        </p>
      )}
      {selected ? (
        <details key={set.id + selected.id}>
          <summary className="cursor-pointer text-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="mx-2 inline-block h-11 w-11 rounded object-contain" src={src(selected.id)} alt={`Selected image ${position} from ${selected.model}`} />
            {pending && !refreshing ? "View references" : matchesVersion || pending
              ? `Image ${position} · View references`
              : `${set === latest ? "Latest" : "Earlier"} images · View references`}
          </summary>
          {grid}
          {actions}
        </details>
      ) : <>
        <h2 className="text-lg font-medium" aria-live="polite">
          {generating ? `Creating images · ${completed} of ${set.candidates.length} finished` : available ? "Choose one image to build" : "No images available"}
        </h2>
        {generating ? <p className="text-sm text-neutral-300">Choose once all results are in. Work continues if you leave.{task && <RequestTiming createdAt={task.created_at} />} {returnLink}</p>
          : available ? <p className="text-sm text-neutral-300">Longest side ≈ 60 mm. Resize after building.</p>
          : <p role="alert" className="text-sm text-amber-300">No images were generated. Review the errors before trying again.</p>}
        {grid}
        {actions}
      </>}
      {!refreshing && activeSet && activeJob && <div className="mt-2 text-sm">
        {activeJob.stage && activeJob.stage.toLowerCase() !== activeJob.status && <p>{activeJob.stage}</p>}
        {activeJob.status === "running" && <progress aria-label="Build progress" className="block h-1 w-full accent-accent"
          max={1} value={activeJob.progress || undefined} />}
        <JobTiming job={activeJob} />
        {activeJob.error && <p role="alert" className="text-amber-300">{activeJob.error}</p>}
        <p className="mt-1 text-neutral-300">You can leave and return.</p>
      </div>}
      {set.status === "starting" && <p role="status" className="text-sm text-amber-300">Selection recorded. Check build status before retrying.</p>}
    </section>
  );
}

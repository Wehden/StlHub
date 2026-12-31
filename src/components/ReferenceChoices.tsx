"use client";

import { useState } from "react";
import { RequestTiming } from "./JobTiming";
import type { BuildTask } from "@/lib/buildTasks";
import type { ReferenceSet } from "@/lib/referenceChoices";

type Props = {
  projectId: string;
  sets: ReferenceSet[];
  busy: boolean;
  canGenerate?: boolean;
  onSelect: (id: string) => void;
  brief?: string | null;
  activeJobId?: string;
  task?: BuildTask;
  submittingId?: string | null;
  onGenerate: (brief: string) => void;
};

export default function ReferenceChoices({ projectId, sets, brief, activeJobId, task, submittingId, busy, canGenerate = true, onSelect, onGenerate }: Props) {
  const [view, setView] = useState<{ latest: string; id: string } | null>(null);
  const latest = sets[0];
  const pendingId = task?.candidateId ?? submittingId;
  const pendingSet = pendingId && sets.find(s => s.candidates.some(c => c.id === pendingId));
  const activeSet = activeJobId && sets.find(s => s.job_id === activeJobId);
  const waitingForImages = task?.kind === "generate" && !pendingId && latest?.status !== "generating";
  const waiting = waitingForImages && (
    <p role="status" className="mb-3 text-sm text-neutral-300">
      {task.status === "queued" ? "Image request queued" : "Preparing image choices"}
      <RequestTiming createdAt={task.created_at} /> · You can leave and return.
    </p>
  );
  if (!latest) return waiting || null;
  const set = pendingSet || activeSet || (view?.latest === latest.id && sets.find(s => s.id === view.id)) || latest;
  const selected = set.candidates.find(c => c.id === (set.selected_id ?? pendingId));
  const position = selected ? set.candidates.indexOf(selected) + 1 : 0;
  const generating = set.status === "generating";
  const completed = set.candidates.filter(c => c.status !== "pending").length;
  const available = set.candidates.some(c => c.status === "ready");
  const src = (id: string) => `/api/projects/${projectId}/references/${id}`;
  const grid = (
    <>
      <p className="my-3 whitespace-pre-wrap break-words text-sm text-neutral-300">{set.brief}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {set.candidates.map((c, index) => (
          <article key={c.id} className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3">
            <h3 className="break-words text-xs text-neutral-400">
              <span className="mr-2 font-medium text-white">Image {index + 1}</span>{c.model}
            </h3>
            {c.status === "ready" ? <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="aspect-square w-full rounded-lg bg-black/20 object-contain" src={src(c.id)} alt={`Reference proposal from ${c.model}`} />
              {c.note && <details className="text-xs text-neutral-300"><summary className="cursor-pointer">Model notes</summary><p className="max-h-32 overflow-auto whitespace-pre-wrap break-words">{c.note}</p></details>}
              {(!selected || selected.id === c.id) && <button type="button" onClick={() => onSelect(c.id)}
                disabled={busy || set.status !== "ready" || !!selected}
                className="mt-auto min-h-11 rounded-lg border border-accent px-3 py-2 text-sm text-accent disabled:opacity-60">
                {selected ? "Selected for 3D build" : "Build this image"}
              </button>}
            </> : <p role="status" className="my-auto break-words py-4 text-sm text-neutral-300">{c.error || "Generating image…"}</p>}
          </article>
        ))}
      </div>
    </>
  );

  return (
    <section aria-label="Reference image choices" className="mb-4 rounded-xl border border-border bg-surface-2 p-4">
      {waiting}
      {selected && (pendingSet || activeSet) && (
        <p role="status" className="mb-2 text-sm font-medium text-accent">
          Image {position} · {activeSet ? "3D build in progress" : task?.status === "queued" ? "Selection queued" : "Submitting selection"}
          {task && <RequestTiming createdAt={task.created_at} />}
        </p>
      )}
      {selected ? (
        <details key={set.id}>
          <summary className="cursor-pointer text-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="mx-2 inline-block h-12 w-12 rounded object-contain" src={src(selected.id)} alt={`Selected image ${position} from ${selected.model}`} />
            Selected for 3D build · View proposals
          </summary>
          {grid}
        </details>
      ) : <>
        <h2 className="text-lg font-medium" aria-live="polite">
          {generating ? `Creating images · ${completed} of ${set.candidates.length} finished` : available ? "Choose one image to build" : "No images available"}
        </h2>
        {generating ? <p className="text-sm text-neutral-300">Choose when all results are in. This can take several minutes. You can leave and return.{task && <RequestTiming createdAt={task.created_at} />}</p>
          : available ? <p className="text-sm text-neutral-300">Your choice starts a single 3D build. Expect about 60 mm on the longest side. Check openings and fit in your slicer.</p>
          : <p role="alert" className="text-sm text-amber-300">No images were generated. Review the errors before trying again.</p>}
        {grid}
      </>}
      {set.status === "starting" && <p role="status" className="text-sm text-amber-300">Selection recorded. Check build status before retrying.</p>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
        {sets.length > 1 && !pendingSet && !activeSet && <label>Recent proposals
          <select className="ml-2 rounded border border-border bg-surface p-2" value={set.id}
            onChange={e => setView({ latest: latest.id, id: e.target.value })}>
            {sets.map((s, i) => <option key={s.id} value={s.id}>{i ? `Set ${sets.length - i}` : "Latest"} · {s.candidates.filter(c => c.status === "ready").length} ready</option>)}
          </select>
        </label>}
        {canGenerate && brief && set.id === latest.id && latest.status !== "generating" && latest.status !== "starting" && (
          <div className="ml-auto max-w-full">
            {(selected || brief !== set.brief) && <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-sm">Current brief · {brief}</p>}
            <button type="button" disabled={busy} onClick={() => onGenerate(brief)} className="ml-auto min-h-10 text-neutral-300 underline underline-offset-4 disabled:opacity-40">Generate 3 more paid images</button>
          </div>
        )}
      </div>
    </section>
  );
}

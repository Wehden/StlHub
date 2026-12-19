"use client";
import type { ReferenceSet } from "@/lib/referenceChoices";
export default function ReferenceChoices({projectId,sets,busy,onSelect,onGenerate}:{projectId:string;sets:ReferenceSet[];busy:boolean;onSelect:(id:string)=>void;onGenerate:()=>void}) {
  const set=sets[0];
  if(!set) return null;
  return <section aria-label="Reference image choices" className="mb-6 space-y-3 rounded-xl border border-border bg-surface-2 p-4">
    <h2 className="font-medium">Choose the image to build</h2>
    <p className="text-sm text-neutral-400">Three AI models draw your brief. Choose one image to start a single 3D build. Images are proposals; check the shape and details before choosing.</p>
    <p className="text-xs text-neutral-400">{set.brief}</p>
    <div className="grid gap-4 md:grid-cols-3">{set.candidates.map(c=><article key={c.id} className="space-y-2 rounded-lg border border-border p-3">
      <h3 className="break-all text-xs text-neutral-300">{c.model}</h3>
      {c.status==="ready" ? <>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="aspect-square w-full rounded object-contain" src={`/api/projects/${projectId}/references/${c.id}`} alt={`Reference proposal from ${c.model}`} />
        {c.note && <p className="max-h-32 overflow-auto whitespace-pre-wrap text-xs text-neutral-400">{c.note}</p>}
        <button onClick={()=>onSelect(c.id)} disabled={busy || set.status!=="ready"} className="w-full rounded border border-accent px-3 py-2 text-sm text-accent disabled:opacity-40">{set.selected_id===c.id ? "Selected for 3D build" : "Build this image"}</button>
      </> : <p role="status" className="text-sm text-neutral-400">{c.error || "Generating image…"}</p>}
    </article>)}</div>
    {set.status==="generating" && <p role="status" className="text-xs text-neutral-400">Generating three paid reference images. You can leave and return; no 3D build starts until you choose.</p>}
    {set.status!=="generating" && <button disabled={busy || set.status==="starting"} onClick={onGenerate} className="rounded border border-border px-3 py-2 text-sm text-neutral-300 disabled:opacity-40">Generate three more paid images</button>}
    {set.status==="starting" && <p role="status" className="text-xs text-neutral-400">Selection recorded. Check build status below before retrying an interrupted submission.</p>}
    {set.status==="ready" && !set.candidates.some(c=>c.status==="ready") && <p role="alert" className="text-sm text-amber-300">No images were generated. Review the errors before requesting another set.</p>}
  </section>;
}

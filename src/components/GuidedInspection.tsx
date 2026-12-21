"use client";
import { useSyncExternalStore, type ReactNode } from "react";
import type { Project, Generation, MeshReport } from "@/lib/types";
import type { OperationReport, MeshPreview } from "@/lib/meshOperations";
import { INSPECTION_CHECKS, inspectionKey, parseInspectionChecks } from "@/lib/guidedInspection";

const memory = new Map<string, string>();
const event = "stlhub-inspection-change";
const unavailable = new Set<string>();
function subscribe(callback: () => void) {
  window.addEventListener(event, callback);
  window.addEventListener("storage", callback);
  return () => { window.removeEventListener(event, callback); window.removeEventListener("storage", callback); };
}
function snapshot(key: string) {
  if (unavailable.has(key)) return memory.get(key) ?? "unavailable";
  try { return window.sessionStorage.getItem(key) ?? ""; }
  catch { return memory.get(key) ?? "unavailable"; }
}
function parse<T>(raw: string | null): T | null {
  try { return raw ? JSON.parse(raw) as T : null; } catch { return null; }
}

export default function GuidedInspection({ active, project, generation, version, sourceReport, preview, children }: {
  active: boolean; project: Project | null; generation: Generation | null;
  version: number; sourceReport: MeshReport | null; preview: MeshPreview | null; children: ReactNode;
}) {
  const key = project && generation ? inspectionKey(project.owner_identity, project.id, generation.id) : "";
  const raw = useSyncExternalStore(subscribe, () => key ? snapshot(key) : "", () => "");
  const checks = parseInspectionChecks(raw);
  const report = parse<OperationReport>(generation?.operation_report ?? null);
  function check(index: number, value: boolean) {
    const next = [...checks]; next[index] = value;
    const encoded = JSON.stringify(next);
    try { window.sessionStorage.setItem(key, encoded); }
    catch { memory.set(key, encoded); unavailable.add(key); }
    window.dispatchEvent(new Event(event));
  }
  return <>
    {active && <section aria-label="Inspect selected version" className="border-t border-border p-4 space-y-3 text-sm">
      <h2 className="font-medium">Inspect version {version || "—"} · {checks.filter(Boolean).length}/3</h2>
      {generation ? <>
        <p>Drag to look around. Choose Rotate to change how the model sits on the print bed.</p>
        {!report && !sourceReport && <p className="text-amber-200">Surface not checked.</p>}
        <fieldset className="space-y-2"><legend className="font-medium mb-2">Your checks for this version</legend>
          {INSPECTION_CHECKS.map((label, index) => <label key={label} className="flex gap-2"><input type="checkbox" checked={checks[index]} onChange={e => check(index, e.target.checked)} />{label}</label>)}
        </fieldset>
        <p className="text-xs text-neutral-400" role="status">{raw === "unavailable" || unavailable.has(key) ? "Session storage is unavailable. Checks will be lost on reload." : "Checks stay in this tab for this version."}</p>
      </> : <p>No STL is available to inspect. Check the build status in the conversation. Inspection and mesh actions become available when a saved STL exists.</p>}
    </section>}
    {children}
    {active && generation?.has_stl && <section aria-label="Export selected version" className="border-t border-border p-4 space-y-3 text-sm">
      {preview && <p className="text-amber-300" role="status">Download includes only the saved version.</p>}
      <p>Check size, layers and supports in your slicer before printing.</p>
      <a className="inline-block rounded border border-accent px-4 py-2 text-accent" href={`/api/files/${generation.id}/stl?private=1`}>Download STL · Version {version}</a>
    </section>}
  </>;
}

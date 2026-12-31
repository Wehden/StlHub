"use client";
import { useSyncExternalStore, type ReactNode } from "react";
import type { Project, Generation, MeshReport } from "@/lib/types";
import type { EngineeringReview } from "@/lib/engineeringReview";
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
  const savedReview = parse<EngineeringReview>(generation?.engineering_review ?? null);
  const review = savedReview?.generationId === generation?.id ? savedReview : null;
  const identity = generation ? `Version ${version} · ${generation.id}` : "No saved STL selected";
  function check(index: number, value: boolean) {
    const next = [...checks]; next[index] = value;
    const encoded = JSON.stringify(next);
    try { window.sessionStorage.setItem(key, encoded); }
    catch { memory.set(key, encoded); unavailable.add(key); }
    window.dispatchEvent(new Event(event));
  }
  return <>
    {active && <section aria-label="Inspect selected version" className="border-t border-border p-4 space-y-3 text-sm">
      <h2 className="font-medium">1 · Inspect</h2>
      <p className="break-all font-medium text-accent">{identity}</p>
      {generation ? <>
        <p className="text-xs text-neutral-400">Saved {new Date(generation.created_at).toLocaleString()}. Every edit, review, and download targets this saved version.</p>
        <p>Orbit and zoom to inspect the base, openings, thin features, and overall shape. Moving the camera changes your view; use Preview orientation to change the printable pose.</p>
        <h3 className="font-medium">Measured evidence</h3>
        <p className="text-xs">{review ? `Saved review measurements: ${review.facts.triangles.toLocaleString()} triangles; X/Y/Z ${review.facts.dimensions.map(v => v.toFixed(2)).join(" × ")}. ${review.facts.units}.` : "See the saved STL size below the viewer. STL files do not encode units. Confirm millimetres in your slicer."}</p>
        {review && <p className="break-all text-xs text-neutral-400">Measured STL SHA-256: {review.facts.sha256}</p>}
        <p className="text-xs">{report ? `Saved ${report.operation} report: ${report.watertight ? "watertight" : "not watertight"}; ${report.faces_out.toLocaleString()} triangles. See the operation report below for surface changes and warnings.` : sourceReport ? `Source reconstruction report: ${sourceReport.watertight ? "watertight" : "not watertight"}. This describes conditioning at generation time.` : "Topology: Not checked. No report is available for this version."}</p>
        <h3 className="font-medium">AI observations</h3>
        <p className="text-xs">{review ? "A saved AI review is available below with findings, unknowns, and provenance. Its observations require verification." : "Not checked. You can explicitly request the optional paid engineering review below."}</p>
        <p className="text-xs text-amber-300">A closed surface or attractive render does not establish printability, strength, or working mechanisms.</p>
        <fieldset className="space-y-2"><legend className="font-medium mb-2">Your checks for this version</legend>
          {INSPECTION_CHECKS.map((label, index) => <label key={label} className="flex gap-2"><input type="checkbox" checked={checks[index]} onChange={e => check(index, e.target.checked)} />{label}</label>)}
        </fieldset>
        <p className="text-xs text-neutral-400" role="status">{raw === "unavailable" || unavailable.has(key) ? "Session storage is unavailable. Checks will be lost on reload." : "Checks stay in this tab for this version. A newly saved version starts with fresh checks."} These are your acknowledgements, not measured validation.</p>
      </> : <p>No STL is available to inspect. Check the build status in the conversation. Inspection and mesh actions become available when a saved STL exists.</p>}
      <h2 className="font-medium pt-2">2 · Refine</h2>
      <p>Choose one change, compare Before and After, then save or discard. Repair addresses topology, smoothing reduces surface noise, orientation changes pose, and make solid fills cavities. Use Preview resize to change the longest side. It scales every feature, including holes. Working mechanisms may require redesign.</p>
    </section>}
    {children}
    {active && generation?.has_stl && <section aria-label="Export selected version" className="border-t border-border p-4 space-y-3 text-sm">
      <h2 className="font-medium">3 · Export</h2>
      <p className="break-all">{identity}</p>
      <p>{checks.filter(Boolean).length} of 3 user checks acknowledged. Download remains available while checks are incomplete.</p>
      {preview && <p className="text-amber-300" role="status">An unsaved preview from {preview.parent} exists. Download exports the selected saved version, not that preview.</p>}
      <p>Review outstanding warnings in the reports. Open the STL in your slicer and check scale, layer preview, supports, and orientation before printing.</p>
      <a className="inline-block rounded border border-accent px-4 py-2 text-accent" href={`/api/files/${generation.id}/stl?private=1`}>Download STL · Version {version}</a>
    </section>}
  </>;
}

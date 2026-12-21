"use client";
import { useSyncExternalStore, type ReactNode } from "react";
import type { Project, Generation } from "@/lib/types";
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

export default function GuidedInspection({ active, project, generation, version, children }: {
  active: boolean; project: Project | null; generation: Generation | null;
  version: number; children: ReactNode;
}) {
  const key = project && generation ? inspectionKey(project.owner_identity, project.id, generation.id) : "";
  const raw = useSyncExternalStore(subscribe, () => {
    if (!project || !generation) return "";
    const value = snapshot(key);
    if (value) return value;
    // Only the final check gained a requirement (supports).
    const old = snapshot(inspectionKey(project.owner_identity, project.id, generation.id, 1));
    if (!old || old === "unavailable") return old;
    const [shape, base] = parseInspectionChecks(old);
    return JSON.stringify([shape, base, false]);
  }, () => "");
  const checks = parseInspectionChecks(raw);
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
        <p>Drag to look around. Use Rotate to change the print position.</p>
        <fieldset className="space-y-2"><legend className="sr-only">Your checks for this version</legend>
          {INSPECTION_CHECKS.map((label, index) => <label key={label} className="flex gap-2"><input type="checkbox" checked={checks[index]} onChange={e => check(index, e.target.checked)} />{label}</label>)}
        </fieldset>
        <p className="text-xs text-neutral-400" role="status">{raw === "unavailable" || unavailable.has(key) ? "Session storage is unavailable. Checks will be lost on reload." : "Checks stay in this tab for this version."}</p>
      </> : <p>Inspection starts when the STL is saved.</p>}
    </section>}
    {children}
  </>;
}

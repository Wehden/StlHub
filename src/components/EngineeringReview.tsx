"use client";
import { REVIEW_MODEL_LABEL } from "@/lib/reviewModel";
import { useState } from "react";
import type { Generation } from "@/lib/types";
import type { BuildTask } from "@/lib/buildTasks";
import type { EngineeringReview as Report } from "@/lib/engineeringReview";

export default function EngineeringReview({ projectId, generation, busy, onQueued }: {
  projectId: string; generation: Generation | null; busy: boolean; onQueued: (task: BuildTask) => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  if (!generation?.has_stl) return null;
  const report = generation.engineering_review ? JSON.parse(generation.engineering_review) as Report : null;
  async function review() {
    setSending(true); setError("");
    try {
      const response = await fetch(`/api/projects/${projectId}/engineering-review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ generationId: generation!.id }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Unable to queue the engineering review.");
      onQueued(body.task);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to queue the engineering review."); }
    finally { setSending(false); }
  }
  return <section className="border-t border-border p-4 text-xs space-y-3">
    <div className="flex items-center justify-between gap-3">
      <h3 className="font-medium text-neutral-200">Engineering review · {REVIEW_MODEL_LABEL}</h3>
      <button onClick={review} disabled={busy || sending} className="rounded border border-border px-3 py-2 text-accent disabled:opacity-40">{sending ? "Queuing…" : report ? "Review again" : "Review this version"}</button>
    </div>
    <p className="break-all text-neutral-400">Selected version: {generation.id}</p>
    <p className="text-neutral-400">Optional paid AI review of this version’s STL views and dimensions against your brief. Leaves the model unchanged. Does not simulate physics or certify printability or function.</p>
    {error && <p role="alert" className="text-red-400">{error}</p>}
    {report && <details open>
      <summary className="cursor-pointer text-neutral-300">Saved review · {report.model} · {new Date(report.reviewedAt).toLocaleString()}</summary>
      <p className="mt-3 text-neutral-200">{report.summary}</p>
      <p className="mt-2 text-neutral-400">Measured: {report.facts.triangles.toLocaleString()} triangles; X/Y/Z {report.facts.dimensions.map(n => n.toFixed(2)).join(" × ")}. {report.facts.units}.</p>
      <ul className="mt-3 space-y-2">{report.findings.map((f, i) => <li key={i}><span className={f.severity === "concern" ? "text-amber-400" : "text-neutral-400"}>{f.severity} · {f.evidence}: </span>{f.detail}</li>)}</ul>
      <h4 className="mt-3 font-medium">Not verified</h4>
      <ul className="list-disc pl-4 mt-1 space-y-1">{report.unknowns.map((v, i) => <li key={i}>{v}</li>)}</ul>
      <h4 className="mt-3 font-medium">Suggested checks</h4>
      <ul className="list-disc pl-4 mt-1 space-y-1">{report.nextChecks.map((v, i) => <li key={i}>{v}</li>)}</ul>
      <details className="mt-3 text-neutral-400"><summary className="cursor-pointer">Review inputs and provenance</summary>
        <p className="mt-2 whitespace-pre-wrap">Brief at submission: {report.brief || "No brief supplied"}</p>
        <p className="mt-2 break-all">Model: {report.model}<br/>Version: {report.generationId}<br/>STL SHA-256: {report.facts.sha256}</p>
        <p>Views: {report.views.join(", ")}. Input tokens: {report.diagnostics.promptTokens ?? "unknown"}; output tokens including reasoning: {report.diagnostics.completionTokens ?? "unknown"}.</p>
      </details>
    </details>}
  </section>;
}

"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

export function StlImport() {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function upload() {
    if (!file || busy) return;
    setError("");
    if (!/\.stl$/i.test(file.name) || !file.size || file.size > 64 * 1024 * 1024) {
      setError("Choose a nonempty .stl file, up to 64 MiB."); return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/projects/import", {
        method: "POST", redirect: "error",
        headers: { "Content-Type": "model/stl", "X-STL-Filename": encodeURIComponent(file.name) },
        body: file,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Import failed");
      router.push(`/project/${data.project.id}`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Import failed. Please try again.");
      setBusy(false);
    }
  }
  return <section className="rounded-xl border border-border bg-surface p-5 space-y-3">
    <h2 className="text-lg font-medium">Have an STL already?</h2>
    <p className="text-sm text-neutral-400">Import it to repair, smooth, orient, or make solid. Your original stays unchanged; preview edits and save them as new versions. No AI generation needed.</p>
    <p className="text-xs text-neutral-400">Binary or ASCII STL · up to 64 MiB and 1 million triangles. STL has no units; coordinates are treated as millimeters. Import does not certify printability.</p>
    <input ref={fileInput} className="hidden" type="file" accept=".stl" aria-label="STL file" disabled={busy} onChange={event => { setFile(event.target.files?.[0] ?? null); setError(""); }} />
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={() => fileInput.current?.click()} disabled={busy} className="rounded-lg border border-accent bg-surface-2 px-4 py-2 text-sm font-medium text-neutral-100 hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40">
        {file ? "Change STL file" : "Choose STL file"}
      </button>
      <span className="min-w-0 break-all text-sm text-neutral-400" aria-live="polite">{file ? file.name : "No file selected"}</span>
    </div>
    <button type="button" className="rounded-lg bg-accent px-4 py-2 text-sm disabled:opacity-40" disabled={!file || busy} onClick={() => void upload()}>{busy ? "Importing…" : "Import STL"}</button>
    {busy && <p role="status">Uploading your original mesh…</p>}
    {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
  </section>;
}

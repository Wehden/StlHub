"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export function StlImport() {
  const router = useRouter();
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
    <label className="block text-sm">STL file <input className="ml-2" type="file" accept=".stl" disabled={busy} onChange={event => { setFile(event.target.files?.[0] ?? null); setError(""); }} /></label>
    <button className="rounded bg-accent px-4 py-2 text-sm disabled:opacity-40" disabled={!file || busy} onClick={() => void upload()}>{busy ? "Importing…" : "Import STL"}</button>
    {busy && <p role="status">Uploading your original mesh…</p>}
    {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
  </section>;
}

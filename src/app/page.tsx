"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { ModelChoice, ProjectSummary } from "@/lib/types";
import { MODEL_CHOICES } from "@/lib/modelChoices";

export default function GalleryPage() {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [model, setModel] = useState<ModelChoice>("qwen");

  useEffect(() => {
    fetch("/api/projects")
      .then((res) => res.json())
      .then((data) => setProjects(data.projects))
      .catch(() => setProjects([]));
  }, []);

  async function createProject() {
    setCreating(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Untitled model", model }),
      });
      const data = await res.json();
      router.push(`/project/${data.project.id}`);
    } finally {
      setCreating(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-10">
      <header className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">STL.Hub</h1>
          <p className="mt-1 text-sm text-neutral-400">
            Design 3D-printable parts by chatting, and keep every model in one place.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={model}
            onChange={(e) => setModel(e.target.value as ModelChoice)}
            className="rounded-lg border border-border bg-surface-2 px-2 py-2 text-sm outline-none focus:border-accent"
          >
            {MODEL_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
          <button
            onClick={createProject}
            disabled={creating}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50"
          >
            {creating ? "Creating…" : "+ New model"}
          </button>
        </div>
      </header>

      {projects === null && (
        <p className="text-sm text-neutral-500">Loading models…</p>
      )}

      {projects !== null && projects.length === 0 && (
        <div className="rounded-xl border border-border bg-surface p-12 text-center">
          <p className="text-neutral-300">No models yet.</p>
          <p className="mt-1 text-sm text-neutral-500">
            Click &ldquo;New model&rdquo; and describe what you want to print.
          </p>
        </div>
      )}

      {projects !== null && projects.length > 0 && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {projects.map((project) => (
            <button
              key={project.id}
              onClick={() => router.push(`/project/${project.id}`)}
              className="group flex flex-col overflow-hidden rounded-xl border border-border bg-surface text-left transition hover:border-accent"
            >
              <div className="flex aspect-square items-center justify-center bg-surface-2">
                {project.latest_generation_id && project.has_thumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/files/${project.latest_generation_id}/thumbnail`}
                    alt={project.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-3xl">🧊</span>
                )}
              </div>
              <div className="p-3">
                <p className="truncate text-sm font-medium">{project.name}</p>
                <p className="mt-0.5 text-xs text-neutral-500">
                  {new Date(project.updated_at).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                  })}
                </p>
              </div>
            </button>
          ))}
        </div>
      )}
    </main>
  );
}

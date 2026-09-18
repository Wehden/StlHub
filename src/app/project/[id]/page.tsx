"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ModelViewer } from "@/components/ModelViewer";
import type { Generation, Message, Project } from "@/lib/types";
import { MODEL_CHOICES } from "@/lib/modelChoices";

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();

  const [project, setProject] = useState<Project | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch(`/api/projects/${id}`)
      .then(async (res) => {
        if (res.status === 404) {
          setNotFound(true);
          return null;
        }
        return res.json();
      })
      .then((data) => {
        if (!data) return;
        setProject(data.project);
        setMessages(data.messages);
        setGenerations(data.generations);
      });
  }, [id]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const latestGeneration = useMemo(() => {
    for (let i = generations.length - 1; i >= 0; i--) {
      if (generations[i].has_stl) return generations[i];
    }
    return null;
  }, [generations]);

  const lastGeneration = generations[generations.length - 1] ?? null;

  async function sendMessage() {
    const text = input.trim();
    if (!text || sending) return;
    setInput("");
    setError(null);
    setSending(true);
    setMessages((prev) => [
      ...prev,
      { id: `temp-${Date.now()}`, project_id: id, role: "user", content: text, created_at: Date.now() },
    ]);

    try {
      const res = await fetch(`/api/projects/${id}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Something went wrong.");
        return;
      }
      setMessages((prev) => [...prev, data.assistantMessage]);
      if (data.generation) {
        setGenerations((prev) => [...prev, data.generation]);
      }
      if (project && messages.length === 0) {
        const autoName = text.length > 40 ? `${text.slice(0, 40)}…` : text;
        fetch(`/api/projects/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: autoName }),
        })
          .then((r) => r.json())
          .then((d) => setProject(d.project));
      }
    } catch {
      setError("Failed to reach the server.");
    } finally {
      setSending(false);
    }
  }

  if (notFound) {
    return (
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center px-6 py-10 text-center">
        <p className="text-neutral-300">This model doesn&apos;t exist.</p>
        <button onClick={() => router.push("/")} className="mt-4 text-sm text-accent hover:underline">
          Back to gallery
        </button>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-6 py-6">
      <header className="mb-4 flex items-center gap-3">
        <button onClick={() => router.push("/")} className="text-sm text-neutral-400 hover:text-neutral-200">
          ← Gallery
        </button>
        <h1 className="truncate text-lg font-medium">{project?.name ?? "Loading…"}</h1>
        {project && (
          <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-xs text-neutral-400">
            {MODEL_CHOICES.find((c) => c.value === project.model)?.label ?? project.model}
          </span>
        )}
      </header>

      <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-[1.2fr_1fr]">
        <section className="flex min-h-[420px] flex-col rounded-xl border border-border bg-surface">
          <div className="flex-1 overflow-hidden rounded-t-xl">
            <ModelViewer url={latestGeneration ? `/api/files/${latestGeneration.id}/stl` : null} />
          </div>
          <div className="flex items-center justify-between border-t border-border px-4 py-3">
            <span className="text-xs text-neutral-500">
              {lastGeneration?.error
                ? "Last generation failed to compile"
                : latestGeneration
                  ? `Version ${generations.indexOf(latestGeneration) + 1}`
                  : "No successful render yet"}
            </span>
            <div className="flex gap-3">
              <button
                onClick={() => setShowCode((v) => !v)}
                disabled={!lastGeneration}
                className="text-xs text-neutral-400 hover:text-neutral-200 disabled:opacity-40"
              >
                {showCode ? "Hide code" : "View code"}
              </button>
              {latestGeneration && (
                <a
                  href={`/api/files/${latestGeneration.id}/stl`}
                  className="text-xs font-medium text-accent hover:underline"
                >
                  Download STL
                </a>
              )}
            </div>
          </div>
          {showCode && lastGeneration && (
            <pre className="max-h-64 overflow-auto border-t border-border bg-black/30 p-4 text-xs text-neutral-300">
              {lastGeneration.scad_code}
            </pre>
          )}
        </section>

        <section className="flex min-h-[420px] flex-col rounded-xl border border-border bg-surface">
          <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.length === 0 && (
              <p className="text-sm text-neutral-500">
                Describe the part you want — e.g. &ldquo;a 40mm cable clip for a 6mm cable&rdquo;.
              </p>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                className={`max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap ${
                  m.role === "user"
                    ? "ml-auto bg-accent text-white"
                    : "bg-surface-2 text-neutral-200"
                }`}
              >
                {m.content}
              </div>
            ))}
            {sending && <div className="text-xs text-neutral-500">Designing…</div>}
            {error && <div className="text-xs text-red-400">{error}</div>}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="flex gap-2 border-t border-border p-3"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Describe the part or a change to make…"
              className="flex-1 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Send
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}

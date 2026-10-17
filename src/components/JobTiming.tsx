"use client";
import { useEffect, useState } from "react";
import type { Job } from "@/lib/types";
export function JobTiming({ job }: { job: Job }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (now === null) return null;
  const terminal = job.status === "done" || job.status === "error";
  const end = terminal ? job.updated_at : now;
  const duration = (ms: number) => `${Math.max(0, Math.floor(ms / 60000))}m ${Math.max(0, Math.floor(ms / 1000) % 60)}s`;
  return <p className="mt-1 text-neutral-400">
    {job.started_at === null ? `Waiting ${duration(end - job.created_at)}` : `Queued ${duration(job.started_at - job.created_at)} · Running ${duration(end - job.started_at)}`}
    {` · Last status check ${duration(now - job.updated_at)} ago`}
    {job.poll_failing_since !== null && " · Connection interrupted; checking again"}
  </p>;
}

export function RequestTiming({ createdAt, updatedAt }: { createdAt: number; updatedAt: number }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (now === null) return null;
  return <span>{` Request elapsed ${Math.max(0, Math.floor((now - createdAt) / 60000))}m ${Math.max(0, Math.floor((now - createdAt) / 1000) % 60)}s. Last status check ${Math.max(0, Math.floor((now - updatedAt) / 1000))}s ago.`}</span>;
}

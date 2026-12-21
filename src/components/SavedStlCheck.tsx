"use client";

import { useEffect, useRef, useState } from "react";
import { readStlCheck, type StlCheck } from "@/lib/stlCheck";

export type CheckTarget = {
  id: string;
  version: number;
  disabled: boolean;
  openingRisk: boolean;
  onResult: (result: StlCheck) => void;
};

export function SavedStlCheck({ target, source, faces, onFocusResult }: {
  target: CheckTarget;
  source: ArrayBuffer;
  faces: number;
  onFocusResult: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  async function check() {
    if (target.disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const signal = controller.signal;
    setBusy(true);
    setError("");
    try {
      const hash = await crypto.subtle.digest("SHA-256", source);
      const digest = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
      if (signal.aborted) return;
      const response = await fetch("/api/files/" + encodeURIComponent(target.id) + "/check", {
        method: "POST", headers: { "X-STL-SHA256": digest }, signal, redirect: "error", cache: "no-store",
      });
      if (signal.aborted) return;
      if (!response.ok) {
        setReload([401, 403, 404, 409].includes(response.status));
        setError(response.status === 429 ? "Another model is being checked. Try again shortly."
          : [401, 403, 404, 409].includes(response.status) ? "Reload to check this version."
          : "Couldn’t check this STL. Try again shortly.");
        return;
      }
      const body = await response.json();
      if (signal.aborted) return;
      if (body?.generation !== target.id) throw new Error("Mismatched version");
      const result = readStlCheck(body.result, digest, faces);
      if (button.current === document.activeElement) onFocusResult();
      target.onResult(result);
    } catch {
      if (!signal.aborted) setError("Couldn’t verify this check. Try again.");
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return <>
    <span className="sr-only" role="status">{busy && `Checking version ${target.version}…`}</span>
    <button ref={button} type="button" disabled={target.disabled} aria-disabled={busy || target.disabled}
      onClick={reload ? () => window.location.reload() : check}
      className="min-h-11 rounded-md border border-accent/60 px-3 text-sm font-medium text-accent hover:bg-accent/10 disabled:opacity-60">
      {busy ? `Checking version ${target.version}…` : reload ? "Reload model" : error ? "Try again" : "Check this STL"}
    </button>
    {error && <p role="alert" className="w-full text-amber-200">{error}</p>}
  </>;
}

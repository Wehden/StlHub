"use client";

import { useState } from "react";
import type { ModelChoice, ModelAvailability, ModelAttribution } from "@/lib/types";

export function ModelSelector({ models, value, onChange, disabled = false }: {
  models: ModelAvailability[];
  value: ModelChoice | null;
  onChange: (value: ModelChoice) => void;
  disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const [showUnavailable, setShowUnavailable] = useState(false);
  const selected = models.find(m => m.value === value);
  const choices = models.filter(model => model.value === value || (
    expanded ? (showUnavailable || model.available) && `${model.label} ${model.value}`.toLowerCase().includes(search.toLowerCase())
      : !model.value.includes(":") || /^openrouter:google\/gemini-4-(carbon|neon|hydrogen|argon)$/.test(model.value)
  ));
  return (
    <div className="min-w-0 w-full max-w-2xl">
      <label className="flex min-w-0 flex-col items-start gap-2 text-xs text-neutral-400">
        Chat model
        <select aria-label="Chat model" value={value ?? ""} disabled={disabled || value === null}
          onChange={event => onChange(event.target.value as ModelChoice)}
          className="min-w-0 w-full max-w-full rounded-lg border border-border bg-surface-2 px-2 py-1.5 text-xs text-neutral-200 outline-none focus:border-accent">
          {value && !selected && <option value={value}>{value} — unavailable</option>}
          {choices.map(model => <option key={model.value} value={model.value} disabled={!model.available}>
            {model.label}{model.available ? "" : " — unavailable"}
          </option>)}
        </select>
      </label>
      <button type="button" aria-expanded={expanded} disabled={disabled}
        onClick={() => setExpanded(!expanded)} className="mt-2 text-xs text-accent hover:underline">
        {expanded ? "Show quick choices" : "Browse all models"}
      </button>
      {expanded && <div className="mt-2 space-y-2">
        <input type="search" aria-label="Search chat models" placeholder="Search by model or provider…"
          value={search} onChange={event => setSearch(event.target.value)} disabled={disabled}
          className="w-full min-w-0 rounded-lg border border-border bg-surface-2 px-2 py-1.5 text-xs" />
        <label className="flex items-center gap-2 text-xs text-neutral-400">
          <input type="checkbox" checked={showUnavailable} onChange={event => setShowUnavailable(event.target.checked)} />
          Include unavailable models
        </label>
        <p className="text-xs text-neutral-500" role="status">{choices.length} matching choices, including your selection</p>
      </div>}
      <p className="mt-1 break-words text-[11px] text-neutral-500" role="status">
        {selected?.description ?? (value ? "Stored choice is no longer in the catalogue. Choose another model." : "Loading model choices…")}
      </p>
    </div>
  );
}

export function ModelProvenance({ value }: { value: string | null }) {
  if (!value) return null;
  let attribution: ModelAttribution;
  try { attribution = JSON.parse(value); } catch { return null; }
  return <p className="px-3 py-1 break-words text-[11px] text-neutral-500">
    Design by {attribution.responseModelId ?? attribution.modelId} ({attribution.provider}). {attribution.reason}
    {attribution.responseModelId && attribution.responseModelId !== attribution.modelId && ` Requested ${attribution.modelId}.`}
  </p>;
}

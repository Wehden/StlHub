"use client";

import type { ModelChoice, ModelAvailability, ModelAttribution } from "@/lib/types";

export function ModelSelector({ models, value, onChange, disabled = false }: {
  models: ModelAvailability[];
  value: ModelChoice | null;
  onChange: (value: ModelChoice) => void;
  disabled?: boolean;
}) {
  const selected = models.find(m => m.value === value);
  return (
    <div className="max-w-2xl">
      <label className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
        Chat / parametric model
        <select aria-label="Chat / parametric model" value={value ?? ""} disabled={disabled || value === null}
          onChange={event => onChange(event.target.value as ModelChoice)}
          className="max-w-full rounded-lg border border-border bg-surface-2 px-2 py-1.5 text-xs text-neutral-200 outline-none focus:border-accent">
          {value && !selected && <option value={value}>{value} — unavailable</option>}
          {models.map(model => <option key={model.value} value={model.value} disabled={!model.available}>
            {model.label}{model.available ? "" : " — unavailable"}
          </option>)}
        </select>
      </label>
      <p className="mt-1 text-[11px] text-neutral-500" role="status">
        {selected?.description ?? (value ? "Stored choice is no longer in the catalogue. Choose another model." : "Loading model choices…")}
      </p>
    </div>
  );
}

export function ModelProvenance({ value }: { value: string | null }) {
  if (!value) return null;
  let attribution: ModelAttribution;
  try { attribution = JSON.parse(value); } catch { return null; }
  return <p className="px-3 py-1 text-[11px] text-neutral-500">
    Design by {attribution.responseModelId ?? attribution.modelId} ({attribution.provider}). {attribution.reason}
    {attribution.responseModelId && attribution.responseModelId !== attribution.modelId && ` Requested ${attribution.modelId}.`}
  </p>;
}

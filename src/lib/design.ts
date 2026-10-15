import { CompletionError } from "./completion";
import { safeFailure } from "./providerErrors";
import type { MessageRow } from "./db";
import type { ModelChoice, ModelAttribution, ModelAvailability } from "./types";
import type { ChatResult, DesignContext } from "./designPrompt";
import { generateDesignWithOpenRouter } from "./openrouter";
import { generateDesignWithOpenAI, isOpenAIConfigured, openAIConfig } from "./openai";
import { generateDesignWithQwen } from "./llm";
import { OLLAMA_MODEL } from "./ollamaConfig";
import { startDesignRun, finishDesignRun } from "./queries";
import { getModelCatalogue, routerConfig, selectionPolicy, selectPreferred, withinBudget,
  type Catalogue, type CatalogueModel, type PriceCaps } from "./modelCatalogue";

export type { ModelChoice, ChatResult, DesignContext };
export { DEFAULT_MODEL, isModelChoice } from "./modelChoices";

export type ResolvedModel = {
  model: ModelChoice;
  attribution: ModelAttribution;
  vision: boolean;
  catalogueModel?: CatalogueModel;
  maxPrice?: PriceCaps;
};

export function canSeeImages(model: ResolvedModel): boolean { return model.vision; }

export async function resolveModel(requested: ModelChoice, catalogue?: Catalogue): Promise<ResolvedModel> {
  const attribution: ModelAttribution = { requested, provider: "openrouter", modelId: "", responseModelId: null,
    policyId: null, reason: "Explicit model choice.", catalogueFetchedAt: null, catalogueStale: false };
  if (requested === "qwen") {
    return { model: requested, vision: false, attribution: { ...attribution, provider: "qwen", modelId: OLLAMA_MODEL, reason: "Explicit cluster text model; image uploads use a written description." } };
  }
  if (requested === "openai") {
    if (!isOpenAIConfigured()) throw new Error("OpenAI is not configured. Select an available model.");
    const modelId = openAIConfig().model;
    // A direct API has no modality catalogue: declare capability for the exact model.
    const vision = modelId === "gpt-5.2" || (process.env.OPENAI_VISION_MODELS ?? "").split(",").map(s => s.trim()).includes(modelId);
    return { model: requested, vision, attribution: { ...attribution, provider: "openai", modelId } };
  }
  const snapshot = catalogue ?? await getModelCatalogue();
  if (snapshot.fetchedAt === null) throw new Error(snapshot.error ?? "Model catalogue unavailable.");
  const policy = selectionPolicy(snapshot);
  let selected: CatalogueModel;
  if (requested === "auto") {
    const selection = selectPreferred(snapshot, policy);
    selected = selection.model;
    attribution.policyId = policy.id;
    attribution.reason = selection.reason;
  } else {
    const id = requested === "openrouter" ? routerConfig().model : requested.slice("openrouter:".length);
    if (id.endsWith(":batch")) throw new Error("This model is for batch processing and cannot run an interactive build. Select a non-batch model.");
    const found = snapshot.models.find(m => m.id === id);
    if (!found) throw new Error(`The selected model ${id} is not in the account-eligible catalogue. Select another model.`);
    if (!found.parameters.includes("max_tokens") || !withinBudget(found, policy.maxPrice)) {
      throw new Error(`The selected model ${id} cannot satisfy the output limit or price caps.`);
    }
    if (requested !== "openrouter" && !found.vision) throw new Error("This design model no longer supports image input. Select a compatible vision model.");
    selected = found;
    attribution.reason = `${requested === "openrouter" ? "Deployment default" : "Explicit model choice"}.${snapshot.stale ? " Cached eligibility; refresh failed." : ""}`;
    attribution.policyId = policy.id;
  }
  attribution.modelId = selected.id;
  attribution.catalogueFetchedAt = snapshot.fetchedAt;
  attribution.catalogueStale = snapshot.stale;
  return { model: requested, attribution, vision: selected.vision, catalogueModel: selected, maxPrice: policy.maxPrice };
}

export async function generateDesign(
  resolved: ResolvedModel, history: MessageRow[], latestUserMessage: string, context: DesignContext
): Promise<ChatResult & { attribution: ModelAttribution }> {
  if (context.referenceImage && !resolved.vision) {
    throw new Error("Selected model cannot read images. Choose a vision model; the image was not discarded.");
  }
  let result: ChatResult & { responseModelId?: string | null };
  switch (resolved.attribution.provider) {
    case "openrouter":
      result = await generateDesignWithOpenRouter(history, latestUserMessage, context, resolved.catalogueModel!, resolved.maxPrice!);
      break;
    case "openai": result = await generateDesignWithOpenAI(history, latestUserMessage, context); break;
    case "qwen": result = await generateDesignWithQwen(history, latestUserMessage, context); break;
  }
  return { ...result, attribution: { ...resolved.attribution, responseModelId: result.responseModelId ?? null } };
}

export async function runDesign(projectId: string, requested: ModelChoice, history: MessageRow[], text: string, context: DesignContext) {
  const resolved = await resolveModel(requested);
  const runId = startDesignRun(projectId, resolved.attribution);
  try {
    // Qwen is explicitly labelled text-only. Every vision choice fails closed.
    if (context.referenceImage && !resolved.vision && requested === "qwen" && context.referenceBrief) {
      context = { ...context, referenceImage: null };
      resolved.attribution.reason += " Image interpreted from a written description; this exact model is text-only.";
    }
    const result = await generateDesign(resolved, history, text, context);
    finishDesignRun(runId, result.attribution, null, result.diagnostics);
    return { ...result, modelSawImage: Boolean(context.referenceImage) };
  } catch (error) {
    const message = safeFailure(error);
    finishDesignRun(runId, resolved.attribution, message, error instanceof CompletionError ? error.diagnostics : undefined);
    console.error(JSON.stringify({ event: "design_failed", runId, projectId, provider: resolved.attribution.provider, model: resolved.attribution.modelId, error: message }));
    throw error;
  }
}

export async function modelAvailability(): Promise<ModelAvailability[]> {
  const catalogue = await getModelCatalogue();
  const choices: { value: ModelChoice; label: string }[] = [
    { value: "auto", label: "Select best available" },
    { value: "qwen", label: `${OLLAMA_MODEL} (cluster, text only)` },
    { value: "openrouter", label: `Deployment default (${routerConfig().model})` },
    { value: "openai", label: `${openAIConfig().model} (OpenAI direct)` },
    ...catalogue.models.filter(m => m.vision).map(m => ({ value: `openrouter:${m.id}` as ModelChoice, label: `${m.name} (${m.id})` })),
  ];
  return Promise.all(choices.map(async choice => {
    try {
      const resolved = await resolveModel(choice.value, catalogue);
      return { ...choice, available: true, unavailableReason: null,
        description: `${choice.value === "auto" ? "Configured preference, not a benchmark ranking. " : ""}${resolved.attribution.modelId} — ${resolved.attribution.reason} Account eligibility does not guarantee runtime availability.` };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Model unavailable.";
      return { ...choice, available: false, unavailableReason: reason, description: reason };
    }
  }));
}

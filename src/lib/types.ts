// This stage is persisted across restarts. Only retry the download.
export const COLLECTION_HELD = "Check the saved result";

export type ModelChoice = "qwen" | "openrouter" | "openai" | "auto" | `openrouter:${string}`;

export type ModelAttribution = {
  requested: ModelChoice;
  provider: "qwen" | "openrouter" | "openai";
  modelId: string;
  responseModelId: string | null;
  policyId: string | null;
  reason: string;
  catalogueFetchedAt: number | null;
  catalogueStale: boolean;
};

/** How a version was produced. A project can hold versions from all three. */
export type BuildMethod = "parametric" | "generated-image" | "uploaded-image" | "imported-stl";
/** Auto is a request policy; versions always store the method actually used. */
export type BuildChoice = Exclude<BuildMethod, "imported-stl"> | "auto";

export type Project = {
  id: string;
  owner_identity: string;
  name: string;
  model: ModelChoice;
  /** The instruction set every version in this group is an attempt at. */
  brief: string | null;
  created_at: number;
  updated_at: number;
};

export type ProjectSummary = Project & {
  latest_generation_id: string | null;
  has_thumbnail: number;
  /** VLM caption of the latest render, null until it has been looked at. */
  caption: string | null;
  /** JSON-encoded string[] of search tags. */
  caption_tags: string | null;
};

export type Message = {
  id: string;
  project_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: number;
  model_attribution: string | null;
};

export type GenerationSource = "openscad" | "trellis" | "imported";

export type Generation = {
  engineering_review: string | null;
  operation_report: string | null;
  parent_generation_id: string | null;
  raw_available: number;
  id: string;
  project_id: string;
  scad_code: string;
  has_stl: number;
  has_thumbnail: number;
  error: string | null;
  created_at: number;
  source: GenerationSource;
  method: BuildMethod;
  caption: string | null;
  caption_tags: string | null;
  /** 1 = the render matched the request, 0 = it did not, null = unreviewed. */
  review_matches: number | null;
  review_json: string | null;
  printability_json: string | null;
  vlm_endpoint: string | null;
  model_attribution: string | null;
};

export type RenderReview = {
  matches: boolean;
  confidence: "high" | "medium" | "low";
  observations: string;
  problems: string[];
};

export type PrintabilityCritique = {
  concerns: { issue: string; severity: "low" | "medium" | "high"; advice: string }[];
  recommended_orientation: string;
  supports_needed: boolean;
};

export type JobStatus = "queued" | "running" | "done" | "error";

export type Job = {
  id: string;
  project_id: string;
  kind: "trellis";
  status: JobStatus;
  stage: string | null;
  progress: number;
  error: string | null;
  reference_brief: string | null;
  generation_id: string | null;
  remote_job_id: string | null;
  report_json: string | null;
  created_at: number;
  updated_at: number;
  /** What was asked for; used to evaluate the finished mesh. */
  prompt: string | null;
  reference_source: "upload" | "generated";
  /** The image model, when the reference was generated. */
  reference_model: string | null;
  /** When the mesh service began work; null while still queued. */
  started_at: number | null;
  poll_failing_since: number | null;
};

export type MeshQuality = {
  status: string;
  warnings: string[];
  unchecked: string[];
  surface_components: number;
  singular_vertices?: number | null;
  degenerate_faces?: number;
  boundary_edges: number;
  nonmanifold_edges: number;
  thin_region_screen?: {
    samples: number;
    hits: number;
    screening_distance_mm: number;
    below_screening_distance: number;
    p05_mm?: number | null;
    median_mm: number | null;
  } | null;
};

export type MeshReport = {
  export_mode?: "surface-v1";
  quality?: MeshQuality;
  watertight: boolean;
  bodies_in: number;
  bodies_out: number;
  faces_in: number;
  faces_out: number;
  volume_drift_pct: number | null;
  scale_factor: number | null;
  dropped_bodies: number;
  rungs: { name: string; result: string; detail?: string }[];
  refused: string | null;
};

/**
 * One way to build a version, as the UI presents it. Built by
 * `buildMethods()` in ./methods and sent to the client as-is.
 *
 * Defined HERE, not there, because both sides need it: a second copy in
 * methods.ts drifted from this one, and the client kept compiling against a
 * shape the server had stopped sending.
 */
export type MethodInfo = {
  value: BuildChoice;
  label: string;
  tagline: string;
  /** What the user ends up holding. */
  output: string;
  bestFor: string;
  /** Does this method use the design-model selector? */
  usesDesignModel: boolean;
  /** Does it use the image-model selector? */
  usesImageModel: boolean;
  needsUpload: boolean;
  available: boolean;
  unavailableReason: string | null;
  /**
   * A limitation on a method that IS available — said up front rather than
   * discovered when the build comes back as something else.
   */
  note: string | null;
};

export type ModelAvailability = {
  value: ModelChoice;
  label: string;
  description: string;
  available: boolean;
  unavailableReason: string | null;
};

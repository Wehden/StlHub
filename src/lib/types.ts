export type ModelChoice = "qwen" | "claude";

export type Project = {
  id: string;
  name: string;
  model: ModelChoice;
  created_at: number;
  updated_at: number;
};

export type ProjectSummary = Project & {
  latest_generation_id: string | null;
  has_thumbnail: number;
};

export type Message = {
  id: string;
  project_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: number;
};

export type Generation = {
  id: string;
  project_id: string;
  scad_code: string;
  has_stl: number;
  has_thumbnail: number;
  error: string | null;
  created_at: number;
};

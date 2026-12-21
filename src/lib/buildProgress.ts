import type { BuildTask } from "./buildTasks";
import type { ReferenceSet } from "./referenceChoices";
import type { Job, Generation, Project, Message } from "./types";

export type ProjectSnapshot = Record<string, unknown> & {
  sequence: number;
  project: Project;
  jobs: Job[];
  tasks: BuildTask[];
  referenceSets?: ReferenceSet[];
  generations: Generation[];
  messages: Message[];
};

export function active(item: Job | BuildTask) {
  return item.status === "running" || item.status === "queued";
}

// A lightweight status response can prove completion but does not contain
// the whole workspace. Keep observing until the corresponding records arrive.
export type ExpectedBuild = {
  taskId?: string;
  jobId?: string;
  generationId?: string | null;
  terminalAttempt?: number;
  candidateId?: string;
  beforeSelection?: string | null;
};

export function taskResult(task: BuildTask): ExpectedBuild {
  let result;
  try { result = JSON.parse(task.result ?? "null"); } catch { /* Old optional result. */ }
  return { taskId: task.id, jobId: result?.job?.id ?? result?.jobId };
}

export function unconfirmedChoice(snapshot: ProjectSnapshot, expected: ExpectedBuild) {
  // A read can overtake an unacknowledged POST. New work, an actual
  // selection or another winner supersedes the old ready set.
  if (expected.beforeSelection === undefined || !expected.candidateId ||
      (snapshot.tasks[0]?.id ?? null) !== expected.beforeSelection) return false;
  const set = snapshot.referenceSets?.find(s => s.candidates.some(c => c.id === expected.candidateId));
  return !set || (!set.selected_id && !set.job_id && set.status === "ready");
}

export function confirmsBuild(snapshot: ProjectSnapshot, expected: ExpectedBuild) {
  if (expected.taskId) {
    const task = snapshot.tasks.find(t => t.id === expected.taskId);
    // Task history is capped at 20; job and generation lists are complete.
    if (task ? active(task) : snapshot.tasks.length < 20) return false;
  }
  if (!expected.jobId) return true;
  const job = snapshot.jobs.find(j => j.id === expected.jobId);
  if (!job) return false;
  // Explicit retry after failed admission keeps the job ID but advances
  // created_at. A newer attempt needs observation, not a terminal result.
  if (expected.terminalAttempt !== undefined && (job.created_at < expected.terminalAttempt ||
      (active(job) && !(job.created_at > expected.terminalAttempt)))) return false;
  if (expected.generationId && expected.generationId !== job.generation_id) return false;
  return job.status !== "done" || snapshot.generations.some(g => g.id === job.generation_id && g.has_stl);
}

// Full reads include new jobs and terminal results. A later progress read
// only wins for the exact active attempt it actually observed.
export function mergeProgress(incoming: Job[], local: Job[]) {
  const byId = new Map(local.map(job => [job.id, job]));
  return incoming.map(job => {
    const prior = byId.get(job.id);
    return prior && active(prior) && active(job) && prior.created_at === job.created_at ? prior : job;
  });
}

export function projectSnapshot(value: unknown, id: string, sequence: number): ProjectSnapshot {
  const data = value as ProjectSnapshot;
  if (data?.project?.id !== id || !Array.isArray(data.tasks) || !Array.isArray(data.jobs) ||
      !Array.isArray(data.messages) || !Array.isArray(data.generations) ||
      (data.referenceSets !== undefined && !Array.isArray(data.referenceSets))) {
    throw new Error("Couldn’t load this project.");
  }
  return { ...data, sequence };
}

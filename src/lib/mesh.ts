/**
 * Client for the stlhub-mesh service: TRELLIS image-to-3D plus mesh conditioning.
 *
 * Why a separate service rather than in-process work:
 *
 *  - TRELLIS runs on thorzero with ONE GPU and ONE replica, and a generation takes
 *    minutes. Requests must be queued and serialised, never handled inline.
 *  - The repair ladder is Python (trimesh, pymeshfix, manifold3d) and is modelled
 *    on ~/projects/CFDPlayground/app/condition, which is already measured against
 *    real TRELLIS2 hulls.
 *  - CFDPlayground's REQ-POL-001 keeps MIT-clean product code away from GPL mesh
 *    tools, invoking them only across a process boundary. STL.Hub is MIT and
 *    inherits that: the GPL rungs live in the service, never in this app.
 *
 * See docs/cluster-integration.md.
 */

import { InvalidFrame, maxFrameBytes } from "./trellisFrame";

const BASE_URL = (
  process.env.MESH_SERVICE_URL ?? "http://stlhub-mesh.stlhub.svc.cluster.local:8000"
).replace(/\/+$/, "");
const TIMEOUT_MS = Number(process.env.MESH_SERVICE_TIMEOUT_MS ?? 30_000);

export function isMeshServiceConfigured(): boolean {
  return Boolean(process.env.MESH_SERVICE_URL) || process.env.NODE_ENV === "production";
}

export type RemoteJobStatus = {
  job_id: string;
  status: "queued" | "running" | "done" | "error";
  stage: string | null;
  progress: number;
  error: string | null;
  report: MeshReport | null;
  retry_safe?: boolean;
};

/** What the conditioning ladder did, surfaced to the user rather than hidden. */
export type MeshReport = {
  quality?: import("./types").MeshQuality;
  watertight: boolean;
  export_mode?: "surface-v1";
  bodies_in: number;
  bodies_out: number;
  faces_in: number;
  faces_out: number;
  volume_drift_pct: number | null;
  rungs: { name: string; result: string; detail?: string }[];
  refused: string | null;
};

/**
 * The mesh service answered, and the answer is final: this job does not exist
 * (the service restarted and lost its in-memory queue) or cannot be served.
 * Distinct from a transport failure, which says nothing about the job and must
 * be retried rather than treated as the job failing.
 */
export class MeshTerminalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MeshTerminalError";
  }
}

/** Proof about this admission request only. It cannot clear prior uncertainty. */
export class ExportAdmissionError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}${path}`, { ...init, signal: controller.signal });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      if (path === "/jobs" && res.status === 503 && init?.body instanceof FormData) {
        const requestId = init.body.get("request_id");
        let detail;
        try { detail = JSON.parse(body)?.detail; } catch { /* Unconfirmed response. */ }
        if (requestId && detail?.request_id === requestId && detail.code === "export_unavailable_before_admission")
          throw new ExportAdmissionError("The mesh service could not confirm support for the selected STL export. Your reference is saved.");
      }
      const message = `Mesh service ${path} failed (${res.status}): ${body.slice(0, 300)}`;
      // 404/410: the job is gone for good. 5xx and 429 are the service having a
      // bad moment and say nothing about the job.
      if (res.status === 404 || res.status === 410) throw new MeshTerminalError(message);
      throw new Error(message);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof MeshTerminalError || err instanceof ExportAdmissionError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Mesh service ${path} timed out after ${TIMEOUT_MS}ms.`);
    }
    throw new Error(`Failed to reach the mesh service: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

export type TrellisOptions = {
  seed?: number;
  resolution?: "512" | "1024" | "1536";
  /** Passed through to /extract_glb; lower means a lighter mesh to repair. */
  decimationTarget?: number;
};

/** Hands the image off and returns immediately with the service's job id. */
export async function submitTrellisJob(
  image: Uint8Array,
  filename: string,
  options: TrellisOptions = {},
  requestId?: string
): Promise<{ job_id: string }> {
  const form = new FormData();
  if (requestId) form.append("request_id", requestId);
  form.append("target_max_mm", "60");
  form.append("image", new Blob([image as BlobPart]), filename);
  if (options.seed !== undefined) form.append("seed", String(options.seed));
  if (options.resolution) form.append("resolution", options.resolution);
  if (options.decimationTarget !== undefined) {
    form.append("decimation_target", String(options.decimationTarget));
  }
  const submitted = await request<{ job_id: string }>("/jobs", { method: "POST", body: form });
  if (requestId && submitted?.job_id !== requestId)
    throw new Error("The mesh service did not confirm this submission ID.");
  return submitted;
}

export async function getRemoteJob(remoteJobId: string): Promise<RemoteJobStatus> {
  const job = await request<RemoteJobStatus>(`/jobs/${encodeURIComponent(remoteJobId)}`);
  // Only the requested job can provide completion or safe retry evidence.
  if (job?.job_id !== remoteJobId || !["queued", "running", "done", "error"].includes(job.status))
    throw new Error("The mesh service did not confirm this job's status.");
  return job;
}

/** Bound the actual response even if the transfer is chunked or compressed. */
async function readMeshBytes(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing mesh service response.");
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) <= limit) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks, size);
        size += value.byteLength;
        if (size > limit) break;
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    }
    await reader.cancel();
    throw new InvalidFrame("Mesh service response exceeds the file size limit.");
  } finally {
    reader.releaseLock();
  }
}

/** The conditioned STL. Only valid once the job reports `done`. */
export async function fetchJobStl(remoteJobId: string, bounded = false): Promise<Buffer> {
  const controller = new AbortController();
  // Mesh transfers are larger than the JSON calls and get their own budget.
  const timer = setTimeout(() => controller.abort(), Math.max(TIMEOUT_MS, 120_000));
  try {
    const res = await fetch(`${BASE_URL}/jobs/${encodeURIComponent(remoteJobId)}/stl`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      const message = `Mesh service returned ${res.status} fetching the STL.`;
      if (res.status === 404 || res.status === 410) throw new MeshTerminalError(message);
      throw new Error(message);
    }
    return bounded ? await readMeshBytes(res, maxFrameBytes) : Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

export async function meshServiceHealth(): Promise<{ ok: boolean; detail: string }> {
  try {
    const health = await request<{ status: string; trellis_reachable: boolean }>("/healthz");
    return {
      ok: health.status === "ok",
      detail: health.trellis_reachable ? "TRELLIS reachable" : "TRELLIS unreachable",
    };
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
}

export function meshConfig() {
  return { baseUrl: BASE_URL, timeoutMs: TIMEOUT_MS };
}

export async function fetchOriginalMesh(remoteJobId: string, bounded = false): Promise<Buffer | null> {
  const res = await fetch(`${BASE_URL}/jobs/${encodeURIComponent(remoteJobId)}/original`, { signal: AbortSignal.timeout(120_000) });
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw new Error(`Original mesh unavailable (${res.status})`);
  return bounded ? readMeshBytes(res, maxFrameBytes) : Buffer.from(await res.arrayBuffer());
}

export async function operateMesh(bytes: Buffer, filename: string, operation: string, strength: string, rotation?: import("./meshOperations").Rotation, targetLongestMm?: number): Promise<{ stl: string; source_stl: string; report: import("./meshOperations").OperationReport }> {
  const form = new FormData();
  form.set("mesh", new Blob([new Uint8Array(bytes)]), filename);
  form.set("operation", operation); form.set("strength", strength);
  if (rotation) form.set("rotation", JSON.stringify(rotation));
  if (operation === "resize" && targetLongestMm !== undefined)
    form.set("target_longest_mm", String(targetLongestMm));
  const response = await fetch(`${BASE_URL}/operations`, { method: "POST", body: form, signal: AbortSignal.timeout(200_000) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(typeof body.detail === "string" ? body.detail : `Mesh service returned ${response.status}`);
  }
  // Two base64 STLs and the diagnostic report.
  const body = await readMeshBytes(response, 8 * Math.ceil(maxFrameBytes / 3) + 1024 * 1024);
  return JSON.parse(body.toString("utf8"));
}

export async function acknowledgeRemoteJob(id: string) {
  return request<{ ok: boolean }>(`/jobs/${encodeURIComponent(id)}/ack`, { method: "POST" });
}
export async function meshActivity() {
  return request<{ active: number; uncollected: number; recovery_held: boolean; withdrawal_version?: number }>("/activity", { cache: "no-store", redirect: "error" });
}

export async function abandonRemoteJob(id: string) {
  if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(id))
    throw new Error("Unknown mesh job identifier.");
  const response = await request<{ok: boolean; withdrawal_version?: number}>(
    `/jobs/${id}`, { method: "DELETE", redirect: "error" });
  if (response?.ok !== true || response.withdrawal_version !== 1)
    throw new Error("Mesh service does not support durable cleanup yet.");
}

export async function withdrawRemoteJob(id: string) {
  const response = await fetch(`${BASE_URL}/jobs/${encodeURIComponent(id)}/withdraw`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(3000),
  });
  const body = response.status === 200 ? await response.json() : null;
  if (body?.withdrawn !== true || body?.withdrawal_version !== 1 || body?.job_id !== id)
    throw new Error("Mesh withdrawal was not confirmed.");
}

export async function inspectStl(bytes: Buffer) {
  const form = new FormData();
  form.set("mesh", new Blob([new Uint8Array(bytes)]), "version.stl");
  form.set("operation", "inspect");
  return fetch(`${BASE_URL}/operations`, {
    method: "POST", body: form, signal: AbortSignal.timeout(75_000),
    cache: "no-store", redirect: "error",
  });
}

import { createHash } from "node:crypto";
import type { CompletionDiagnostics } from "./completion";

export const REVIEW_MODEL = "google/gemini-4-argon";
// Separate from the design model policy; never substitute another model.
export const REVIEW_PRICE_CAPS = { prompt: 2, completion: 10, image: 0.000002, request: 0 };
export type MeshFacts = { triangles: number; dimensions: number[]; units: string; sha256: string };
export type ReviewFindings = {
  summary: string;
  findings: { severity: "concern" | "observation"; evidence: "measured" | "visual" | "inferred"; detail: string }[];
  unknowns: string[];
  nextChecks: string[];
};
export type EngineeringReview = ReviewFindings & {
  schemaVersion: 1; generationId: string; reviewedAt: number; model: string;
  brief: string; facts: MeshFacts; views: string[]; diagnostics: CompletionDiagnostics;
};

export function measureStl(bytes: Buffer): MeshFacts {
  if (!bytes.length || bytes.length > 64 * 1024 * 1024) throw new Error("Review supports STL files up to 64 MiB.");
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let vertices = 0;
  function vertex(x: number, y: number, z: number) {
    for (const [i, value] of [x, y, z].entries()) {
      if (!Number.isFinite(value)) throw new Error("STL contains invalid coordinates.");
      min[i] = Math.min(min[i], value); max[i] = Math.max(max[i], value);
    }
    if (++vertices > 3_000_000) throw new Error("Review supports up to one million triangles.");
  }
  const triangles = bytes.length >= 84 ? bytes.readUInt32LE(80) : 0;
  if (triangles && 84 + triangles * 50 === bytes.length) {
    for (let i = 0; i < triangles; i++) for (let v = 0; v < 3; v++) {
      const offset = 84 + i * 50 + 12 + v * 12;
      vertex(bytes.readFloatLE(offset), bytes.readFloatLE(offset + 4), bytes.readFloatLE(offset + 8));
    }
  } else {
    const source = bytes.toString("utf8");
    if (!/^\s*solid\b/i.test(source) || !/endsolid\b/i.test(source)) throw new Error("STL is malformed or unsupported.");
    for (const match of source.matchAll(/\bvertex\s+(\S+)\s+(\S+)\s+(\S+)/gi)) vertex(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  if (!vertices || vertices % 3) throw new Error("STL has no complete triangles.");
  return { triangles: vertices / 3, dimensions: max.map((value, i) => value - min[i]),
    units: "STL coordinate units; millimeters assumed by the app, not encoded in STL", sha256: createHash("sha256").update(bytes).digest("hex") };
}

const string = { type: "string" };
export const REVIEW_FORMAT = { type: "json_schema", json_schema: { name: "engineering_review", strict: true, schema: {
  type: "object", additionalProperties: false, required: ["summary", "findings", "unknowns", "nextChecks"],
  properties: {
    summary: string,
    findings: { type: "array", items: { type: "object", additionalProperties: false, required: ["severity", "evidence", "detail"], properties: {
      severity: { type: "string", enum: ["concern", "observation"] }, evidence: { type: "string", enum: ["measured", "visual", "inferred"] }, detail: string,
    } } },
    unknowns: { type: "array", items: string }, nextChecks: { type: "array", items: string },
  },
} } };

export function parseReview(text: string): ReviewFindings {
  const value = JSON.parse(text);
  const validText = (v: unknown) => typeof v === "string" && v.trim().length > 0 && v.length <= 4000;
  const texts = (v: unknown) => Array.isArray(v) && v.length <= 20 && v.every(validText);
  if (!value || !validText(value.summary) || !texts(value.unknowns) || !texts(value.nextChecks) || !Array.isArray(value.findings) || value.findings.length > 20 || !value.findings.every((f: Record<string, unknown>) => f && ["concern", "observation"].includes(String(f.severity)) && ["measured", "visual", "inferred"].includes(String(f.evidence)) && validText(f.detail))) {
    throw new Error("The engineering review returned an invalid report. No model changes were made.");
  }
  // Only known fields survive. Model output cannot set provenance or measured facts.
  return { summary: value.summary, findings: value.findings.map((f: ReviewFindings["findings"][number]) => ({ severity: f.severity, evidence: f.evidence, detail: f.detail })), unknowns: value.unknowns, nextChecks: value.nextChecks };
}

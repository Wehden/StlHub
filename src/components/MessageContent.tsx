import type { Message } from "@/lib/types";

const reportHeader = "Reconstructed a mesh from your image with TRELLIS and converted it to an STL.";
const olderHeader = "Reconstructed a mesh from your image with TRELLIS and conditioned it for printing.";
const disclaimer = "Watertight means closed edges; it does not establish printability. Wall thickness, self-intersections, supports, and slicer behavior still need checking.";
const voxelWarning = "The surface was rebuilt on a voxel grid. Fine detail may be lost and gaps bridged; watertight does not mean the shape was preserved.";

const historicalWarnings = [
  /^- Topology defects: \d+ boundary edges and \d+ non-manifold edges\.$/,
  /^- Face winding is inconsistent\.$/,
  /^- \d+ face-connected surface components; a single solid has not been established\. On a closed mesh these may be separate parts, cavities, or overlapping shells; non-manifold edges can also split face adjacency\. Do not automatically fill or union them\.$/,
  /^- Closed surface has non-positive signed volume; solid orientation needs review\.$/,
  /^- Thin-region warning: \d+\/\d+ sampled rays hit another surface within 0\.4 mm\. Compare with your printer's line width and inspect sliced toolpaths\. This is a screening distance, not a certified wall-thickness limit\.$/,
  /^- Some thickness rays missed a second surface; thin-region screening is incomplete\.$/,
  /^- Thin-region screening could not complete; wall thickness is unverified\.$/,
];

// Only collapse complete historical templates. Leave quoted reports and free-form replies alone.
function previousReport(content: string): string | null {
  const lines = content.split("\n");
  const [header, blank, closed, bodies, faces] = lines;
  if ((header !== reportHeader && header !== olderHeader) || blank !== "" ||
      !/^- Watertight: (yes|no)$/.test(closed) || !/^- Bodies: \d+ in, \d+ out$/.test(bodies) ||
      !/^- Faces: [\d,]+ in, [\d,]+ out$/.test(faces)) return null;
  let i = 5;
  if (/^- Volume drift: -?\d+\.\d{4}%$/.test(lines[i])) i++;
  if (header === reportHeader) {
    if (lines[i++] !== "" || lines[i++] !== disclaimer) return null;
    while (historicalWarnings.some(pattern => pattern.test(lines[i]))) i++;
  }
  const prefix = "- Repairs applied: ";
  const repairs = lines[i]?.startsWith(prefix) ? lines[i++].slice(prefix.length).split(", ") : [];
  if (!repairs.every(item => /^(?:triage|body \d+\/\d+: (?:orient|pymeshfix)|voxel remesh)$/.test(item))) return null;
  const voxel = repairs.includes("voxel remesh");
  if (voxel && (lines[i++] !== "" || lines[i++] !== voxelWarning)) return null;
  const refused = i < lines.length;
  if (refused && (lines[i++] !== "" || !/^The conditioning ladder refused a repair: .+\. Inspect and repair the mesh before printing\.$/.test(lines[i++]))) return null;
  if (i !== lines.length) return null;
  const summary = ["STL created."];
  if (closed === "- Watertight: no" || refused) summary.push("Automatic repair was incomplete. Check the model before printing.");
  if (voxel) summary.push("The voxel rebuild may have removed detail or closed gaps.");
  return summary.join(" ");
}

export function MessageContent({ content, role }: Pick<Message, "content" | "role">) {
  if (role === "user") return <span className="whitespace-pre-wrap break-words">{content}</span>;
  const summary = role === "assistant" ? previousReport(content) : null;
  if (summary) return <>
    <span>{summary}</span>
    <details className="mt-2">
      <summary className="cursor-pointer text-sm text-neutral-300">Previous report</summary>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm">{content}</p>
    </details>
  </>;
  // Keep source available without making every generated script a full page.
  const parts = content.split(/(```[\s\S]*?```)/g);
  return <>{parts.map((part, index) => part.startsWith("```") ? (
    <details key={index} className="my-2 rounded border border-border p-2">
      <summary className="cursor-pointer text-xs text-neutral-400">View source code</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre text-xs">{part.replace(/^```[^\n]*\n?/, "").replace(/```$/, "")}</pre>
    </details>
  ) : <span key={index} className="whitespace-pre-wrap break-words">{part}</span>)}</>;
}

/**
 * A project's brief: the ONE instruction set every version in the group is an
 * attempt at.
 *
 * It has to stay current. "Try another method" re-runs the brief, and visual QA
 * judges a render against it — so a brief frozen at the first message rebuilds a
 * cube after the user has asked for a mounting hole, and lets the judge pass a
 * render of the wrong object because all it was shown was "make the hole larger".
 *
 * Refinements are appended verbatim rather than summarised by a model: this text
 * is the source of truth for later builds, and a paraphrase that drops a
 * dimension is a worse failure than a brief that grows.
 */

const REFINEMENTS_HEADER = "Refinements, in order:";
const MAX_BRIEF_CHARS = 6000;

function split(brief: string): { base: string; refinements: string[] } {
  const at = brief.indexOf(`\n\n${REFINEMENTS_HEADER}\n`);
  if (at === -1) return { base: brief.trim(), refinements: [] };
  const refinements = brief
    .slice(at + REFINEMENTS_HEADER.length + 3)
    .split("\n")
    .map((line) => line.replace(/^- /, "").trim())
    .filter(Boolean);
  return { base: brief.slice(0, at).trim(), refinements };
}

function join(base: string, refinements: string[]): string {
  if (refinements.length === 0) return base;
  return `${base}\n\n${REFINEMENTS_HEADER}\n${refinements.map((r) => `- ${r}`).join("\n")}`;
}

/** The brief with one more refinement folded in. A project with no brief yet
 * takes the refinement AS its brief. */
export function withRefinement(brief: string | null, refinement: string): string {
  const text = refinement.replace(/\s*\n\s*/g, " ").trim();
  if (!brief || !brief.trim()) return text;

  const { base, refinements } = split(brief);
  // A resent message (after a failed turn, say) is not a second requirement.
  if (refinements[refinements.length - 1] === text || (!refinements.length && base === text)) {
    return join(base, refinements);
  }
  refinements.push(text);

  // Bounded, oldest refinement first. The base is never dropped: it names the
  // object, and every refinement is relative to it.
  while (refinements.length > 1 && join(base, refinements).length > MAX_BRIEF_CHARS) {
    refinements.shift();
  }
  return join(base, refinements);
}

/**
 * The brief for a build that starts from an image: what the user typed, plus what
 * the vision model read off the picture. Either may be missing; with neither
 * there is nothing to say and the caller gets null.
 */
export function imageBrief(instruction: string, imageReading: string | null): string | null {
  if (instruction && imageReading) {
    return `${instruction}\n\n[reference image read as]\n${imageReading}`;
  }
  return instruction || imageReading || null;
}

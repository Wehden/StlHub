import { executeGenerate } from "./generateTask";
import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import { previewMeshOperation } from "@/lib/meshOperations";
import { routeMeshChat } from "@/lib/llm";
import { runDesign } from "@/lib/design";
import { renderScad } from "@/lib/openscad";
import {
  addGeneration,
  addMessage,
  getGeneration,
  getLatestGeneration,
  getMessages,
  getOwnedProject,
  setProjectBrief,
  touchProject,
} from "@/lib/queries";
import { reviewWithinBudget } from "@/lib/enrich";
import { withRefinement } from "@/lib/brief";



/**
 * Previous-turn feedback for the model: a compile error if the last script failed,
 * otherwise a visual-QA finding if the render compiled but did not look right.
 */
function previousFeedback(generation: ReturnType<typeof getLatestGeneration>) {
  if (!generation) return { previousScad: null, previousError: null, previousReview: null };
  if (generation.error) {
    return {
      previousScad: generation.scad_code,
      previousError: generation.error,
      previousReview: null,
    };
  }
  // review_matches is null when unreviewed, 0 when the VLM saw a mismatch.
  if (generation.review_matches === 0 && generation.review_json) {
    try {
      const review = JSON.parse(generation.review_json) as {
        observations: string;
        problems: string[];
      };
      const problems = review.problems.map((p) => `- ${p}`).join("\n");
      return {
        previousScad: generation.scad_code,
        previousError: null,
        previousReview: `${review.observations}${problems ? `\n\nProblems:\n${problems}` : ""}`,
      };
    } catch {
      // A malformed stored review is not worth failing the turn over.
    }
  }
  return { previousScad: generation.scad_code, previousError: null, previousReview: null };
}

export async function executeChat(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const project = getOwnedProject(id, identity);
  if (!project) {
    return privateJson({ error: "Project not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));
  const userText = typeof body?.message === "string" ? body.message.trim() : "";
  if (!userText) {
    return privateJson({ error: "message is required" }, { status: 400 });
  }

  const history = getMessages(id);
  const previousGeneration = typeof body.generationId === "string" ? getGeneration(body.generationId) : getLatestGeneration(id);
  if (body.generationId && (!previousGeneration || previousGeneration.project_id !== id)) {
    return privateJson({error:"Version not found"},{status:404});
  }

  // Route the operation, not access to chat. Mesh conversations can select
  // SCAD explicitly; ordinary questions and mesh edits never switch implicitly.
  let canGenerateScad = previousGeneration?.source === "openscad";
  if (!previousGeneration || previousGeneration.has_stl) {
    let route: Awaited<ReturnType<typeof routeMeshChat>> = "discussion";
    try { route = await routeMeshChat(userText, history); }
    catch { /* Router failure keeps the existing conversation available. */ }
    if (route === "generate-mesh") {
      return executeGenerate(new Request(request.url, { method: "POST", headers: request.headers,
        body: JSON.stringify({ method: "generated-image", model: project.model,
          message: withRefinement(project.brief, userText) }) }), { params: Promise.resolve({ id }) });
    }
    if (previousGeneration && (route === "repair" || route.startsWith("smooth-"))) {
      try {
        const preview = await previewMeshOperation(id, identity, previousGeneration.id, route === "repair" ? "repair" : "smooth", route === "repair" ? "medium" : route.slice(7));
        addMessage(id, "user", userText);
        const assistantMessage = addMessage(id, "assistant", `Prepared ${preview.report.operation} on version ${previousGeneration.id.slice(0, 8)}: ${preview.report.faces_in} → ${preview.report.faces_out} triangles, maximum measured movement ${preview.report.max_displacement_mm.toFixed(3)} mm. ${preview.report.warnings.join(" ")} Compare the preview before saving a new version. This does not resolve scale, orientation, thickness, or missing mechanisms.`);
        return privateJson({preview, assistantMessage, generation:null});
      } catch (error) {
        addMessage(id, "user", userText);
        const assistantMessage = addMessage(id, "assistant", error instanceof Error ? error.message : "Mesh operation failed; original retained");
        return privateJson({ assistantMessage, generation: null });
      }
    }
    canGenerateScad = canGenerateScad || route === "scad";
  }
  const context = canGenerateScad ? { ...previousFeedback(previousGeneration), projectBrief: project.brief } : {
    meshInfo: JSON.stringify({
      brief: project.brief,
      caption: previousGeneration?.caption,
      printability: previousGeneration?.printability_json,
      visualReview: previousGeneration?.review_json,
      engineeringReview: previousGeneration?.engineering_review,
      savedOperation: previousGeneration?.operation_report,
      generationId: previousGeneration?.id,
    }),
  };

  addMessage(id, "user", userText);


  let result;
  try {
    result = await runDesign(id, body.model ?? project.model, history, userText, context);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to reach the design model.";
    return privateJson({ error: message }, { status: 502 });
  }

  const assistantMessage = addMessage(id, "assistant", result.assistantText, result.attribution);

  let generation = null;
  let review = null;
  let reviewPending = false;
  if (canGenerateScad && result.scadCode) {
    const generationId = crypto.randomUUID();
    const rendered = await renderScad(generationId, result.scadCode);
    generation = addGeneration(
      id,
      result.scadCode,
      rendered.stlOk,
      rendered.thumbnailOk,
      rendered.error,
      generationId,
      "openscad",
      "parametric",
      result.attribution
    );

    // The turn produced a new version, so the refinement is now part of what the
    // group is for. Only on a version: a question ("how thick is the wall?") gets
    // a text answer and changes nothing about the brief. This also gives a brief
    // to a project that never had one.
    const brief = withRefinement(project.brief, userText);
    if (brief !== project.brief) setProjectBrief(id, brief);

    if (rendered.stlOk && rendered.thumbnailOk) {
      // Judged against the WHOLE brief, not this message. "Make the hole larger"
      // names neither the object nor its other features, and the judge never sees
      // the thread — on the fragment alone it can pass a render of the wrong part.
      ({ pending: reviewPending } = await reviewWithinBudget(generationId, brief));
      generation = getGeneration(generationId) ?? generation;
      review = generation.review_json ? JSON.parse(generation.review_json) : null;
    }
  }

  touchProject(id);

  return privateJson({
    assistantMessage,
    generation,
    review,
    reviewPending,
    modelUsed: result.attribution.responseModelId ?? result.attribution.modelId,
    modelAttribution: result.attribution,
    modelFellBackFrom: null,
  });
}

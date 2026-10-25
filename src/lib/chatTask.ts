import { executeGenerate } from "./generateTask";
import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import { previewMeshOperation } from "@/lib/meshOperations";
import { routeMeshChat } from "@/lib/llm";
import { runDesign } from "@/lib/design";
import {
  addMessage,
  getGeneration,
  getLatestGeneration,
  getMessages,
  getOwnedProject,
  touchProject,
} from "@/lib/queries";
import { withRefinement } from "@/lib/brief";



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

  // Chat can discuss any saved version, but can only build meshes.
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
  }
  const context = {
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

  touchProject(id);

  return privateJson({
    assistantMessage,
    generation: null,
    review: null,
    reviewPending: false,
    modelUsed: result.attribution.responseModelId ?? result.attribution.modelId,
    modelAttribution: result.attribution,
    modelFellBackFrom: null,
  });
}

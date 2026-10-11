import type { MethodInfo } from "./types";
import { isImageGenConfigured } from "./imagegen";
import { isMeshServiceConfigured } from "./mesh";

/**
 * Automatic routing and the three explicit ways to build a version.
 *
 * Method is the primary choice because it decides everything downstream: what
 * you get (an editable script vs a fixed mesh), how long it takes (seconds vs
 * minutes), and whether a design model is even involved. Which model to use is a
 * detail within that.
 *
 * MethodInfo lives in ./types, so the client and this builder cannot drift.
 */

export type { MethodInfo };

export function buildMethods(): MethodInfo[] {
  const imageGen = isImageGenConfigured();
  const mesh = isMeshServiceConfigured();

  return [
    {
      value: "auto",
      label: "Automatic",
      tagline: "Choose the method for the shape",
      output: "A mesh for organic shapes; a script for precise geometric parts",
      speed: "Seconds to minutes",
      bestFor: "Start here: animals, sculptures, or functional parts",
      usesDesignModel: true,
      usesImageModel: true,
      needsUpload: false,
      available: true,
      unavailableReason: null,
      note: "SCAD is used only for clear geometric requirements. Organic or uncertain shapes use image-to-3D; unavailable services never trigger a SCAD fallback.",
    },
    {
      value: "parametric",
      label: "Parametric",
      tagline: "A model writes OpenSCAD, the app compiles it",
      output: "An STL plus the script that made it — editable, re-runnable",
      speed: "Seconds",
      bestFor: "Geometric parts: brackets, clips, spacers, enclosures, anything dimensioned",
      usesDesignModel: true,
      usesImageModel: false,
      needsUpload: false,
      available: true,
      unavailableReason: null,
      note: null,
    },
    {
      value: "generated-image",
      label: "Generated image → 3D",
      tagline: "An image model draws it, TRELLIS rebuilds it in 3D",
      output: "A mesh STL. No script, so it cannot be re-edited parametrically",
      speed: "Minutes — queued on one shared GPU",
      bestFor: "Organic, sculptural, lifelike, or freeform shapes",
      usesDesignModel: false,
      usesImageModel: true,
      needsUpload: false,
      available: imageGen && mesh,
      unavailableReason: !imageGen
        ? "Needs an OpenRouter key (STL_HUB_KEY) to draw the reference."
        : !mesh
          ? "Needs the mesh service for reconstruction."
          : null,
      note: null,
    },
    {
      value: "uploaded-image",
      label: "Your image → 3D",
      tagline: "Attach a photo or sketch and rebuild it in 3D",
      output: "A mesh STL, or a script if the shape turns out to be parametric",
      speed: "Minutes — queued on one shared GPU",
      bestFor: "Recreating something you can photograph, or working from a sketch",
      // An upload takes one of TWO paths, chosen by the vision model: a shape it
      // reads as parametric is written as OpenSCAD by the selected design model
      // (see api/projects/[id]/image), and only the other path goes to TRELLIS.
      // So the design selector belongs here — without it the user cannot choose
      // the model that actually writes their script.
      usesDesignModel: true,
      usesImageModel: false,
      needsUpload: true,
      // Reconstruction needs the mesh service; reading an image into a
      // parametric brief does not, and .env.local.example promises that path
      // keeps working without it. Disabling the whole method broke that promise.
      available: true,
      unavailableReason: null,
      note: mesh
        ? "The design model is used only if the image reads as a parametric shape — a reconstruction ignores it."
        : "Without the mesh service, only images that read as parametric shapes can be built; anything organic will be refused.",
    },
  ];
}

/**
 * A short, curated set of image models, all verified present on OpenRouter with
 * "image" among their output modalities (2026-09-17). Any other slug still works
 * through IMAGEGEN_MODEL; this list is for the picker, not a restriction.
 */
export const IMAGE_MODELS: { value: string; label: string; note: string }[] = [
  {
    value: "google/gemini-3-pro-image",
    label: "Gemini 3 Pro Image",
    note: "Best detail. The default.",
  },
  {
    value: "google/gemini-2.5-flash-image",
    label: "Gemini 2.5 Flash Image",
    note: "Cheapest and quickest.",
  },
  {
    value: "google/gemini-3.1-flash-image",
    label: "Gemini 3.1 Flash Image",
    note: "Newer flash generation.",
  },
  { value: "openai/gpt-5-image", label: "GPT-5 Image", note: "OpenAI's image model." },
];

export function defaultImageModel(): string {
  return process.env.IMAGEGEN_MODEL ?? "google/gemini-3-pro-image";
}

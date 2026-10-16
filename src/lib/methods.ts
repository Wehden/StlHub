import type { MethodInfo } from "./types";
import { isImageGenConfigured } from "./imagegen";
import { isMeshServiceConfigured } from "./mesh";

/**
 * The default image pipeline and the three explicit ways to build a version.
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

  const imageUnavailable = !imageGen
    ? "Needs an OpenRouter key (STL_HUB_KEY) to draw the reference."
    : !mesh ? "Needs the mesh service for reconstruction." : null;

  return [
    {
      value: "auto",
      label: "Generated image → 3D (default)",
      tagline: "Generate a reference image, then reconstruct it in 3D",
      output: "A generated reference image reconstructed as a mesh",
      speed: "Minutes — queued on one shared GPU",
      bestFor: "Start here: the primary mesh pipeline",
      usesDesignModel: false,
      usesImageModel: true,
      needsUpload: false,
      available: imageGen && mesh,
      unavailableReason: imageUnavailable,
      note: "Uses image-based generation. Select Parametric for an editable OpenSCAD design.",
    },
    {
      value: "parametric",
      label: "Parametric",
      tagline: "A model writes OpenSCAD, the app compiles it",
      output: "An STL plus the script that made it — editable, re-runnable",
      speed: "Seconds to minutes",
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
      unavailableReason: imageUnavailable,
      note: null,
    },
    {
      value: "uploaded-image",
      label: "Your image → 3D",
      tagline: "Attach a photo or sketch and rebuild it in 3D",
      output: "A mesh STL; SCAD is available only through an explicit method switch",
      speed: "Minutes — queued on one shared GPU",
      bestFor: "Recreating something you can photograph, or working from a sketch",
      usesDesignModel: false,
      usesImageModel: false,
      needsUpload: true,
      available: mesh,
      unavailableReason: mesh ? null : "Needs the mesh service for reconstruction.",
      note: mesh
        ? "Uploads use mesh reconstruction by default. SCAD requires an explicit choice."
        : "The mesh service is unavailable. An explicit parametric request is a separate alternative.",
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

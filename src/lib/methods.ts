import type { MethodInfo } from "./types";
import { isImageGenConfigured } from "./imagegen";
import { isMeshServiceConfigured } from "./mesh";

/** Available build methods. Historical parametric versions remain readable. */

export type { MethodInfo };

export function buildMethods(): MethodInfo[] {
  const imageGen = isImageGenConfigured();
  const mesh = isMeshServiceConfigured();

  const imageUnavailable = !imageGen
    ? "Needs an OpenRouter key (STL_HUB_KEY) to draw the reference."
    : !mesh ? "Needs the mesh service for reconstruction." : null;

  return [
    {
      value: "generated-image",
      label: "Generate an image",
      tagline: "Compare three generated images, then choose one to turn into 3D.",
      output: "A 3D model you can download as an STL",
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
      label: "Upload an image",
      tagline: "Start with a photo or sketch and turn it into a 3D model.",
      output: "A 3D model you can download as an STL",
      bestFor: "Recreating something you can photograph, or working from a sketch",
      usesDesignModel: false,
      usesImageModel: false,
      needsUpload: true,
      available: mesh,
      unavailableReason: mesh ? null : "Needs the mesh service for reconstruction.",
      note: null,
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

import type { BuildMethod } from "./types";
import { isImageGenConfigured } from "./imagegen";
import { isMeshServiceConfigured } from "./mesh";

/**
 * The three ways to build a version, as the UI presents them.
 *
 * Method is the primary choice because it decides everything downstream: what
 * you get (an editable script vs a fixed mesh), how long it takes (seconds vs
 * minutes), and whether a design model is even involved. Which model to use is a
 * detail within that.
 */

export type MethodInfo = {
  value: BuildMethod;
  label: string;
  tagline: string;
  /** What the user ends up holding. */
  output: string;
  speed: string;
  bestFor: string;
  /** Does this method use the design-model selector? */
  usesDesignModel: boolean;
  /** Does it use the image-model selector? */
  usesImageModel: boolean;
  needsUpload: boolean;
  available: boolean;
  unavailableReason: string | null;
};

export function buildMethods(): MethodInfo[] {
  const imageGen = isImageGenConfigured();
  const mesh = isMeshServiceConfigured();

  return [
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
    },
    {
      value: "generated-image",
      label: "Generated image → 3D",
      tagline: "An image model draws it, TRELLIS rebuilds it in 3D",
      output: "A mesh STL. No script, so it cannot be re-edited parametrically",
      speed: "Minutes — queued on one shared GPU",
      bestFor: "Organic or sculptural shapes that scripted CAD cannot express",
      usesDesignModel: false,
      usesImageModel: true,
      needsUpload: false,
      available: imageGen && mesh,
      unavailableReason: !imageGen
        ? "Needs an OpenRouter key (STL_HUB_KEY) to draw the reference."
        : !mesh
          ? "Needs the mesh service for reconstruction."
          : null,
    },
    {
      value: "uploaded-image",
      label: "Your image → 3D",
      tagline: "Attach a photo or sketch and rebuild it in 3D",
      output: "A mesh STL, or a script if the shape turns out to be parametric",
      speed: "Minutes — queued on one shared GPU",
      bestFor: "Recreating something you can photograph, or working from a sketch",
      usesDesignModel: false,
      usesImageModel: false,
      needsUpload: true,
      available: mesh,
      unavailableReason: mesh ? null : "Needs the mesh service for reconstruction.",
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

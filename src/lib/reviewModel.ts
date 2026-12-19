/** Fixed engineering-review policy, shared with browser labels. */
export const REVIEW_MODEL = "google/gemini-4-carbon";
export const REVIEW_MODEL_LABEL = "Gemini 4 Carbon";
// Catalogue-compatible units: USD per million text tokens and per input image.
// Keep review pricing separate from generation pricing; never substitute models.
export const REVIEW_PRICE_CAPS = { prompt: 4, completion: 20, image: 0.000004, request: 0 };

export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.6-flash";

// Both bundled Flash options support minimal thinking. Pro uses low for short tasks.
export const USE_MINIMAL_THINKING = ["gemini-3.6-flash", "gemini-3.5-flash-lite"]
  .includes(GEMINI_MODEL.replace(/^models\//, ""));

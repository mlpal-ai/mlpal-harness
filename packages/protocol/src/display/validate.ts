/**
 * The heavy half of the display protocol: validating a block (the chart grammar, the cost walker) and a Show input.
 * Its own subpath export, "@mlpal/harness-protocol/validate", so a client that only reads envelopes does not bundle it;
 * the package root re-exports it too, for the engine and yodex.
 */
export { blockRows, validateBlock } from "./blocks.js";
export { moreBlockCost } from "./more-checks.js";
// what a client runs to draw a what-if, beside its check: one copy of the model for the page that already has this
export { compileWhatif, defaultSetting, formatInput, formatWhatif, lookOf, optionSetting, recommendedOption, runWhatif, sameSetting, stepDigits } from "./whatif.js";
export { fallbackInputSchema, inertFallbackText, type FallbackInput } from "./fallback.js";
export * from "./show.js";
export { chartCost, type ChartCostCheck } from "./cost.js";
export { checkMediaSpec, mediaByteCap, humanBytes, imageInfo, MEDIA_EXTENSION, mediaFallback, mediaFallbackLines, mediaPaths, sniffMedia, type MediaCheckOptions, type MediaFacts, type MediaFactsMap, type MediaProbeFault, type MediaProbeResult } from "./media.js";
export { checkAppShowSpec, widgetFallback } from "./app-check.js";

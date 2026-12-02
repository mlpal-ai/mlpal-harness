/**
 * The heavy half of the display protocol: validating a block (the chart grammar, the cost walker) and a Show input.
 * Its own subpath export, "@mlpal/harness-protocol/validate", so a client that only reads envelopes does not bundle it;
 * the package root re-exports it too, for the engine and yodex.
 */
export { blockRows, validateBlock } from "./blocks.js";
export { moreBlockCost } from "./more-checks.js";
export { fallbackInputSchema, type FallbackInput } from "./fallback.js";
export * from "./show.js";
export { chartCost, type ChartCostCheck } from "./cost.js";
export { checkMediaSpec, mediaByteCap, humanBytes, imageInfo, MEDIA_EXTENSION, mediaFallback, mediaFallbackLines, mediaPaths, sniffMedia, type MediaCheckOptions, type MediaFacts, type MediaFactsMap, type MediaProbeFault, type MediaProbeResult } from "./media.js";

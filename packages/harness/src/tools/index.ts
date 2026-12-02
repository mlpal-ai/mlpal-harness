import { bashOutputTool, bashTool, killTool } from "./builtin/bash";
import { digestTool } from "./builtin/digest";
import { editTool, readTool, writeTool } from "./builtin/files";
import { exitPlanModeTool } from "./builtin/plan";
import { globTool, grepTool, listTool } from "./builtin/search";
import { webFetchTool } from "./builtin/web";
export { createEgressWebFetchTool, pathUnderBase } from "./builtin/web";
import { ToolRegistry } from "./registry";
import type { Tool } from "./types";

export * from "./types";
export * from "./registry";
export { backgroundTasks } from "./builtin/background";
export { digestTool } from "./builtin/digest";
export { monitorTool, setMonitorLimit } from "./builtin/bash";
export {
  createAskUserQuestionTool,
  formatFormAnswer,
  formatOutcome,
  formOf,
  type AskAnswer,
  type AskOption,
  type AskOutcome,
  type AskQuestion,
  type PresentQuestions,
} from "./builtin/ask";

export const BUILTIN_TOOLS: Tool<unknown>[] = [
  readTool,
  writeTool,
  editTool,
  bashTool,
  globTool,
  grepTool,
  listTool,
  webFetchTool,
  bashOutputTool,
  killTool,
  exitPlanModeTool,
] as Tool<unknown>[];

export function defaultRegistry(): ToolRegistry {
  const r = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) r.register(t);
  return r;
}
export { createAskModelTool, createListModelsTool, resolveModelRef, type GatewayToolDeps, type AskModelInput } from "./builtin/gateway";
export { createGenerateImageTool, estimateFromPrices, IMAGE_ASK_OVER_CU, imageAskDetail, imageAskReason, RESUBMIT_WITHIN_MS, type GenerateImageDeps, type ImageEstimateQuery } from "./builtin/image";
export { createWebSearchTools, parseSearchResult, SEARCH_MAX_CHARS, SEARCH_MAX_SOURCES, RESEARCH_HEAD_CHARS, type SearchKind, type WebSearchDeps, type SearchAnswer } from "./builtin/websearch";

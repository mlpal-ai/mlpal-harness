/**
 * Every tool schema the engine hands a model is valid for every provider: no `enum` or `const` with a value that is not
 * a string. Gemini's SDK takes only string enums and refuses a whole request whose tools carry `enum: [true]` (Show's
 * `simulated` did, 6 Dec 2026: "5 validation errors for GenerateContentConfig").
 */
import { describe, expect, test } from "bun:test";
import { BLOCK_KINDS, type DisplayKind, MEDIA_KINDS } from "@mlpal/harness-protocol";
import { SHOW_JSON_SCHEMA, SHOW_MEDIA_JSON_SCHEMA, showJsonSchemaFor } from "../src/display/schema";
import { createAskModelTool, createListModelsTool, createGenerateImageTool, createWebSearchTools, defaultRegistry } from "../src/tools";
import { createCriteriaTool } from "../src/criteria";
import { createMemorizeTool } from "../src/memory/derived";
import { createSkillTool } from "../src/skills/skills";
import { createHandoffTool, createListPeersTool } from "../src/subagent/coordination";
import { createTaskTool } from "../src/subagent/task";
import { createTaskTools } from "../src/tasks/tools";
import { createAskUserQuestionTool } from "../src/tools/builtin/ask";
import { createLspTool } from "../src/tools/builtin/lsp";
import { createPeerTools } from "../src/tools/builtin/peers";
import { createToolSearchTool } from "../src/tools/builtin/toolsearch";
import { createEgressWebFetchTool, createWebFetchTool } from "../src/tools/builtin/web";
import { createWorkflowTool } from "../src/workflow/tool";

/** Every place under `node` where an enum or const holds a value that is not a string. */
function nonStringEnums(node: unknown, path = "$"): string[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => nonStringEnums(n, `${path}[${i}]`));
  if (typeof node !== "object" || node === null) return [];
  const o = node as Record<string, unknown>;
  const here: string[] = [];
  if (Array.isArray(o.enum) && o.enum.some((v) => typeof v !== "string")) here.push(`${path}.enum ${JSON.stringify(o.enum)}`);
  if ("const" in o && typeof o.const !== "string") here.push(`${path}.const ${JSON.stringify(o.const)}`);
  return [...here, ...Object.entries(o).flatMap(([k, v]) => nonStringEnums(v, `${path}.${k}`))];
}

const stub = {} as never;
const offered: Array<[string, unknown]> = [
  ...defaultRegistry().schemas().map((s) => [s.name, s.input_schema] as [string, unknown]),
  ["Show", SHOW_JSON_SCHEMA],
  ["Show (media)", SHOW_MEDIA_JSON_SCHEMA],
  ["Show (every kind)", showJsonSchemaFor(new Set<DisplayKind>([...BLOCK_KINDS, ...MEDIA_KINDS] as DisplayKind[]))],
  // every factory the hosts use to offer a tool, built with stand-in dependencies: only the schema is read
  ...[
    createAskModelTool(stub),
    createListModelsTool(stub),
    createGenerateImageTool(stub),
    ...createWebSearchTools(stub),
    createTaskTool(stub),
    createSkillTool([]),
    createCriteriaTool(stub),
    createAskUserQuestionTool(stub),
    createMemorizeTool(stub),
    createWorkflowTool(stub, []),
    ...createPeerTools(stub),
    createListPeersTool(stub),
    createHandoffTool(stub),
    createLspTool({ languages: () => ["typescript"] } as never),
    createWebFetchTool(),
    createEgressWebFetchTool(stub, "http://egress.invalid"),
    ...createTaskTools(stub),
    createToolSearchTool(stub, stub),
  ].map((t) => [t.name, t.jsonSchema] as [string, unknown]),
];

describe("tool schemas are valid for every provider", () => {
  test.each(offered)("%s: no enum or const that is not a string", (_name, schema) => {
    expect(nonStringEnums(schema)).toEqual([]);
  });

  test("the walk finds a boolean enum where there is one", () => {
    expect(nonStringEnums({ properties: { a: { enum: [true] }, b: { items: { const: 1 } } } })).toEqual(["$.properties.a.enum [true]", "$.properties.b.items.const 1"]);
  });
});

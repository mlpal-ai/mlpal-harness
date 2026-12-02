import { describe, expect, test } from "bun:test";
import { BLOCK_KINDS, MORE_BLOCK_KINDS, type DisplayCaps, type HypothesesDisplay } from "@mlpal/harness-protocol";
import { createShowTool, displayInstructions, resolveDisplay, type DisplayHistory } from "../src/display";
import { SHOW_JSON_SCHEMA, showJsonSchemaFor } from "../src/display/schema";
import { JsonLogger } from "../src/obs/logger";
import { MemoryMetrics } from "../src/obs/metrics";

/**
 * The later block kinds in the engine: offered only to a client that names them, described to the model only then,
 * and the engine's own fields on them (hypothesis evidence's `verified`, the simulated frame).
 */

const WEB: DisplayCaps = { v: 1, client: "web", levels: ["text", "block"], catalogs: ["harness.v1/1"], viewport: "desktop", theme: "light", locale: "en-US", timeZone: "UTC" };
const NAMED: DisplayCaps = { ...WEB, kinds: [...BLOCK_KINDS] };
const FALLBACK = "Edge ring worn after the 25 Nov maintenance is supported; a recipe change is ruled out.";

const history = (h: Partial<DisplayHistory> = {}): DisplayHistory => ({ revisions: new Map(), toolUseIds: new Set(), verifiableIds: h.toolUseIds ?? new Set(), ...h });

function tool(caps: DisplayCaps, h: DisplayHistory = history()) {
  const logger = new JsonLogger({ level: "error", sink: () => {} });
  const show = createShowTool({ policy: resolveDisplay(caps)!, history: async () => h, logger, metrics: new MemoryMetrics() });
  return { show, call: (input: unknown) => show.call(input, { cwd: "/w", runId: "run-1" }) };
}

describe("which kinds a client is offered", () => {
  test("a client that names no kinds draws the first wave only", () => {
    expect([...resolveDisplay(WEB)!.kinds]).toEqual(["chart", "kpis", "grid"]);
  });

  test("a later kind is offered when named, alone or with others", () => {
    expect([...resolveDisplay({ ...WEB, kinds: ["log"] })!.kinds]).toEqual(["log"]);
    expect(new Set(resolveDisplay(NAMED)!.kinds)).toEqual(new Set(BLOCK_KINDS));
  });

  test("the prompt names a later kind, its smallest spec and its rule only for a client that draws it", () => {
    const first = displayInstructions(resolveDisplay(WEB)!);
    const all = displayInstructions(resolveDisplay(NAMED)!);
    for (const k of MORE_BLOCK_KINDS) {
      expect([k, first.includes(`- ${k}:`), first.includes(`\n${k}: `)]).toEqual([k, false, false]);
      expect([k, all.includes(`- ${k}:`), all.includes(`\n${k}: `)]).toEqual([k, true, true]);
    }
    expect(first).toContain("A waterfall: compute each step's start and end in the rows and draw bar with y start and y2 end.");
    expect(first).toContain("set simulated: true");
  });
});

describe("Show's schema for the later kinds", () => {
  test("the first wave's schema is unchanged for a client that draws only it", () => {
    expect(showJsonSchemaFor(resolveDisplay(WEB)!.kinds)).toBe(SHOW_JSON_SCHEMA);
  });

  test("kind lists the kinds drawn; spec names each one's members; the same set gives the same object", () => {
    const kinds = resolveDisplay({ ...WEB, kinds: ["grid", "log", "sankey"] })!.kinds;
    const js = showJsonSchemaFor(kinds) as { properties: { kind: { enum: string[] }; spec: { properties: Record<string, unknown>; description: string } } };
    expect(js.properties.kind.enum).toEqual(["chart", "kpis", "grid", "log", "sankey"]);
    for (const m of ["lines", "highlight", "total_lines", "nodes", "links", "unit"]) expect([m, m in js.properties.spec.properties]).toEqual([m, true]);
    for (const m of ["items", "options", "dies", "edges"]) expect([m, m in js.properties.spec.properties]).toEqual([m, false]);
    expect(js.properties.spec.description).toContain("log {lines, highlight?, total_lines?}");
    expect(showJsonSchemaFor(kinds)).toBe(js);
    // the base is not changed by building on it
    expect((SHOW_JSON_SCHEMA as typeof js).properties.kind.enum).toEqual(["chart", "kpis", "grid"]);
  });

  test("with every kind it keeps to what Anthropic, OpenAI and Google tool schemas all accept, and stays small", () => {
    const js = showJsonSchemaFor(resolveDisplay(NAMED)!.kinds);
    const bad: string[] = [];
    const walk = (n: unknown, at: string, isMap = false): void => {
      if (Array.isArray(n)) return n.forEach((x, i) => walk(x, `${at}[${i}]`));
      if (!n || typeof n !== "object") return;
      const o = n as Record<string, unknown>;
      if (isMap) return Object.entries(o).forEach(([k, v]) => walk(v, `${at}.${k}`));
      for (const k of ["$ref", "$defs", "definitions", "oneOf", "allOf", "not", "const", "additionalProperties", "patternProperties", "$schema"]) if (k in o) bad.push(`${at}: ${k}`);
      if ("type" in o && typeof o.type !== "string") bad.push(`${at}: type ${JSON.stringify(o.type)}`);
      if (o.type === "object" && !(o.properties && Object.keys(o.properties as object).length)) bad.push(`${at}: an object with no properties`);
      for (const [k, v] of Object.entries(o)) walk(v, `${at}.${k}`, k === "properties");
    };
    walk(js, "$");
    expect(bad.join("\n")).toBe("");
    expect(JSON.stringify(js).length).toBeLessThan(13_000);
  });

  test("the tool a session gets carries its kinds' schema (the first wave's are named for every client, as before)", () => {
    const { show } = tool({ ...WEB, kinds: ["matrix"] });
    expect((show.jsonSchema as { properties: { kind: { enum: string[] } } }).properties.kind.enum).toEqual(["chart", "kpis", "grid", "matrix"]);
  });
});

describe("hypotheses: the engine marks evidence verified", () => {
  const input = (evidence: unknown[]) => ({ block_id: "why-drift", kind: "hypotheses", spec: { items: [{ status: "supported", claim: "Edge ring worn", evidence }] }, fallback: { text: FALLBACK } });
  const evidenceOf = (r: Awaited<ReturnType<ReturnType<typeof tool>["call"]>>) => (r.meta?.display?.[0] as HypothesesDisplay).spec.items[0]!.evidence;

  test("a ref to a call of this session or a block shown in it is verified; one to neither is not, and loses the id it named", async () => {
    const { call } = tool(NAMED, history({ toolUseIds: new Set(["toolu_spc"]), revisions: new Map([["etch-rate", 2]]) }));
    const r = await call(
      input([
        { kind: "source", text: "SPC export", ref: { tool_use_id: "toolu_spc" } },
        { kind: "source", text: "Etch rate from run 19", ref: { block_id: "etch-rate" } },
        { kind: "source", text: "A call that never happened", ref: { tool_use_id: "toolu_made_up" } },
        { kind: "source", text: "A block never shown", ref: { block_id: "wafer-14" } },
        { kind: "assumption", text: "A particle check takes about 40 minutes" },
      ]),
    );
    expect(evidenceOf(r)).toEqual([
      { kind: "source", text: "SPC export", ref: { tool_use_id: "toolu_spc" }, verified: true },
      { kind: "source", text: "Etch rate from run 19", ref: { block_id: "etch-rate" }, verified: true },
      { kind: "source", text: "A call that never happened", verified: false },
      { kind: "source", text: "A block never shown", ref: { block_id: "wafer-14" }, verified: false },
      // no ref: words, which claim nothing
      { kind: "assumption", text: "A particle check takes about 40 minutes" },
    ]);
  });

  test("a Show that writes verified itself is refused, and the fallback is shown meanwhile", async () => {
    const r = await tool(NAMED).call(input([{ kind: "source", text: "x", verified: true }]));
    expect(r.isError).toBe(true);
    expect(r.meta?.display?.[0]).toMatchObject({ level: "text", status: "repairing" });
  });
});

describe("simulated", () => {
  test("the envelope carries it, and its fallback says so", async () => {
    const chart = { vl: { data: { values: [{ t: "2026-11-27", c: 42.1 }] }, mark: "line", encoding: { x: { field: "t", type: "temporal" }, y: { field: "c", type: "quantitative" } } } };
    const r = await tool(WEB).call({ block_id: "kstl", kind: "chart", spec: chart, simulated: true, fallback: { text: "KSTL closed at 42.10 on 27 Nov, up 2% on the week." } });
    expect(r.meta?.display?.[0]).toMatchObject({ level: "block", simulated: true, fallback: { text: "Simulated data, not real.\n\nKSTL closed at 42.10 on 27 Nov, up 2% on the week." } });
  });

  test("a block that is not simulated carries no field", async () => {
    const r = await tool(NAMED).call({ block_id: "why", kind: "hypotheses", spec: { items: [{ status: "open", claim: "Gas line" }] }, fallback: { text: FALLBACK } });
    expect(r.meta?.display?.[0]).not.toHaveProperty("simulated");
  });
});

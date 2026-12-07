import { describe, expect, test } from "bun:test";
import {
  checkShowInput,
  displayEnvelopeSchema,
  MORE_BLOCK_KINDS,
  MORE_LIMITS,
  moreBlockCost,
  validateBlock,
  type BlockKind,
  type DisplayErrorCode,
  type MoreBlockKind,
  type MoreBlockSpec,
} from "../src/index";
import { SIMULATED_LINE } from "../src/display/show";
import { WHATIF } from "./fixtures/display/whatif";

/**
 * The later block kinds (more-blocks.ts, more-checks.ts): for each, a valid spec, each limit, malformed input refused
 * with words the model repairs from, the forms taken with a notice, its fallback table, and its cost. Also the
 * waterfall's repairs (real run 4) and the simulated frame.
 */

const MATRIX = {
  columns: ["Altamont Textiles", "Brightwater Metals", "Sorrel Polymers"],
  rows: [
    { label: "On-time rate, last 6 months", cells: [{ v: "72%", cite: 1 }, { v: "92%", cite: 1 }, { v: "93%", cite: 1, best: true }] },
    { label: "Capacity headroom, Q1", cells: [{ v: "8%", cite: 3 }, { v: "22%", cite: 3, best: true }, { v: "15%", cite: 5, tone: "warn" }] },
  ],
  sources: [
    { id: 1, name: "Receipts ledger", detail: "ERP, 1 Jun to 26 Nov 2026, 128 receipts", as_of: "2026-11-27" },
    { id: 3, name: "Supplier capacity survey, Q1" },
    { id: 5, name: "E-mail from Sorrel's account team", unverified: true },
  ],
};
const LOG = {
  lines: [
    { n: 18248, t: "14:05:00.112", level: "info", source: "deployer", msg: "rollout of checkout-api v2.3.1 complete, 12 of 12 pods ready" },
    { n: 18254, t: "14:05:02.311", level: "error", source: "checkout-api-6f8b9-2kq4p", msg: "orders-db pool exhausted: 96 of 100 connections in use, waited 1,840 ms" },
    { n: 18255, t: "14:05:02.420", level: "warn", source: "checkout-api-6f8b9-7xw2m", msg: "slow query reserve_stock took 1,212 ms\n\tat reserveStock (stock.ts:88)" },
  ],
  highlight: 18254,
  total_lines: 52610,
};
const HYPOTHESES = {
  items: [
    { id: "edge-ring", status: "supported", claim: "Edge ring worn or mis-seated after the 25 Nov maintenance", why: "Three independent signs agree", confidence: "high", evidence: [{ kind: "source", text: "Etch rate climbs from run 19", ref: { block_id: "etch-rate" } }, { kind: "source", text: "Maintenance record MR-8812" }] },
    { status: "ruled_out", claim: "A recipe change", why: "No recipe edits since 12 Nov", evidence: [{ kind: "source", text: "Recipe audit log: 0 edits" }] },
    { status: "open", claim: "Gas-line contamination", confidence: "low", evidence: [{ kind: "assumption", text: "A particle check takes about 40 minutes" }] },
  ],
};
const TREE = {
  nodes: [
    { id: "tent", label: "Ridgeline 2P tent", sub: "KO-2104", badge: { text: "Short 17 Dec", tone: "bad" } },
    { id: "body", parent: "tent", label: "Tent body kit", sub: "Altamont, lands 21 Dec", collapsed: true },
    { id: "fly", parent: "body", label: "Fly sheet", sub: "20D nylon" },
    { id: "hw", parent: "tent", label: "Hardware kit" },
  ],
};
const SANKEY = {
  nodes: [
    { id: "alt", label: "Altamont Textiles" },
    { id: "cmh", label: "Columbus DC" },
    { id: "reno", label: "Reno DC" },
    { id: "web", label: "Web" },
  ],
  links: [
    { from: "alt", to: "cmh", value: 5200 },
    { from: "alt", to: "reno", value: 3100 },
    { from: "cmh", to: "web", value: 3200 },
    { from: "reno", to: "web", value: 3600 },
  ],
  unit: "units",
};
const GRAPH = {
  nodes: [
    { id: "gw", label: "edge-gateway", layer: 0, status: "ok", meta: "2.9k rps" },
    { id: "checkout", label: "checkout-api", layer: 1, status: "bad", meta: "p99 2.4 s" },
    { id: "orders", label: "orders-db", layer: 2, status: "bad", meta: "pool 96%" },
  ],
  edges: [
    { from: "gw", to: "checkout", label: "1.2k rps", status: "bad" },
    { from: "checkout", to: "orders", label: "waits 1.8 s" },
  ],
};
const SCENARIOS = {
  options: [
    { id: "a", name: "Option A", title: "Fly PO 4471 in early", rows: [{ label: "Arrives", value: "12 Dec" }, { label: "Extra cost", value: "$18,400" }] },
    { id: "b", name: "Option B", title: "Transfer from Reno", rows: [{ label: "Arrives", value: "9 Dec" }, { label: "Extra cost", value: "$3,100", tone: "ok" }] },
  ],
  recommended: "b",
};
const WAFER = {
  diameter: 5,
  bins: [
    { id: "pass", label: "Pass", tone: "ok" },
    { id: "edge", label: "Edge ring fail", tone: "bad" },
  ],
  dies: [
    { x: 2, y: 2, bin: "pass" },
    { x: 0, y: 2, bin: "edge" },
    { x: 4, y: 2, bin: "edge" },
    { x: 2, y: 0, bin: "pass" },
  ],
};

const VALID: Record<MoreBlockKind, unknown> = { matrix: MATRIX, log: LOG, hypotheses: HYPOTHESES, tree: TREE, sankey: SANKEY, graph: GRAPH, scenarios: SCENARIOS, wafermap: WAFER, whatif: WHATIF };

const FALLBACK = "Sorrel is on time most (93%) but its capacity figure is an unverified e-mail; Brightwater leads on 3 of 5.";
const show = (kind: string, spec: unknown, over: Record<string, unknown> = {}) => ({ block_id: "fig-1", kind, spec, fallback: { text: FALLBACK }, ...over });
const ALL: ReadonlySet<BlockKind> = new Set<BlockKind>(["chart", "kpis", "grid", ...MORE_BLOCK_KINDS]);

function refusal(kind: BlockKind, spec: unknown): { code: DisplayErrorCode; path?: string; message: string; hint?: string } {
  const r = validateBlock(kind, spec);
  if (r.ok) throw new Error(`${kind}: expected a refusal`);
  return r.error;
}

const clone = <T>(x: T): T => structuredClone(x);
const many = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));

describe("each later kind: a valid spec passes, as the envelope carries it", () => {
  for (const kind of MORE_BLOCK_KINDS) {
    test(kind, () => {
      const r = validateBlock(kind, VALID[kind]);
      expect(r.ok).toBe(true);
      const env = { v: 1, block_id: "fig-1", revision: 1, op: "snapshot", level: "block", kind, catalog: "harness.v1/1", spec: r.ok ? r.value : null, fallback: { text: FALLBACK }, source: { by: "model" }, status: "ok" };
      expect(displayEnvelopeSchema.safeParse(env).success).toBe(true);
    });
  }
});

describe("malformed specs are refused with a path and words to repair from", () => {
  const cases: Array<[MoreBlockKind, string, unknown, DisplayErrorCode, string, RegExp]> = [
    ["matrix", "a row short of a cell", { ...MATRIX, rows: [{ label: "x", cells: [{ v: "1" }] }] }, "VALIDATION_FAILED", "spec.rows[0].cells", /1 cells for 3 columns/],
    ["matrix", "a cite with no source", { ...MATRIX, rows: [{ label: "x", cells: [{ v: "1", cite: 9 }, { v: "2" }, { v: "3" }] }] }, "VALIDATION_FAILED", "spec.rows[0].cells[0].cite", /source 9 is not in sources/],
    ["matrix", "a source listed twice", { ...MATRIX, sources: [{ id: 1, name: "a" }, { id: 1, name: "b" }, { id: 3, name: "c" }, { id: 5, name: "d" }] }, "VALIDATION_FAILED", "spec.sources[1].id", /listed twice/],
    ["log", "a highlight no line has", { ...LOG, highlight: 7 }, "VALIDATION_FAILED", "spec.highlight", /no line has n 7/],
    ["log", "a line number twice", { lines: [{ n: 1, msg: "a" }, { n: 1, msg: "b" }] }, "VALIDATION_FAILED", "spec.lines[1].n", /used twice/],
    ["log", "an unknown level", { lines: [{ msg: "a", level: "loud" }] }, "VALIDATION_FAILED", "spec.lines[0].level", /.+/],
    ["log", "a control character", { lines: [{ msg: "a\u0007b" }] }, "VALIDATION_FAILED", "spec.lines[0].msg", /control/],
    ["log", "total_lines under the lines shown", { ...LOG, total_lines: 2 }, "VALIDATION_FAILED", "spec.total_lines", /less than/],
    ["hypotheses", "an unknown status", { items: [{ status: "likely", claim: "x" }] }, "VALIDATION_FAILED", "spec.items[0].status", /.+/],
    ["hypotheses", "an id twice", { items: [{ id: "a", status: "open", claim: "x" }, { id: "a", status: "open", claim: "y" }] }, "VALIDATION_FAILED", "spec.items[1].id", /used twice/],
    ["tree", "two roots", { nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }, "VALIDATION_FAILED", "spec.nodes[1].parent", /one root/],
    ["tree", "a parent listed after its child", { nodes: [{ id: "a", label: "A" }, { id: "b", parent: "c", label: "B" }, { id: "c", parent: "a", label: "C" }] }, "VALIDATION_FAILED", "spec.nodes[1].parent", /listed before/],
    ["tree", "no root", { nodes: [{ id: "a", parent: "a", label: "A" }] }, "VALIDATION_FAILED", "spec.nodes[0].parent", /listed before/],
    ["sankey", "a link to no node", { ...SANKEY, links: [{ from: "alt", to: "nowhere", value: 1 }] }, "VALIDATION_FAILED", "spec.links[0].to", /not a node id/],
    ["sankey", "a cycle", { ...SANKEY, links: [{ from: "cmh", to: "reno", value: 1 }, { from: "reno", to: "cmh", value: 1 }] }, "VALIDATION_FAILED", "spec.links", /cycle/],
    ["sankey", "a zero flow", { ...SANKEY, links: [{ from: "alt", to: "cmh", value: 0 }] }, "VALIDATION_FAILED", "spec.links[0].value", /.+/],
    ["sankey", "a pair linked twice", { ...SANKEY, links: [{ from: "alt", to: "cmh", value: 1 }, { from: "alt", to: "cmh", value: 2 }] }, "VALIDATION_FAILED", "spec.links[1]", /linked twice/],
    ["graph", "an edge to no node", { ...GRAPH, edges: [{ from: "gw", to: "db" }] }, "VALIDATION_FAILED", "spec.edges[0].to", /not a node id/],
    ["graph", "a layer past the last column", { nodes: [{ id: "a", label: "A", layer: 12 }], edges: [] }, "VALIDATION_FAILED", "spec.nodes[0].layer", /.+/],
    ["scenarios", "one option", { options: [SCENARIOS.options[0]] }, "VALIDATION_FAILED", "spec.options", /.+/],
    ["scenarios", "a recommendation that is no option", { ...SCENARIOS, recommended: "z" }, "VALIDATION_FAILED", "spec.recommended", /not an option id/],
    ["wafermap", "a die off the wafer", { ...WAFER, dies: [{ x: 5, y: 0, bin: "pass" }] }, "VALIDATION_FAILED", "spec.dies[0]", /outside a wafer 5 dies across/],
    ["wafermap", "a die in no bin", { ...WAFER, dies: [{ x: 1, y: 1, bin: "drift" }] }, "VALIDATION_FAILED", "spec.dies[0].bin", /not a bin id/],
    ["wafermap", "a die twice", { ...WAFER, dies: [{ x: 1, y: 1, bin: "pass" }, { x: 1, y: 1, bin: "edge" }] }, "VALIDATION_FAILED", "spec.dies[1]", /listed twice/],
  ];
  for (const [kind, name, spec, code, path, words] of cases) {
    test(`${kind}: ${name}`, () => {
      const e = refusal(kind, spec);
      expect([e.code, e.path]).toEqual([code, path]);
      expect(e.message).toMatch(words);
    });
  }

  for (const kind of MORE_BLOCK_KINDS) {
    test(`${kind}: not an object, and an unknown field, say what a ${kind} is`, () => {
      expect(refusal(kind, "a string").message).toContain("object expected");
      const e = refusal(kind, { ...(VALID[kind] as object), colour: "red" });
      expect([e.path, e.message]).toEqual(["spec.colour", 'unknown field "colour"']);
      expect(e.hint ?? "").toMatch(/\{/);
    });
  }
});

describe("each limit", () => {
  const over: Array<[MoreBlockKind, string, (s: Record<string, unknown>) => unknown, DisplayErrorCode]> = [
    ["matrix", "columns", (s) => ({ ...s, columns: many(MORE_LIMITS.matrixColumns + 1, (i) => `c${i}`) }), "VALIDATION_FAILED"],
    ["matrix", "rows", (s) => ({ ...s, rows: many(MORE_LIMITS.matrixRows + 1, () => (s.rows as unknown[])[0]) }), "VALIDATION_FAILED"],
    ["log", "lines", () => ({ lines: many(MORE_LIMITS.logLines + 1, (i) => ({ n: i, msg: "x" })) }), "VALIDATION_FAILED"],
    ["log", "a line's characters", () => ({ lines: [{ msg: "x".repeat(MORE_LIMITS.logLineChars + 1) }] }), "VALIDATION_FAILED"],
    ["hypotheses", "items", () => ({ items: many(MORE_LIMITS.hypotheses + 1, () => ({ status: "open", claim: "x" })) }), "VALIDATION_FAILED"],
    ["hypotheses", "evidence", () => ({ items: [{ status: "open", claim: "x", evidence: many(MORE_LIMITS.evidence + 1, () => ({ kind: "source", text: "y" })) }] }), "VALIDATION_FAILED"],
    ["tree", "nodes", () => ({ nodes: many(MORE_LIMITS.treeNodes + 1, (i) => ({ id: `n${i}`, label: "x", ...(i ? { parent: "n0" } : {}) })) }), "ROWS_OVER_LIMIT"],
    ["tree", "depth", () => ({ nodes: many(MORE_LIMITS.treeDepth + 2, (i) => ({ id: `n${i}`, label: "x", ...(i ? { parent: `n${i - 1}` } : {}) })) }), "VALIDATION_FAILED"],
    ["sankey", "nodes", () => ({ nodes: many(MORE_LIMITS.sankeyNodes + 1, (i) => ({ id: `n${i}`, label: "x" })), links: [{ from: "n0", to: "n1", value: 1 }] }), "VALIDATION_FAILED"],
    ["sankey", "links", () => ({ nodes: many(30, (i) => ({ id: `n${i}`, label: "x" })), links: many(MORE_LIMITS.sankeyLinks + 1, (i) => ({ from: `n${i % 15}`, to: `n${15 + (i % 15)}`, value: 1 })) }), "VALIDATION_FAILED"],
    ["graph", "nodes", () => ({ nodes: many(MORE_LIMITS.graphNodes + 1, (i) => ({ id: `n${i}`, label: "x" })), edges: [] }), "VALIDATION_FAILED"],
    ["graph", "edges", () => ({ nodes: [{ id: "a", label: "A" }], edges: many(MORE_LIMITS.graphEdges + 1, () => ({ from: "a", to: "a" })) }), "VALIDATION_FAILED"],
    ["scenarios", "options", (s) => ({ ...s, options: many(MORE_LIMITS.scenarioOptions + 1, (i) => ({ id: `o${i}`, name: `O${i}`, rows: [{ label: "a", value: "1" }] })), recommended: undefined }), "VALIDATION_FAILED"],
    ["scenarios", "rows", () => ({ options: many(2, (i) => ({ id: `o${i}`, name: "O", rows: many(MORE_LIMITS.scenarioRows + 1, (j) => ({ label: `r${j}`, value: "1" })) })) }), "VALIDATION_FAILED"],
    ["wafermap", "diameter", (s) => ({ ...s, diameter: MORE_LIMITS.waferDiameter + 1 }), "VALIDATION_FAILED"],
    ["wafermap", "bins", (s) => ({ ...s, bins: many(MORE_LIMITS.waferBins + 1, (i) => ({ id: `b${i}`, label: "x", tone: "ok" })) }), "VALIDATION_FAILED"],
    ["wafermap", "dies", (s) => ({ ...s, diameter: 400, dies: many(MORE_LIMITS.waferDies + 1, (i) => ({ x: i % 400, y: Math.floor(i / 400), bin: "pass" })) }), "ROWS_OVER_LIMIT"],
  ];
  for (const [kind, what, make, code] of over) {
    test(`${kind}: one past the most ${what}`, () => {
      expect(refusal(kind, make(clone(VALID[kind]) as Record<string, unknown>)).code).toBe(code);
    });
  }

  test("at the limit itself a tree and a log pass", () => {
    expect(validateBlock("tree", { nodes: many(MORE_LIMITS.treeNodes, (i) => ({ id: `n${i}`, label: "x", ...(i ? { parent: "n0" } : {}) })) }).ok).toBe(true);
    expect(validateBlock("log", { lines: many(MORE_LIMITS.logLines, (i) => ({ n: i, msg: "x" })) }).ok).toBe(true);
  });
});

describe("cost: estimated like a chart's, refused over the budget", () => {
  test("every valid example is far under it", () => {
    for (const kind of MORE_BLOCK_KINDS) {
      const r = validateBlock(kind, VALID[kind]);
      expect(r.ok && moreBlockCost(kind, r.value as MoreBlockSpec)).toBeLessThan(50);
    }
  });

  test("a graph near its largest is TOO_COSTLY with a hint to group nodes; a smaller one passes", () => {
    const graph = (nodes: number) => ({ nodes: many(nodes, (i) => ({ id: `n${i}`, label: "x" })), edges: many(MORE_LIMITS.graphEdges, (i) => ({ from: `n${i % nodes}`, to: `n${(i + 1) % nodes}` })) });
    const e = refusal("graph", graph(MORE_LIMITS.graphNodes));
    expect([e.code, e.hint]).toEqual(["TOO_COSTLY", "draw fewer nodes or edges: group the healthy ones"]);
    expect(validateBlock("graph", graph(60)).ok).toBe(true);
  });
});

describe("forms models write are taken, with a notice", () => {
  test("matrix: bare cell values", () => {
    const r = checkShowInput(show("matrix", { columns: ["A", "B"], rows: [{ label: "Lead time", cells: ["34 days", 21] }] }), { kinds: ALL });
    expect(r.ok && r.show.spec).toEqual({ columns: ["A", "B"], rows: [{ label: "Lead time", cells: [{ v: "34 days" }, { v: "21" }] }] });
    expect(r.ok && r.show.notices).toEqual(["spec.rows[].cells: a bare value is taken as {v}"]);
  });

  test("log: levels in capitals or as aliases, and colour codes", () => {
    const r = validateBlock("log", { lines: [{ level: "ERROR", msg: "\u001b[31mfailed\u001b[0m" }, { level: "Warning", msg: "slow" }] });
    expect(r.ok && (r.value as { lines: unknown[] }).lines).toEqual([{ level: "error", msg: "failed" }, { level: "warn", msg: "slow" }]);
  });

  test("tree: a nested root is flattened depth first, ids made where missing", () => {
    const r = validateBlock("tree", { root: { label: "Tent", children: [{ label: "Body kit", children: [{ id: "fly", label: "Fly" }] }, { label: "Stakes" }] } });
    expect(r.ok && (r.value as { nodes: unknown[] }).nodes).toEqual([
      { id: "n1", label: "Tent" },
      { id: "n2", label: "Body kit", parent: "n1" },
      { id: "fly", label: "Fly", parent: "n2" },
      { id: "n3", label: "Stakes", parent: "n1" },
    ]);
  });

  test("sankey: source and target, and nodes left out", () => {
    const r = checkShowInput(show("sankey", { links: [{ source: "alt", target: "cmh", value: 5 }] }), { kinds: ALL });
    expect(r.ok && r.show.spec).toEqual({ links: [{ from: "alt", to: "cmh", value: 5 }], nodes: [{ id: "alt", label: "alt" }, { id: "cmh", label: "cmh" }] });
    expect(r.ok && r.show.notices?.length).toBe(2);
  });

  test("scenarios: rows as [label, value, tone]", () => {
    const r = validateBlock("scenarios", { options: [{ id: "a", name: "A", rows: [["Cost", 3100, "ok"]] }, { id: "b", name: "B", rows: [["Cost", "$0"]] }] });
    expect(r.ok && (r.value as { options: Array<{ rows: unknown }> }).options.map((o) => o.rows)).toEqual([[{ label: "Cost", value: "3100", tone: "ok" }], [{ label: "Cost", value: "$0" }]]);
  });
});

describe("hypotheses: verified is the engine's", () => {
  test("a Show that claims an evidence item is verified is refused, saying why", () => {
    const spec = { items: [{ status: "supported", claim: "x", evidence: [{ kind: "source", text: "y", verified: true }] }] };
    const r = checkShowInput(show("hypotheses", spec), { kinds: ALL });
    expect(!r.ok && [r.error.path, r.error.message]).toEqual(["spec.items[0].evidence[0].verified", "verified is the engine's: it checks each ref against this session"]);
    // the envelope's own check (a client's) accepts what the engine wrote
    expect(validateBlock("hypotheses", spec).ok).toBe(true);
  });
});

describe("Show: the later kinds are drawn only by a client that names them", () => {
  test("no kinds named: KIND_NOT_ALLOWED, saying what it draws", () => {
    const r = checkShowInput(show("matrix", MATRIX));
    expect(!r.ok && [r.error.code, r.error.hint]).toEqual(["KIND_NOT_ALLOWED", "it draws: chart, kpis, grid"]);
  });

  test("named: shown", () => {
    expect(checkShowInput(show("matrix", MATRIX), { kinds: ALL }).ok).toBe(true);
  });

  test("a log, tree or hypotheses fallback may be all words; a Sankey's and a wafer map's state a number", () => {
    const words = { text: "The deploy finished and the pool errors began right after it, on every pod." };
    for (const kind of ["log", "tree", "hypotheses", "graph"] as const) expect([kind, checkShowInput(show(kind, VALID[kind], { fallback: words }), { kinds: ALL }).ok]).toEqual([kind, true]);
    for (const kind of ["sankey", "wafermap"] as const) {
      const r = checkShowInput(show(kind, VALID[kind], { fallback: words }), { kinds: ALL });
      expect(!r.ok && r.error.code).toBe("FALLBACK_UNINFORMATIVE");
    }
  });
});

describe("the fallback table of each later kind", () => {
  const table = (kind: MoreBlockKind, over: Record<string, unknown> = {}) => {
    const r = checkShowInput(show(kind, VALID[kind], { fallback: { text: FALLBACK, table: { from: "rows", ...over } } }), { kinds: ALL });
    if (!r.ok) throw new Error(`${kind}: ${r.error.message}`);
    return r.show.fallback.slice(FALLBACK.length);
  };

  test("matrix: a row per criterion, each cell with its [n], then the sources", () => {
    const t = table("matrix");
    expect(t).toContain("| Criterion | Altamont Textiles | Brightwater Metals | Sorrel Polymers |");
    expect(t).toContain("| On-time rate, last 6 months | 72% \\[1\\] | 92% \\[1\\] | 93% \\[1\\] |");
    expect(t).toContain("\\[5\\] E-mail from Sorrel's account team (not verified)");
  });

  test("log: the excerpt starts near the highlighted line", () => {
    const long = { lines: many(40, (i) => ({ n: i, level: i === 30 ? "error" : "info", msg: `line ${i}` })), highlight: 30 };
    const r = checkShowInput(show("log", long, { fallback: { text: FALLBACK, table: { from: "rows", max_rows: 8 } } }), { kinds: ALL });
    const body = r.ok ? r.show.fallback : "";
    expect(body).toContain("| 25 |");
    expect(body).toContain("| 30 |");
    expect(body).not.toContain("| 24 |");
  });

  test("hypotheses, tree, sankey, graph, scenarios, wafermap", () => {
    expect(table("hypotheses")).toContain("| supported | Edge ring worn or mis-seated after the 25 Nov maintenance | Three independent signs agree | high | 2 |");
    expect(table("tree")).toContain("| 2 | Fly sheet | 20D nylon |  |");
    expect(table("sankey")).toContain("| Altamont Textiles | Columbus DC | 5200 |");
    expect(table("graph")).toContain("| checkout-api | bad | p99 2.4 s | orders-db (waits 1.8 s) |");
    expect(table("scenarios")).toContain("|  | Option A | Option B (recommended) |");
    expect(table("wafermap")).toContain("| Edge ring fail | 2 | 50% |");
  });
});

describe("simulated", () => {
  test("the fallback says so: the engine adds the line when the text lacks the word, once", () => {
    const r = checkShowInput(show("chart", { vl: { data: { values: [{ t: "2026-11-27", c: 42.1 }] }, mark: "line", encoding: { x: { field: "t", type: "temporal" }, y: { field: "c", type: "quantitative" } } } }, { simulated: true, fallback: { text: "KSTL closed at 42.10 on 27 Nov, up 2% on the week." } }));
    expect(r.ok && [r.show.simulated, r.show.fallback]).toEqual([true, `${SIMULATED_LINE}\n\nKSTL closed at 42.10 on 27 Nov, up 2% on the week.`]);
    const said = checkShowInput(show("chart", { vl: { data: { values: [{ t: "2026-11-27", c: 42.1 }] }, mark: "line", encoding: { x: { field: "t", type: "temporal" }, y: { field: "c", type: "quantitative" } } } }, { simulated: true, fallback: { text: "Simulated. KSTL closed at 42.10 on 27 Nov." } }));
    expect(said.ok && said.show.fallback).toBe("Simulated. KSTL closed at 42.10 on 27 Nov.");
  });

  test("while the model repairs, the text shown says so too", () => {
    const r = checkShowInput(show("chart", { vl: { mark: "line" } }, { simulated: true, fallback: { text: "KSTL closed at 42.10 on 27 Nov, up 2% on the week." } }));
    expect(!r.ok && r.fallback?.startsWith(SIMULATED_LINE)).toBe(true);
  });

  test("a boolean: false is read as not simulated (the tool's schema takes any boolean, for Gemini); a word is refused", () => {
    const no = checkShowInput(show("matrix", MATRIX, { simulated: false }), { kinds: ALL });
    expect(no.ok && "simulated" in no.show).toBe(false);
    expect(checkShowInput(show("matrix", MATRIX, { simulated: "yes" }), { kinds: ALL }).ok).toBe(false);
  });
});

describe("a matrix source's unverified is a plain boolean (Gemini takes only string enums)", () => {
  const withSources = (unverified: unknown) => ({ ...MATRIX, sources: MATRIX.sources.map((src) => (src.id === 5 ? { ...src, unverified } : src)) });
  const fifth = (r: ReturnType<typeof checkShowInput>) => (r.ok ? (r.show.spec as { sources: Array<Record<string, unknown>> }).sources.find((src) => src.id === 5) : undefined);

  test("true marks it; false is read as absent and not kept; a word is refused", () => {
    expect(fifth(checkShowInput(show("matrix", withSources(true)), { kinds: ALL }))?.unverified).toBe(true);
    const no = fifth(checkShowInput(show("matrix", withSources(false)), { kinds: ALL }));
    expect(no).toBeDefined();
    expect(no && "unverified" in no).toBe(false);
    expect(checkShowInput(show("matrix", withSources("yes")), { kinds: ALL }).ok).toBe(false);
  });
});

describe("the waterfall (real run 4): what made it text", () => {
  const rows = [
    { step: "On hand, 29 Nov", start: 0, end: 2140 },
    { step: "Transfer TO-2291", start: 2140, end: 3340 },
  ];
  const encoding = { x: { field: "step", type: "nominal" }, y: { field: "start", type: "quantitative" }, y2: { field: "end" } };

  test("mark and encoding written beside vl (vl's brace closed after its data) are taken into vl", () => {
    const r = checkShowInput(show("chart", { vl: { data: { values: rows } }, mark: { type: "bar" }, encoding }));
    expect(r.ok && r.show.spec).toEqual({ vl: { data: { values: rows }, mark: { type: "bar" }, encoding } });
    expect(r.ok && r.show.notices).toEqual(["spec: mark, encoding beside vl, taken into spec.vl"]);
  });

  test("a key both beside vl and in it is still refused: which one was meant is unknown", () => {
    const r = checkShowInput(show("chart", { vl: { data: { values: rows }, mark: "bar", encoding }, mark: "line" }));
    expect(!r.ok && r.error.path).toBe("spec.mark");
  });

  test("a bar's cornerRadiusEnd and width (pixels or a share of the band) are allowed", () => {
    for (const mark of [{ type: "bar", cornerRadiusEnd: 2 }, { type: "bar", width: 18 }, { type: "bar", width: { band: 0.7 } }]) {
      expect([mark, validateBlock("chart", { vl: { data: { values: rows }, mark, encoding } }).ok]).toEqual([mark, true]);
    }
    expect(refusal("chart", { vl: { data: { values: rows }, mark: { type: "bar", width: { band: 2 } }, encoding } }).path).toBe("spec.vl.mark.width.band");
  });
});

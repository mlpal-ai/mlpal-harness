import type { MoreBlockKind } from "./catalog.js";
import { fail, notice, report } from "./errors.js";
import {
  LOG_LEVELS,
  MORE_LIMITS,
  moreSchemas,
  scenarioLabels,
  treeDepths,
  type GraphSpec,
  type HypothesesSpec,
  type LogSpec,
  type MatrixSpec,
  type MoreBlockSpec,
  type SankeySpec,
  type ScenariosSpec,
  type TreeSpec,
  type WafermapSpec,
} from "./more-blocks.js";
import { parseShape } from "./shape.js";
import type { WhatifSpec } from "./whatif.js";
import { checkWhatif, whatifCost, whatifRows } from "./whatif-checks.js";

/**
 * The checks of the second-wave kinds (more-blocks.ts): what a shape cannot state (ids unique, references that
 * resolve, a tree with one root, a Sankey with no cycle), the forms models write that are taken instead of refused
 * (each a notice), their fallback rows, and what each costs to lay out and draw. The caller has run checkBounds, so
 * every walk here is over a bounded value; none recurses.
 */

type Path = ReadonlyArray<string | number>;
type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const has = (o: object, k: string) => Object.hasOwn(o, k);

/** What a check takes from its caller: `model` when the spec is a Show input, so fields only the engine writes are
 *  refused (an evidence item's `verified`). */
export interface MoreCheckOptions {
  model?: boolean;
}

/** Each id once: the second use is reported at its path. */
function unique(items: ReadonlyArray<{ id: string }>, path: Path, what: string): Set<string> {
  const ids = new Set<string>();
  items.forEach((it, i) => {
    if (ids.has(it.id)) report("VALIDATION_FAILED", [...path, i, "id"], `${what} id "${it.id}" is used twice`);
    ids.add(it.id);
  });
  return ids;
}

const listed = (ids: Iterable<string>) => [...ids].slice(0, 12).join(", ");

// --- matrix --------------------------------------------------------------------------------------------------------

/** `unverified: false` says nothing: a kept source carries the mark only when it is true, as every reader expects. */
function withoutFalseUnverified(source: unknown): unknown {
  if (!isObj(source) || source.unverified !== false) return source;
  const { unverified: _false, ...rest } = source;
  return rest;
}

/** A cell written as a bare value ("72%", 72) is taken as {v}; a source's `unverified: false` is dropped. */
function normaliseMatrix(raw: unknown): unknown {
  if (!isObj(raw)) return raw;
  const spec = Array.isArray(raw.sources) ? { ...raw, sources: raw.sources.map(withoutFalseUnverified) } : raw;
  if (!Array.isArray(spec.rows)) return spec;
  let bare = false;
  const rows = spec.rows.map((r) => {
    if (!isObj(r) || !Array.isArray(r.cells)) return r;
    return {
      ...r,
      cells: r.cells.map((c) => {
        if (typeof c === "string" || (typeof c === "number" && Number.isFinite(c))) {
          bare = true;
          return { v: String(c) };
        }
        return c;
      }),
    };
  });
  if (bare) notice("spec.rows[].cells: a bare value is taken as {v}");
  return { ...spec, rows };
}

function checkMatrix(raw: unknown, path: Path): MatrixSpec {
  const m = parseShape(moreSchemas().matrixSpecSchema, normaliseMatrix(raw), path, "a matrix is { columns: [names], rows: [{label, cells: [{v, cite?, best?}]}], sources?: [{id, name}] }");
  const cited = new Set((m.sources ?? []).map((s) => s.id));
  const seen = new Set<number>();
  (m.sources ?? []).forEach((s, i) => {
    if (seen.has(s.id)) report("VALIDATION_FAILED", [...path, "sources", i, "id"], `source ${s.id} is listed twice`);
    seen.add(s.id);
  });
  m.rows.forEach((r, i) => {
    if (r.cells.length !== m.columns.length) report("VALIDATION_FAILED", [...path, "rows", i, "cells"], `${r.cells.length} cells for ${m.columns.length} columns`, "one cell per column, in the columns' order; an unknown value is {v: \"n/a\"}");
    r.cells.forEach((c, j) => {
      if (c.cite !== undefined && !cited.has(c.cite)) report("VALIDATION_FAILED", [...path, "rows", i, "cells", j, "cite"], `source ${c.cite} is not in sources`, cited.size ? `sources: ${listed([...cited].map(String))}` : "list it in sources: [{id, name}]");
    });
  });
  return m;
}

// --- log -----------------------------------------------------------------------------------------------------------

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const LEVEL_ALIASES: ReadonlyMap<string, (typeof LOG_LEVELS)[number]> = new Map([
  ["warning", "warn"],
  ["err", "error"],
  ["critical", "fatal"],
  ["crit", "fatal"],
  ["panic", "fatal"],
  ["notice", "info"],
  ["dbg", "debug"],
  ["trc", "trace"],
]);

/** A level in any case (or a common alias) is taken in lower case; colour escapes are dropped from messages, since a
 *  log's tool output carries them and the block draws its own colours. Each is a notice. */
function normaliseLog(spec: unknown): unknown {
  if (!isObj(spec) || !Array.isArray(spec.lines)) return spec;
  let cased = false;
  let escapes = false;
  const lines = spec.lines.map((l) => {
    if (!isObj(l)) return l;
    const out: Obj = { ...l };
    if (typeof l.level === "string") {
      const lower = l.level.trim().toLowerCase();
      const level = (LOG_LEVELS as readonly string[]).includes(lower) ? lower : LEVEL_ALIASES.get(lower);
      if (level && level !== l.level) {
        out.level = level;
        cased = true;
      }
    }
    if (typeof l.msg === "string" && l.msg.includes("\u001b[")) {
      out.msg = l.msg.replace(ANSI, "");
      escapes = true;
    }
    return out;
  });
  if (cased) notice("spec.lines[].level: taken in lower case");
  if (escapes) notice("spec.lines[].msg: terminal colour codes removed");
  return { ...spec, lines };
}

function checkLog(raw: unknown, path: Path): LogSpec {
  const log = parseShape(moreSchemas().logSpecSchema, normaliseLog(raw), path, `a log is { lines: [{n?, t?, level?, source?, msg}], highlight?, total_lines? }; levels: ${LOG_LEVELS.join(", ")}`);
  const numbers = new Set<number>();
  log.lines.forEach((l, i) => {
    if (l.n === undefined) return;
    if (numbers.has(l.n)) report("VALIDATION_FAILED", [...path, "lines", i, "n"], `line number ${l.n} is used twice`);
    numbers.add(l.n);
  });
  if (log.highlight !== undefined && !numbers.has(log.highlight)) {
    report("VALIDATION_FAILED", [...path, "highlight"], `no line has n ${log.highlight}`, numbers.size ? "highlight names a line's n" : "give the lines their n, or leave highlight out");
  }
  if (log.total_lines !== undefined && log.total_lines < log.lines.length) report("VALIDATION_FAILED", [...path, "total_lines"], `total_lines ${log.total_lines} is less than the ${log.lines.length} lines shown`);
  return log;
}

// --- hypotheses ------------------------------------------------------------------------------------------------------

function checkHypotheses(raw: unknown, path: Path, opts: MoreCheckOptions): HypothesesSpec {
  if (opts.model && isObj(raw) && Array.isArray(raw.items)) {
    raw.items.forEach((it, i) => {
      if (!isObj(it) || !Array.isArray(it.evidence)) return;
      it.evidence.forEach((e, j) => {
        if (isObj(e) && has(e, "verified")) report("VALIDATION_FAILED", [...path, "items", i, "evidence", j, "verified"], "verified is the engine's: it checks each ref against this session", "drop verified; give ref.block_id or ref.tool_use_id");
      });
    });
  }
  const h = parseShape(moreSchemas().hypothesesSpecSchema, raw, path, "hypotheses are { items: [{status, claim, why?, confidence?, evidence?: [{kind, text, ref?}]}] }");
  const ids = new Set<string>();
  h.items.forEach((it, i) => {
    if (it.id === undefined) return;
    if (ids.has(it.id)) report("VALIDATION_FAILED", [...path, "items", i, "id"], `hypothesis id "${it.id}" is used twice`);
    ids.add(it.id);
  });
  return h;
}

// --- tree ----------------------------------------------------------------------------------------------------------

/** A nested tree ({root: {label, children}}) is taken as the flat list, depth first, its ids made from their place
 *  ("n1", "n2"...) where it has none. Iterative: the caller's bounds check limits its depth. */
function flattenTree(spec: unknown): unknown {
  if (!isObj(spec) || has(spec, "nodes") || !isObj(spec.root)) return spec;
  const nodes: Obj[] = [];
  const used = new Set<string>();
  let next = 1;
  const stack: Array<{ node: Obj; parent?: string }> = [{ node: spec.root }];
  while (stack.length) {
    const { node, parent } = stack.pop()!;
    const { children, ...rest } = node;
    let id = typeof rest.id === "string" ? rest.id : undefined;
    if (id === undefined || used.has(id)) {
      while (used.has(`n${next}`)) next++;
      id = `n${next++}`;
    }
    used.add(id);
    nodes.push({ ...rest, id, ...(parent !== undefined ? { parent } : {}) });
    if (Array.isArray(children)) for (let i = children.length - 1; i >= 0; i--) if (isObj(children[i])) stack.push({ node: children[i] as Obj, parent: id });
  }
  notice("spec.root: a nested tree is taken as spec.nodes, each naming its parent");
  return { nodes };
}

function checkTree(raw: unknown, path: Path): TreeSpec {
  const flat = flattenTree(raw);
  const count = isObj(flat) && Array.isArray(flat.nodes) ? flat.nodes.length : 0;
  if (count > MORE_LIMITS.treeNodes) fail("ROWS_OVER_LIMIT", [...path, "nodes"], `${count} nodes; a tree draws at most ${MORE_LIMITS.treeNodes}`, "show the branches that matter and say how many there are in the fallback");
  const tree = parseShape(moreSchemas().treeSpecSchema, flat, path, "a tree is { nodes: [{id, parent?, label, sub?, badge?: {text, tone}, collapsed?}] }, the root first");
  const depth = new Map<string, number>();
  let roots = 0;
  tree.nodes.forEach((n, i) => {
    const at = [...path, "nodes", i];
    if (depth.has(n.id)) return report("VALIDATION_FAILED", [...at, "id"], `node id "${n.id}" is used twice`);
    if (n.parent === undefined) {
      roots++;
      if (roots > 1) report("VALIDATION_FAILED", [...at, "parent"], "a tree has one root: every other node names its parent");
      depth.set(n.id, 0);
      return;
    }
    const d = depth.get(n.parent);
    if (d === undefined) return report("VALIDATION_FAILED", [...at, "parent"], `parent "${n.parent}" is not a node listed before this one`, "list a parent before its children");
    if (d + 1 > MORE_LIMITS.treeDepth) report("VALIDATION_FAILED", [...at, "parent"], `${d + 1} levels deep; a tree draws at most ${MORE_LIMITS.treeDepth}`);
    depth.set(n.id, d + 1);
  });
  if (roots === 0) report("VALIDATION_FAILED", [...path, "nodes", 0, "parent"], "the first node is the root: it names no parent");
  return tree;
}

// --- sankey --------------------------------------------------------------------------------------------------------

/** Links written {source, target} (d3's names) are taken as {from, to}; nodes left out are made from the links'
 *  ends, labelled with their ids. */
function normaliseSankey(spec: unknown): unknown {
  if (!isObj(spec) || !Array.isArray(spec.links)) return spec;
  let renamed = false;
  const links = spec.links.map((l) => {
    if (!isObj(l) || has(l, "from") || has(l, "to") || !has(l, "source") || !has(l, "target")) return l;
    renamed = true;
    const { source, target, ...rest } = l;
    return { from: source, to: target, ...rest };
  });
  if (renamed) notice("spec.links[]: source and target taken as from and to");
  if (has(spec, "nodes")) return { ...spec, links };
  const ids = [...new Set(links.flatMap((l) => (isObj(l) ? [l.from, l.to] : [])).filter((x): x is string => typeof x === "string"))];
  notice("spec.nodes: none given; made from the links' ends, labelled with their ids");
  return { ...spec, links, nodes: ids.map((id) => ({ id, label: id })) };
}

/** A node in a cycle, or none: Kahn's order over the links. */
function cycleNode(ids: ReadonlySet<string>, links: ReadonlyArray<{ from: string; to: string }>): string | undefined {
  const into = new Map([...ids].map((id) => [id, 0]));
  const out = new Map<string, string[]>();
  for (const l of links) {
    into.set(l.to, (into.get(l.to) ?? 0) + 1);
    out.set(l.from, [...(out.get(l.from) ?? []), l.to]);
  }
  const ready = [...into].filter(([, n]) => n === 0).map(([id]) => id);
  let done = 0;
  while (ready.length) {
    const id = ready.pop()!;
    done++;
    for (const to of out.get(id) ?? []) {
      const n = into.get(to)! - 1;
      into.set(to, n);
      if (n === 0) ready.push(to);
    }
  }
  return done === ids.size ? undefined : [...into].find(([, n]) => n > 0)?.[0];
}

function checkSankey(raw: unknown, path: Path): SankeySpec {
  const s = parseShape(moreSchemas().sankeySpecSchema, normaliseSankey(raw), path, "a Sankey is { nodes: [{id, label}], links: [{from, to, value}], unit? }");
  const ids = unique(s.nodes, [...path, "nodes"], "node");
  const pairs = new Set<string>();
  s.links.forEach((l, i) => {
    const at = [...path, "links", i];
    for (const end of ["from", "to"] as const) if (!ids.has(l[end])) report("VALIDATION_FAILED", [...at, end], `"${l[end]}" is not a node id`, `node ids: ${listed(ids)}`);
    if (l.from === l.to) report("VALIDATION_FAILED", at, "a link goes from one node to another");
    const pair = `${l.from}\u0000${l.to}`;
    if (pairs.has(pair)) report("VALIDATION_FAILED", at, `${l.from} to ${l.to} is linked twice`, "add the two values into one link");
    pairs.add(pair);
  });
  const known = s.links.filter((l) => ids.has(l.from) && ids.has(l.to));
  const loop = cycleNode(ids, known);
  if (loop !== undefined) report("VALIDATION_FAILED", [...path, "links"], `the links make a cycle through "${loop}"`, "a Sankey flows one way: split a node that is both a source and a destination (\"Reno in\", \"Reno out\")");
  return s;
}

// --- graph ---------------------------------------------------------------------------------------------------------

function checkGraph(raw: unknown, path: Path): GraphSpec {
  const g = parseShape(moreSchemas().graphSpecSchema, raw, path, "a graph is { nodes: [{id, label, layer?, status?, meta?}], edges: [{from, to, label?, status?}] }");
  const ids = unique(g.nodes, [...path, "nodes"], "node");
  g.edges.forEach((e, i) => {
    for (const end of ["from", "to"] as const) if (!ids.has(e[end])) report("VALIDATION_FAILED", [...path, "edges", i, end], `"${e[end]}" is not a node id`, `node ids: ${listed(ids)}`);
  });
  return g;
}

// --- scenarios -----------------------------------------------------------------------------------------------------

/** Rows written as [label, value, tone?] tuples are taken as objects. */
function normaliseScenarios(spec: unknown): unknown {
  if (!isObj(spec) || !Array.isArray(spec.options)) return spec;
  let tuples = false;
  const options = spec.options.map((o) => {
    if (!isObj(o) || !Array.isArray(o.rows)) return o;
    return {
      ...o,
      rows: o.rows.map((r) => {
        if (!Array.isArray(r) || r.length < 2 || r.length > 3) return r;
        tuples = true;
        return { label: r[0], value: typeof r[1] === "number" ? String(r[1]) : r[1], ...(r.length === 3 ? { tone: r[2] } : {}) };
      }),
    };
  });
  if (tuples) notice("spec.options[].rows: [label, value, tone] taken as {label, value, tone}");
  return { ...spec, options };
}

function checkScenarios(raw: unknown, path: Path): ScenariosSpec {
  const s = parseShape(moreSchemas().scenariosSpecSchema, normaliseScenarios(raw), path, "scenarios are { options: [{id, name, title?, rows: [{label, value, tone?}]}], recommended? }");
  const ids = unique(s.options, [...path, "options"], "option");
  if (s.recommended !== undefined && !ids.has(s.recommended)) report("VALIDATION_FAILED", [...path, "recommended"], `"${s.recommended}" is not an option id`, `option ids: ${listed(ids)}`);
  s.options.forEach((o, i) => {
    const labels = new Set<string>();
    o.rows.forEach((r, j) => {
      if (labels.has(r.label)) report("VALIDATION_FAILED", [...path, "options", i, "rows", j, "label"], `"${r.label}" is a row of this option twice`);
      labels.add(r.label);
    });
  });
  return s;
}

// --- wafermap ------------------------------------------------------------------------------------------------------

function checkWafermap(raw: unknown, path: Path): WafermapSpec {
  const dies = isObj(raw) && Array.isArray(raw.dies) ? raw.dies.length : 0;
  if (dies > MORE_LIMITS.waferDies) fail("ROWS_OVER_LIMIT", [...path, "dies"], `${dies} dies; a wafer map draws at most ${MORE_LIMITS.waferDies.toLocaleString("en-US")}`, "send the failing dies and a pass bin for the rest, or a coarser grid");
  const w = parseShape(moreSchemas().wafermapSpecSchema, raw, path, "a wafer map is { diameter, bins: [{id, label, tone}], dies: [{x, y, bin}] }");
  const bins = unique(w.bins, [...path, "bins"], "bin");
  const cells = new Set<number>();
  w.dies.forEach((d, i) => {
    const at = [...path, "dies", i];
    if (d.x >= w.diameter || d.y >= w.diameter) report("VALIDATION_FAILED", at, `die (${d.x}, ${d.y}) is outside a wafer ${w.diameter} dies across`, "x and y run from 0 to diameter - 1");
    if (!bins.has(d.bin)) report("VALIDATION_FAILED", [...at, "bin"], `"${d.bin}" is not a bin id`, `bin ids: ${listed(bins)}`);
    const cell = d.y * w.diameter + d.x;
    if (cells.has(cell)) report("VALIDATION_FAILED", at, `die (${d.x}, ${d.y}) is listed twice`);
    cells.add(cell);
  });
  return w;
}

// --- the kind's check, its rows, its cost ------------------------------------------------------------------------------

/** Throwing form, for checkBlockSpec. */
export function checkMoreBlockSpec(kind: MoreBlockKind, spec: unknown, path: Path, opts: MoreCheckOptions = {}): MoreBlockSpec {
  const checked = ((): MoreBlockSpec => {
    switch (kind) {
      case "matrix":
        return checkMatrix(spec, path);
      case "log":
        return checkLog(spec, path);
      case "hypotheses":
        return checkHypotheses(spec, path, opts);
      case "tree":
        return checkTree(spec, path);
      case "sankey":
        return checkSankey(spec, path);
      case "graph":
        return checkGraph(spec, path);
      case "scenarios":
        return checkScenarios(spec, path);
      case "wafermap":
        return checkWafermap(spec, path);
      case "whatif":
        return checkWhatif(spec, path);
    }
  })();
  const cost = moreBlockCost(kind, checked);
  if (cost > MORE_LIMITS.costBudgetMs) fail("TOO_COSTLY", path, `an estimated ${Math.round(cost)} ms to lay out and draw; a block may take ${MORE_LIMITS.costBudgetMs}`, COST_HINT[kind]);
  return checked;
}

const COST_HINT: Record<MoreBlockKind, string> = {
  matrix: "compare fewer options or criteria",
  log: "show fewer lines around the one that matters",
  hypotheses: "keep the strongest hypotheses",
  tree: "fold or drop the branches that do not matter",
  sankey: "merge the small flows into an \"Other\" node",
  graph: "draw fewer nodes or edges: group the healthy ones",
  scenarios: "compare fewer options",
  wafermap: "send a coarser grid",
  whatif: "draw fewer points or options, or shorten the expressions",
};

/** Milliseconds per unit of work, from the renderers' own loops (src/components/display in the web UI): a layered
 *  layout's crossing sweeps (graph, sankey) are per node and edge pair; everything else is per item drawn. Generous by
 *  design, like the chart walker's. Within the limits only a graph near its largest (about 110 nodes and 300 edges)
 *  is over the budget: the layout is the one cost that grows faster than the block. */
const MS = { base: 5, cell: 0.02, line: 0.005, node: 0.05, layoutPair: 0.012, die: 0.004 } as const;

/** What drawing a validated block of a later kind is estimated to cost, in milliseconds. */
export function moreBlockCost(kind: MoreBlockKind, spec: MoreBlockSpec): number {
  switch (kind) {
    case "matrix": {
      const m = spec as MatrixSpec;
      return MS.base + m.rows.length * m.columns.length * MS.cell;
    }
    case "log":
      // virtualised: lines are measured, not all drawn
      return MS.base + (spec as LogSpec).lines.length * MS.line;
    case "hypotheses":
      return MS.base + (spec as HypothesesSpec).items.reduce((n, it) => n + 1 + (it.evidence?.length ?? 0), 0) * MS.cell;
    case "tree":
      return MS.base + (spec as TreeSpec).nodes.length * MS.node;
    case "sankey": {
      const s = spec as SankeySpec;
      return MS.base + s.nodes.length * MS.node + s.nodes.length * s.links.length * MS.layoutPair;
    }
    case "graph": {
      const g = spec as GraphSpec;
      return MS.base + g.nodes.length * MS.node + g.nodes.length * g.edges.length * MS.layoutPair;
    }
    case "scenarios":
      return MS.base + (spec as ScenariosSpec).options.length * MORE_LIMITS.scenarioRows * MS.cell;
    case "wafermap":
      return MS.base + (spec as WafermapSpec).dies.length * MS.die;
    case "whatif":
      return whatifCost(spec as WhatifSpec);
  }
}

const SOURCE_REF = (cite: number | undefined) => (cite === undefined ? "" : ` [${cite}]`);

/** The rows a fallback table is made from, for a validated spec of a later kind: what "View as table" shows. A log's
 *  start at its highlighted line's neighbours, so the table's first rows are the excerpt that matters. */
export function moreBlockRows(kind: MoreBlockKind, spec: MoreBlockSpec): Array<Record<string, unknown>> {
  switch (kind) {
    case "matrix": {
      const m = spec as MatrixSpec;
      return m.rows.map((r) => Object.fromEntries([["Criterion", r.label], ...m.columns.map((c, j) => [c, r.cells[j] ? `${r.cells[j]!.v}${SOURCE_REF(r.cells[j]!.cite)}` : null])]));
    }
    case "log": {
      const log = spec as LogSpec;
      const at = log.highlight === undefined ? 0 : Math.max(0, log.lines.findIndex((l) => l.n === log.highlight) - 5);
      return log.lines.slice(at).map((l) => ({ line: l.n ?? null, time: l.t ?? null, level: l.level ?? null, source: l.source ?? null, message: l.msg }));
    }
    case "hypotheses":
      return (spec as HypothesesSpec).items.map((it) => ({ status: it.status.replace("_", " "), claim: it.claim, why: it.why ?? null, confidence: it.confidence ?? null, evidence: it.evidence?.length ?? 0 }));
    case "tree": {
      const tree = spec as TreeSpec;
      const depth = treeDepths(tree);
      return tree.nodes.map((n) => ({ level: depth.get(n.id) ?? 0, item: n.label, detail: n.sub ?? null, badge: n.badge?.text ?? null }));
    }
    case "sankey": {
      const s = spec as SankeySpec;
      const label = new Map(s.nodes.map((n) => [n.id, n.label]));
      return s.links.map((l) => ({ from: label.get(l.from) ?? l.from, to: label.get(l.to) ?? l.to, value: l.value }));
    }
    case "graph": {
      const g = spec as GraphSpec;
      const label = new Map(g.nodes.map((n) => [n.id, n.label]));
      return g.nodes.map((n) => ({
        node: n.label,
        status: n.status ?? null,
        detail: n.meta ?? null,
        calls: g.edges.filter((e) => e.from === n.id).map((e) => `${label.get(e.to) ?? e.to}${e.label ? ` (${e.label})` : ""}`).join("; ") || null,
      }));
    }
    case "scenarios": {
      const s = spec as ScenariosSpec;
      return scenarioLabels(s).map((label) => Object.fromEntries([["", label], ...s.options.map((o) => [`${o.name}${o.id === s.recommended ? " (recommended)" : ""}`, o.rows.find((r) => r.label === label)?.value ?? null])]));
    }
    case "wafermap": {
      const w = spec as WafermapSpec;
      const counts = new Map(w.bins.map((b) => [b.id, 0]));
      for (const d of w.dies) counts.set(d.bin, (counts.get(d.bin) ?? 0) + 1);
      return w.bins.map((b) => ({ bin: b.label, dies: counts.get(b.id) ?? 0, share: `${Math.round(((counts.get(b.id) ?? 0) / w.dies.length) * 1000) / 10}%` }));
    }
    case "whatif":
      return whatifRows(spec as WhatifSpec);
  }
}

/** Lines a fallback table needs after it to be read alone: a matrix's sources, which its cells cite by number. */
export function moreBlockTableNotes(kind: MoreBlockKind, spec: MoreBlockSpec): string[] {
  if (kind !== "matrix") return [];
  return ((spec as MatrixSpec).sources ?? []).map((s) => `[${s.id}] ${s.name}${s.detail ? `, ${s.detail}` : ""}${s.unverified ? " (not verified)" : ""}`);
}

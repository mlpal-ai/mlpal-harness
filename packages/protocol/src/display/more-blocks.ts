import { z } from "zod";
import { BLOCK_ID, DISPLAY_LIMITS } from "./catalog.js";
import { CONTROL, plainText } from "./fields.js";
import type { WhatifSpec } from "./whatif.js";

/**
 * The second-wave block specs of `harness.v1/1` (DISPLAY-PROTOCOL-v0 §5.1, waves 2 to 4): a comparison matrix with
 * cited cells, a log viewer, a hypothesis list, a tree, a Sankey, a network, a scenario comparison and a wafer map.
 * Their checks are more-checks.ts.
 *
 * These kinds are offered only to a client that names them in `run.display.kinds` (a client that names no kinds gets
 * the first wave), so a UI built before one never receives it. Every shape is flat (a tree is a list of nodes with
 * parents), so nothing here recurses and no input can nest deeper than the envelope's own bounds.
 */

const ITEM_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** The four tones every status in the catalog uses (kpis' `status`, grid `state` cells). */
export const TONES = ["ok", "warn", "bad", "neutral"] as const;

export const MORE_LIMITS = {
  matrixColumns: 8,
  matrixRows: 40,
  logLines: 2_000,
  logLineChars: 2_000,
  hypotheses: 12,
  evidence: 8,
  treeNodes: 500,
  treeDepth: 12,
  sankeyNodes: 60,
  sankeyLinks: 300,
  graphNodes: 120,
  graphEdges: 300,
  graphLayers: 12,
  scenarioOptions: 4,
  scenarioRows: 12,
  waferDiameter: 400,
  waferDies: 20_000,
  waferBins: 12,
  /** The estimated milliseconds a block may cost to lay out and draw (moreBlockCost), as a chart's budget. */
  costBudgetMs: DISPLAY_LIMITS.chartCostBudgetMs,
} as const;

export const LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
export const HYPOTHESIS_STATUSES = ["supported", "ruled_out", "inconclusive", "open"] as const;
export const CONFIDENCES = ["low", "medium", "high"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** The shapes, built on first use: a client that reads envelopes never builds them (the envelope carries a later
 *  kind's spec as an object, more-checks.ts checks it), and its bundler can drop them whole. */
function build() {
  const itemId = () => z.string().regex(ITEM_ID, "ids are lowercase letters, digits, - and _, at most 32");
  const tone = z.enum(TONES);

  // --- matrix: options compared on criteria, every cell citing a source -------------------------------------------------

  const SOURCE_NUMBER = z.number().int().min(1).max(99);

  const matrixCellSchema = z
    .object({ v: plainText(80), cite: SOURCE_NUMBER.optional(), best: z.boolean().optional(), tone: tone.optional() })
    .strict();

  /** A source a cell cites by its number. `unverified`: the model says it could not check it (a forwarded e-mail); the
   *  block never claims a source is verified, since only the engine could. A plain boolean, as Show's tool schema
   *  offers it (display/schema.ts; Gemini takes only string enums, so never `z.literal(true)`): `false` is read as
   *  absent and dropped before the spec is kept (more-checks.ts normaliseMatrix). */
  const matrixSourceSchema = z
    .object({ id: SOURCE_NUMBER, name: plainText(120), detail: plainText(200).optional(), as_of: plainText(40).optional(), unverified: z.boolean().optional() })
    .strict();

  const matrixSpecSchema = z
    .object({
      columns: z.array(plainText(60)).min(1).max(MORE_LIMITS.matrixColumns),
      rows: z
        .array(z.object({ label: plainText(100), cells: z.array(matrixCellSchema).max(MORE_LIMITS.matrixColumns) }).strict())
        .min(1)
        .max(MORE_LIMITS.matrixRows),
      sources: z.array(matrixSourceSchema).max(DISPLAY_LIMITS.sources).optional(),
    })
    .strict();

  // --- log: lines of a log, around the one that matters --------------------------------------------------------------


  /** A log message: tabs and line breaks (a stack trace) are fine, any other control character is not. May be empty. */
  const logText = z
    .string()
    .max(MORE_LIMITS.logLineChars)
    .refine((s) => !CONTROL.test(s), "no control characters");

  const logLineSchema = z
    .object({
      /** The line's number in the whole log; unique in the block. */
      n: z.number().int().nonnegative().optional(),
      /** The line's time as the log wrote it. */
      t: plainText(40).optional(),
      level: z.enum(LOG_LEVELS).optional(),
      /** Which pod, host or process wrote it. */
      source: plainText(80).optional(),
      msg: logText,
    })
    .strict();

  const logSpecSchema = z
    .object({
      lines: z.array(logLineSchema).min(1).max(MORE_LIMITS.logLines),
      /** The `n` of the line that matters (the first error); the block opens there. */
      highlight: z.number().int().nonnegative().optional(),
      /** Lines in the whole log, when this is an excerpt. */
      total_lines: z.number().int().nonnegative().optional(),
    })
    .strict();

  // --- hypotheses: what might explain it, and the evidence for each --------------------------------------------------


  /** One piece of evidence as the model writes it: its kind and words, and what it points at (a block of this
   *  session, or a tool call by its id when the model has it verbatim). */
  const evidenceInputSchema = z
    .object({
      kind: z.enum(["source", "assumption", "caveat"]),
      text: plainText(300),
      ref: z.object({ block_id: z.string().regex(BLOCK_ID).optional(), tool_use_id: z.string().min(1).max(128).optional() }).strict().optional(),
    })
    .strict();
  /** As the envelope carries it: `verified` is the engine's, true when its ref names a call or a block of this session. */
  const evidenceSchema = evidenceInputSchema.extend({ verified: z.boolean().optional() });

  const hypothesisSchema = z
    .object({
      id: itemId().optional(),
      status: z.enum(HYPOTHESIS_STATUSES),
      claim: plainText(200),
      why: plainText(300).optional(),
      confidence: z.enum(CONFIDENCES).optional(),
      evidence: z.array(evidenceSchema).max(MORE_LIMITS.evidence).optional(),
    })
    .strict();
  const hypothesesSpecSchema = z.object({ items: z.array(hypothesisSchema).min(1).max(MORE_LIMITS.hypotheses) }).strict();

  // --- tree: a hierarchy, as nodes that name their parent ------------------------------------------------------------

  const treeNodeSchema = z
    .object({
      id: itemId(),
      /** Absent on the one root; otherwise a node listed before this one. */
      parent: itemId().optional(),
      label: plainText(120),
      sub: plainText(120).optional(),
      badge: z.object({ text: plainText(30), tone }).strict().optional(),
      /** Its children start folded. */
      collapsed: z.boolean().optional(),
    })
    .strict();
  const treeSpecSchema = z.object({ nodes: z.array(treeNodeSchema).min(1).max(MORE_LIMITS.treeNodes) }).strict();


  // --- sankey: quantities flowing between stages ---------------------------------------------------------------------

  const sankeySpecSchema = z
    .object({
      nodes: z.array(z.object({ id: itemId(), label: plainText(60) }).strict()).min(2).max(MORE_LIMITS.sankeyNodes),
      links: z
        .array(z.object({ from: itemId(), to: itemId(), value: z.number().finite().positive() }).strict())
        .min(1)
        .max(MORE_LIMITS.sankeyLinks),
      unit: plainText(16).optional(),
    })
    .strict();

  // --- graph: a network or topology ----------------------------------------------------------------------------------

  const graphSpecSchema = z
    .object({
      nodes: z
        .array(
          z
            .object({
              id: itemId(),
              label: plainText(60),
              /** The column it sits in, left to right (0 first); absent: laid out from the edges. */
              layer: z.number().int().min(0).max(MORE_LIMITS.graphLayers - 1).optional(),
              status: tone.optional(),
              meta: plainText(60).optional(),
            })
            .strict(),
        )
        .min(1)
        .max(MORE_LIMITS.graphNodes),
      edges: z
        .array(z.object({ from: itemId(), to: itemId(), label: plainText(40).optional(), status: tone.optional() }).strict())
        .max(MORE_LIMITS.graphEdges),
    })
    .strict();

  // --- scenarios: options side by side, one recommended ------------------------------------------------------------------

  const scenarioOptionSchema = z
    .object({
      id: itemId(),
      name: plainText(40),
      title: plainText(120).optional(),
      rows: z.array(z.object({ label: plainText(60), value: plainText(80), tone: tone.optional() }).strict()).min(1).max(MORE_LIMITS.scenarioRows),
    })
    .strict();
  const scenariosSpecSchema = z
    .object({
      options: z.array(scenarioOptionSchema).min(2).max(MORE_LIMITS.scenarioOptions),
      recommended: itemId().optional(),
    })
    .strict();


  // --- wafermap: dies on a wafer, coloured by bin ----------------------------------------------------------------------

  const wafermapSpecSchema = z
    .object({
      /** Dies across the wafer; die x and y run from 0 to diameter - 1. */
      diameter: z.number().int().min(3).max(MORE_LIMITS.waferDiameter),
      bins: z.array(z.object({ id: itemId(), label: plainText(40), tone }).strict()).min(1).max(MORE_LIMITS.waferBins),
      dies: z
        .array(z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), bin: itemId() }).strict())
        .min(1)
        .max(MORE_LIMITS.waferDies),
    })
    .strict();

  return { matrixCellSchema, matrixSourceSchema, matrixSpecSchema, logLineSchema, logSpecSchema, evidenceInputSchema, evidenceSchema, hypothesisSchema, hypothesesSpecSchema, treeNodeSchema, treeSpecSchema, sankeySpecSchema, graphSpecSchema, scenarioOptionSchema, scenariosSpecSchema, wafermapSpecSchema };
}

let built: ReturnType<typeof build> | undefined;
/** The later kinds' zod shapes (more-checks.ts). */
export function moreSchemas(): ReturnType<typeof build> {
  return (built ??= build());
}
type Schemas = ReturnType<typeof build>;

export type MatrixCell = z.infer<Schemas["matrixCellSchema"]>;
export type MatrixSource = z.infer<Schemas["matrixSourceSchema"]>;
export type MatrixSpec = z.infer<Schemas["matrixSpecSchema"]>;
export type LogLine = z.infer<Schemas["logLineSchema"]>;
export type LogSpec = z.infer<Schemas["logSpecSchema"]>;
export type Evidence = z.infer<Schemas["evidenceSchema"]>;
export type Hypothesis = z.infer<Schemas["hypothesisSchema"]>;
export type HypothesesSpec = z.infer<Schemas["hypothesesSpecSchema"]>;
export type TreeNode = z.infer<Schemas["treeNodeSchema"]>;
export type TreeSpec = z.infer<Schemas["treeSpecSchema"]>;
export type SankeySpec = z.infer<Schemas["sankeySpecSchema"]>;
export type GraphSpec = z.infer<Schemas["graphSpecSchema"]>;
export type ScenarioOption = z.infer<Schemas["scenarioOptionSchema"]>;
export type ScenariosSpec = z.infer<Schemas["scenariosSpecSchema"]>;
export type WafermapSpec = z.infer<Schemas["wafermapSpecSchema"]>;

/** Each node's depth, the root at 0, for a validated tree (every parent is listed before its children). */
export function treeDepths(tree: TreeSpec): Map<string, number> {
  const depth = new Map<string, number>();
  for (const n of tree.nodes) depth.set(n.id, n.parent === undefined ? 0 : (depth.get(n.parent) ?? 0) + 1);
  return depth;
}

/** The rows of a scenario comparison as one table: every label any option has, in the order first seen. */
export function scenarioLabels(s: ScenariosSpec): string[] {
  return [...new Set(s.options.flatMap((o) => o.rows.map((r) => r.label)))];
}

export type MoreBlockSpec = MatrixSpec | LogSpec | HypothesesSpec | TreeSpec | SankeySpec | GraphSpec | ScenariosSpec | WafermapSpec | WhatifSpec;

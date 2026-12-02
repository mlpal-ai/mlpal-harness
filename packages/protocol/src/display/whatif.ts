import { z } from "zod";
import { plainText } from "./fields.js";
import { EXPR_FUNCTIONS, EXPR_LIMITS, evalExpr, parseExpr, type Expr, type ExprFault, type Value } from "./whatif-expr.js";

/**
 * The what-if block (`whatif`, prototypes 01-6 and 01-7, 10-20): a small declarative model of a situation that the
 * person can change. Named inputs (a number on a slider, or a choice), outputs worked out from them by restricted
 * expressions (whatif-expr.ts), an optional series drawn over a domain (stock by week), and 2 to 4 named options, each
 * a setting of the inputs, drawn as lines on the same chart. The defaults are the agent's recommendation.
 *
 * What a client needs to draw one is here (the shape, compiling the expressions, running the model, formatting a
 * value); the engine's checks are whatif-checks.ts. Offered, like the other later kinds, only to a client that names
 * it in `run.display.kinds`.
 */

export const WHATIF_LIMITS = {
  inputs: 6,
  outputs: 8,
  choices: 8,
  /** Positions on one slider: (max - min) / step. */
  steps: 10_000,
  points: 200,
  /** Per-point values the series reads (demand by week). */
  columns: 6,
  options: 4,
  rules: 3,
  digits: 6,
} as const;

/** How a number reads: like a kpis tile, a `percent` is the percentage (10 = 10 %), a `currency` names its ISO 4217 code
 *  in `unit`. */
export const WHATIF_FORMATS = ["number", "integer", "percent", "currency"] as const;
export type WhatifFormat = (typeof WHATIF_FORMATS)[number];

/** An id an expression can name: no dash, which would read as a minus. */
export const WHATIF_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const OPTION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Aggregates of the series at the setting being run, for the outputs. */
export const SERIES_AGGREGATES = ["series_min", "series_max", "series_first", "series_last", "series_sum"] as const;
/** In the series: the point's index from 0, its x when the x values are numbers, and the value at the point before. */
export const SERIES_NAMES = ["t", "x", "prev"] as const;
/** Names no input, output or column may take. */
export const WHATIF_RESERVED: ReadonlySet<string> = new Set([...Object.keys(EXPR_FUNCTIONS), ...SERIES_NAMES, ...SERIES_AGGREGATES]);

function build() {
  const name = () => z.string().regex(WHATIF_NAME, "ids are a lowercase letter, then lowercase letters, digits and _ (no dash), at most 32");
  const num = z.number().finite();
  const exprText = z.string().min(1).max(EXPR_LIMITS.chars);
  const digits = z.number().int().min(0).max(WHATIF_LIMITS.digits);
  const look = { unit: plainText(16).optional(), format: z.enum(WHATIF_FORMATS).optional(), digits: digits.optional() };

  const numberInputSchema = z.object({ id: name(), label: plainText(60), type: z.literal("number"), min: num, max: num, step: num.positive(), default: num, ...look }).strict();
  const choiceSchema = z.object({ value: num, label: plainText(40) }).strict();
  const choiceInputSchema = z
    .object({ id: name(), label: plainText(60), type: z.literal("choice"), choices: z.array(choiceSchema).min(2).max(WHATIF_LIMITS.choices), default: num })
    .strict();
  const inputSchema = z.discriminatedUnion("type", [numberInputSchema, choiceInputSchema]);

  const outputSchema = z
    .object({
      id: name(),
      label: plainText(60),
      expr: exprText,
      ...look,
      /** Shown beside the value while `when` is true (non-zero): "Reno would fall below its 4-week floor". */
      flag: z.object({ when: exprText, text: plainText(100), tone: z.enum(["warn", "bad"]) }).strict().optional(),
    })
    .strict();

  const seriesSchema = z
    .object({
      /** What y is ("Units on hand"). */
      label: plainText(60),
      x: z.array(z.union([num, plainText(40)])).min(2).max(WHATIF_LIMITS.points),
      x_label: plainText(40).optional(),
      /** Values per point, each as long as x, read by name in y. */
      columns: z.record(name(), z.array(num)).optional(),
      /** The value at each point. */
      y: exprText,
      /** The value before the first point: what `prev` reads there. Required when y uses prev. */
      start: exprText.optional(),
      ...look,
      rules: z.array(z.object({ y: num, label: plainText(40), tone: z.enum(["warn", "bad", "neutral"]).optional() }).strict()).max(WHATIF_LIMITS.rules).optional(),
    })
    .strict();

  const optionSchema = z
    .object({
      id: z.string().regex(OPTION_ID, "ids are lowercase letters, digits, - and _, at most 32"),
      name: plainText(40),
      title: plainText(120).optional(),
      /** Its setting: an input's id and value; an input left out keeps its default. */
      values: z.record(name(), num),
    })
    .strict();

  const whatifSpecSchema = z
    .object({
      inputs: z.array(inputSchema).min(1).max(WHATIF_LIMITS.inputs),
      outputs: z.array(outputSchema).min(1).max(WHATIF_LIMITS.outputs),
      series: seriesSchema.optional(),
      options: z.array(optionSchema).min(2).max(WHATIF_LIMITS.options).optional(),
    })
    .strict();

  return { numberInputSchema, choiceInputSchema, inputSchema, outputSchema, seriesSchema, optionSchema, whatifSpecSchema };
}

let built: ReturnType<typeof build> | undefined;
/** The what-if's zod shapes, built on first use (a client that only reads envelopes never builds them). */
export function whatifSchemas(): ReturnType<typeof build> {
  return (built ??= build());
}
type Schemas = ReturnType<typeof build>;

export type WhatifNumberInput = z.infer<Schemas["numberInputSchema"]>;
export type WhatifChoiceInput = z.infer<Schemas["choiceInputSchema"]>;
export type WhatifInput = z.infer<Schemas["inputSchema"]>;
export type WhatifOutput = z.infer<Schemas["outputSchema"]>;
export type WhatifSeries = z.infer<Schemas["seriesSchema"]>;
export type WhatifOption = z.infer<Schemas["optionSchema"]>;
export type WhatifSpec = z.infer<Schemas["whatifSpecSchema"]>;
export type { Value as WhatifValue } from "./whatif-expr.js";

/** A setting: every input's value, by id. */
export type WhatifSetting = Readonly<Record<string, number>>;

// --- compiling -----------------------------------------------------------------------------------------------------

/** Where in the spec an expression is, from the spec's root. */
export type WhatifPath = ReadonlyArray<string | number>;
export interface WhatifFault extends ExprFault {
  path: WhatifPath;
}

export interface WhatifModel {
  spec: WhatifSpec;
  outputs: ReadonlyArray<{ expr: Expr; flag?: Expr }>;
  series?: { y: Expr; start?: Expr };
  /** Expression nodes evaluated in one run at one setting: what a redraw costs, per line. */
  work: number;
}

const listed = (names: Iterable<string>) => [...names].slice(0, 16).join(", ") || "none";

/** The x values are all numbers: the series may read `x`. */
export const numericX = (s: WhatifSeries): boolean => s.x.every((v) => typeof v === "number");

/**
 * Parses every expression of a spec whose shape is valid, each against the names in its scope:
 * - the series' y: the inputs, its columns, t, x (numeric x only) and prev (with a start);
 * - its start: the inputs;
 * - an output: the inputs, the outputs listed before it and, with a series, its aggregates;
 * - an output's flag: those, and the output itself.
 * Never throws; a fault names its path.
 */
export function compileWhatif(spec: WhatifSpec): { ok: true; model: WhatifModel } | { ok: false; faults: WhatifFault[] } {
  const faults: WhatifFault[] = [];
  const inputs = new Set(spec.inputs.map((i) => i.id));
  let work = 0;
  const parse = (src: string, path: WhatifPath, scope: (n: string) => ExprFault | undefined): Expr | undefined => {
    const r = parseExpr(src, scope);
    if (!r.ok) {
      faults.push({ path, message: r.message, ...(r.hint ? { hint: r.hint } : {}) });
      return undefined;
    }
    work += r.nodes;
    return r.expr;
  };
  const unknown = (n: string, where: string, names: Iterable<string>): ExprFault => ({ message: `"${n}" is not a name ${where}`, hint: `names here: ${listed(names)}` });

  let series: WhatifModel["series"];
  if (spec.series) {
    const s = spec.series;
    const columns = Object.keys(s.columns ?? {});
    const numeric = numericX(s);
    const here = [...inputs, ...columns, "t", ...(numeric ? ["x"] : []), ...(s.start !== undefined ? ["prev"] : [])];
    const start = s.start === undefined ? undefined : parse(s.start, ["series", "start"], (n) => (inputs.has(n) ? undefined : unknown(n, "the start may use", inputs)));
    const before = work;
    const y = parse(s.y, ["series", "y"], (n) => {
      if (n === "prev" && s.start === undefined) return { message: "y uses prev, the value at the point before, but the series has no start", hint: "give start: the value before the first point (an expression over the inputs)" };
      if (n === "x" && !numeric) return { message: "x is not a number here: the x values are words", hint: "use t, the point's index from 0" };
      return here.includes(n) ? undefined : unknown(n, "the series' y may use", here);
    });
    // y runs once per point
    work = before + (work - before) * s.x.length;
    if (y) series = { y, ...(start ? { start } : {}) };
  }

  const outputs: Array<{ expr: Expr; flag?: Expr }> = [];
  const earlier: string[] = [];
  const later = new Set(spec.outputs.map((o) => o.id));
  spec.outputs.forEach((o, i) => {
    later.delete(o.id);
    const named = (self: boolean) => (n: string) => {
      if (inputs.has(n) || earlier.includes(n) || (self && n === o.id)) return undefined;
      if (spec.series && (SERIES_AGGREGATES as readonly string[]).includes(n)) return undefined;
      if (n === o.id) return { message: `${o.id} cannot use itself`, hint: "an output uses the inputs and the outputs listed before it" };
      if (later.has(n)) return { message: `"${n}" is an output listed after ${o.id}`, hint: "an output uses the inputs and the outputs listed before it: move it up" };
      if ((SERIES_AGGREGATES as readonly string[]).includes(n)) return { message: `${n} needs a series`, hint: "add series, or work it out from the inputs" };
      return unknown(n, "this output may use", [...inputs, ...earlier, ...(spec.series ? SERIES_AGGREGATES : [])]);
    };
    const expr = parse(o.expr, ["outputs", i, "expr"], named(false));
    const flag = o.flag ? parse(o.flag.when, ["outputs", i, "flag", "when"], named(true)) : undefined;
    earlier.push(o.id);
    if (expr) outputs.push({ expr, ...(flag ? { flag } : {}) });
  });

  if (faults.length) return { ok: false, faults };
  return { ok: true, model: { spec, outputs, ...(series ? { series } : {}), work } };
}

// --- running -------------------------------------------------------------------------------------------------------

/** The defaults, the agent's recommendation. */
export function defaultSetting(spec: WhatifSpec): WhatifSetting {
  return Object.fromEntries(spec.inputs.map((i) => [i.id, i.default]));
}

/** An option's setting: its values over the defaults. */
export function optionSetting(spec: WhatifSpec, option: WhatifOption): WhatifSetting {
  return { ...defaultSetting(spec), ...option.values };
}

export const sameSetting = (a: WhatifSetting, b: WhatifSetting): boolean => Object.keys(a).every((k) => a[k] === b[k]) && Object.keys(b).every((k) => k in a);

/** The option whose setting is the defaults (the one recommended), if one is. */
export function recommendedOption(spec: WhatifSpec): WhatifOption | undefined {
  const d = defaultSetting(spec);
  return spec.options?.find((o) => sameSetting(optionSetting(spec, o), d));
}

export interface WhatifRun {
  /** Each output's value, in the outputs' order. */
  outputs: Value[];
  /** Each output's flag: true while its `when` is true; false without one, or when it cannot be worked out. */
  flags: boolean[];
  /** The series' value at each x. */
  series?: Value[];
}

/** The model at one setting. Pure and deterministic; bounded by the model's `work`. */
export function runWhatif(model: WhatifModel, setting: WhatifSetting): WhatifRun {
  const vars = new Map<string, Value>(Object.entries(setting));
  const read = (n: string): Value => vars.get(n) ?? null;
  let series: Value[] | undefined;
  if (model.series && model.spec.series) {
    const s = model.spec.series;
    const columns = Object.entries(s.columns ?? {});
    const numeric = numericX(s);
    let prev = model.series.start ? evalExpr(model.series.start, read) : null;
    series = s.x.map((x, t) => {
      const at = new Map<string, Value>([["t", t], ["prev", prev], ...(numeric ? [["x", x as number] as [string, Value]] : []), ...columns.map(([k, vs]) => [k, vs[t] ?? null] as [string, Value])]);
      prev = evalExpr(model.series!.y, (n) => (at.has(n) ? at.get(n)! : read(n)));
      return prev;
    });
    const known = series.every((v) => v !== null) ? (series as number[]) : undefined;
    const agg: Record<(typeof SERIES_AGGREGATES)[number], Value> = {
      series_min: known ? Math.min(...known) : null,
      series_max: known ? Math.max(...known) : null,
      series_first: series[0] ?? null,
      series_last: series[series.length - 1] ?? null,
      series_sum: known ? known.reduce((a, v) => a + v, 0) : null,
    };
    for (const [k, v] of Object.entries(agg)) vars.set(k, v === null || Number.isFinite(v) ? v : null);
  }
  const outputs: Value[] = [];
  const flags: boolean[] = [];
  model.spec.outputs.forEach((o, i) => {
    const c = model.outputs[i]!;
    const v = evalExpr(c.expr, read);
    vars.set(o.id, v);
    outputs.push(v);
    const f = c.flag ? evalExpr(c.flag, read) : 0;
    flags.push(f !== null && f !== 0);
  });
  return { outputs, flags, ...(series ? { series } : {}) };
}

// --- reading a value -----------------------------------------------------------------------------------------------

export interface WhatifLook {
  unit?: string;
  format?: WhatifFormat;
  digits?: number;
}

/** Decimals a slider's step shows: 0.05 shows two. */
export function stepDigits(step: number): number {
  const s = String(step);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Math.min(WHATIF_LIMITS.digits, Number(e[1]));
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : Math.min(WHATIF_LIMITS.digits, s.length - dot - 1);
}

/** What a value cannot be worked out as. */
export const NOT_WORKED_OUT = "n/a";

const ISO_4217 = /^[A-Z]{3}$/;

/** A value as the block writes it: "1,200 units", "10%", "$3,100", "n/a". */
export function formatWhatif(v: Value, look: WhatifLook, locale = "en-US"): string {
  if (v === null) return NOT_WORKED_OUT;
  const format = look.format ?? "number";
  const max = format === "integer" ? 0 : (look.digits ?? 2);
  // a currency shows its cents only when there are some
  const min = format === "integer" ? 0 : (look.digits ?? (format === "currency" && !Number.isInteger(v) ? 2 : 0));
  if (format === "currency" && look.unit && ISO_4217.test(look.unit)) {
    try {
      return new Intl.NumberFormat(locale, { style: "currency", currency: look.unit, minimumFractionDigits: min, maximumFractionDigits: max }).format(v);
    } catch {
      // an unknown code reads as a number and its unit
    }
  }
  const n = new Intl.NumberFormat(locale, { minimumFractionDigits: min, maximumFractionDigits: max }).format(v === 0 ? 0 : v);
  if (format === "percent") return `${n}%`;
  return look.unit ? `${n} ${look.unit}` : n;
}

/** An input's value as it reads: a choice by its label, a number with its unit and its step's decimals. */
export function formatInput(input: WhatifInput, v: number, locale = "en-US"): string {
  if (input.type === "choice") return input.choices.find((c) => c.value === v)?.label ?? formatWhatif(v, {}, locale);
  return formatWhatif(v, { ...lookOf(input), digits: input.digits ?? stepDigits(input.step) }, locale);
}

export function lookOf(x: { unit?: string | undefined; format?: WhatifFormat | undefined; digits?: number | undefined }): WhatifLook {
  return { ...(x.unit !== undefined ? { unit: x.unit } : {}), ...(x.format !== undefined ? { format: x.format } : {}), ...(x.digits !== undefined ? { digits: x.digits } : {}) };
}

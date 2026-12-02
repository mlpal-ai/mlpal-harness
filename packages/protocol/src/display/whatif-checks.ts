import { collectedNow, notice, report } from "./errors.js";
import { parseShape } from "./shape.js";
import {
  compileWhatif,
  defaultSetting,
  formatInput,
  formatWhatif,
  lookOf,
  numericX,
  optionSetting,
  recommendedOption,
  runWhatif,
  WHATIF_LIMITS,
  WHATIF_RESERVED,
  whatifSchemas,
  type WhatifModel,
  type WhatifNumberInput,
  type WhatifSetting,
  type WhatifSpec,
} from "./whatif.js";

/**
 * The what-if's checks (whatif.ts): what its shape cannot state. Ids unique and never a function's or the series'
 * own names; a slider whose default sits on one of its steps; options that set known inputs to values they can take;
 * every expression parsed against the names in its scope; and the model run at its defaults, at every option and at
 * each input's ends, refused where an output or a point cannot be worked out there (a division by zero), so a person
 * moving a slider to its end never meets one the check could have found. Its rows (the fallback table) and its cost.
 */

type Path = ReadonlyArray<string | number>;
type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);

const SHAPE_HINT =
  "a what-if is { inputs: [{id, label, type: \"number\", min, max, step, default, unit?, format?} | {id, label, type: \"choice\", choices: [{value, label}], default}], outputs: [{id, label, expr, unit?, format?, flag?: {when, text, tone}}], series?: {label, x: [...], y, start?, columns?}, options?: [{id, name, values: {input id: value}}] }";

/** An input written without its type is read by its fields (choices make a choice); `value` is taken as `default`.
 *  Each is a notice. */
function normalise(spec: unknown): unknown {
  if (!isObj(spec) || !Array.isArray(spec.inputs)) return spec;
  let typed = false;
  let valued = false;
  const inputs = spec.inputs.map((i) => {
    if (!isObj(i)) return i;
    const out: Obj = { ...i };
    if (!Object.hasOwn(i, "type")) {
      out.type = Array.isArray(i.choices) ? "choice" : "number";
      typed = true;
    }
    if (!Object.hasOwn(i, "default") && Object.hasOwn(i, "value")) {
      out.default = i.value;
      delete out.value;
      valued = true;
    }
    return out;
  });
  if (typed) notice("spec.inputs[].type: read from the input's fields");
  if (valued) notice("spec.inputs[].value: taken as default");
  return { ...spec, inputs };
}

const onStep = (v: number, i: WhatifNumberInput) => Math.abs((v - i.min) / i.step - Math.round((v - i.min) / i.step)) < 1e-9;

/** Why `v` is not a value input `id` takes, or undefined when it is. */
function badValue(spec: WhatifSpec, id: string, v: number): string | undefined {
  const input = spec.inputs.find((i) => i.id === id);
  if (!input) return `"${id}" is not an input; inputs: ${spec.inputs.map((i) => i.id).join(", ")}`;
  if (input.type === "choice") return input.choices.some((c) => c.value === v) ? undefined : `${v} is not one of ${id}'s choices (${input.choices.map((c) => c.value).join(", ")})`;
  if (v < input.min || v > input.max) return `${v} is outside ${id}'s ${input.min} to ${input.max}`;
  return onStep(v, input) ? undefined : `${v} is not on one of ${id}'s steps (${input.min} plus a whole number of ${input.step})`;
}

function checkIds(spec: WhatifSpec, path: Path): void {
  const seen = new Map<string, string>();
  const claim = (id: string, at: Path, what: string) => {
    if (WHATIF_RESERVED.has(id)) report("VALIDATION_FAILED", at, `"${id}" is a name the expressions keep for themselves`, "choose another id");
    const before = seen.get(id);
    if (before) report("VALIDATION_FAILED", at, `"${id}" is already the id of ${before}`, "inputs, outputs and columns each have their own id");
    seen.set(id, what);
  };
  spec.inputs.forEach((i, n) => claim(i.id, [...path, "inputs", n, "id"], "an input"));
  spec.outputs.forEach((o, n) => claim(o.id, [...path, "outputs", n, "id"], "an output"));
  for (const c of Object.keys(spec.series?.columns ?? {})) claim(c, [...path, "series", "columns", c], "a column");
}

function checkInputs(spec: WhatifSpec, path: Path): void {
  spec.inputs.forEach((input, n) => {
    const at = [...path, "inputs", n];
    if (input.type === "choice") {
      const values = new Set<number>();
      const labels = new Set<string>();
      input.choices.forEach((c, j) => {
        if (values.has(c.value)) report("VALIDATION_FAILED", [...at, "choices", j, "value"], `the value ${c.value} is a choice twice`);
        if (labels.has(c.label)) report("VALIDATION_FAILED", [...at, "choices", j, "label"], `"${c.label}" is a choice twice`);
        values.add(c.value);
        labels.add(c.label);
      });
      if (!values.has(input.default)) report("VALIDATION_FAILED", [...at, "default"], `the default ${input.default} is not one of the choices' values`, "the default is the value of the choice you recommend");
      return;
    }
    if (input.min >= input.max) return report("VALIDATION_FAILED", [...at, "max"], `max ${input.max} is not above min ${input.min}`);
    const steps = (input.max - input.min) / input.step;
    if (steps > WHATIF_LIMITS.steps) report("VALIDATION_FAILED", [...at, "step"], `${Math.round(steps).toLocaleString("en-US")} steps from min to max; a slider has at most ${WHATIF_LIMITS.steps.toLocaleString("en-US")}`, "a larger step");
    if (input.step > input.max - input.min) report("VALIDATION_FAILED", [...at, "step"], `a step of ${input.step} is wider than min to max`);
    if (input.default < input.min || input.default > input.max) report("VALIDATION_FAILED", [...at, "default"], `the default ${input.default} is outside ${input.min} to ${input.max}`, "the default is the value you recommend, within the slider's range");
    else if (!onStep(input.default, input)) report("VALIDATION_FAILED", [...at, "default"], `the default ${input.default} is not on a step: min ${input.min} plus a whole number of ${input.step}`);
  });
}

function checkSeries(spec: WhatifSpec, path: Path): void {
  const s = spec.series;
  if (!s) return;
  const at = [...path, "series"];
  if (!numericX(s) && !s.x.every((v) => typeof v === "string")) report("VALIDATION_FAILED", [...at, "x"], "the x values are all numbers or all words", "write dates and labels as words: \"2026-12-06\"");
  const columns = Object.entries(s.columns ?? {});
  if (columns.length > WHATIF_LIMITS.columns) report("VALIDATION_FAILED", [...at, "columns"], `${columns.length} columns; a series reads at most ${WHATIF_LIMITS.columns}`);
  for (const [k, vs] of columns) if (vs.length !== s.x.length) report("VALIDATION_FAILED", [...at, "columns", k], `${vs.length} values for ${s.x.length} points`, "one value per x, in the same order");
}

function checkOptions(spec: WhatifSpec, path: Path): void {
  const ids = new Set<string>();
  const names = new Set<string>();
  spec.options?.forEach((o, n) => {
    const at = [...path, "options", n];
    if (ids.has(o.id)) report("VALIDATION_FAILED", [...at, "id"], `option id "${o.id}" is used twice`);
    if (names.has(o.name)) report("VALIDATION_FAILED", [...at, "name"], `"${o.name}" names two options`);
    ids.add(o.id);
    names.add(o.name);
    const keys = Object.keys(o.values);
    if (!keys.length) report("VALIDATION_FAILED", [...at, "values"], "an option sets at least one input", "values: {input id: value}");
    for (const k of keys) {
      const bad = badValue(spec, k, o.values[k]!);
      if (bad) report("VALIDATION_FAILED", [...at, "values", k], bad);
    }
  });
}

/** The settings the check runs the model at: the defaults, every option, and each input's ends (or each choice), the
 *  others at their defaults. Bounded: at most 1 + 4 + 6 x 8. */
export function checkedSettings(spec: WhatifSpec): Array<{ where: string; setting: WhatifSetting }> {
  const d = defaultSetting(spec);
  const out = [{ where: "the defaults", setting: d }];
  for (const o of spec.options ?? []) out.push({ where: `option ${o.name}`, setting: optionSetting(spec, o) });
  for (const i of spec.inputs) {
    const ends = i.type === "choice" ? i.choices.map((c) => c.value) : [i.min, i.max];
    for (const v of ends) if (v !== i.default) out.push({ where: `${i.id} ${v}`, setting: { ...d, [i.id]: v } });
  }
  return out;
}

const GUARD = "guard a division with if(d == 0, 0, n / d), or keep the input's range away from the value";

/** Runs the model where the check runs it; each output or the series that cannot be worked out somewhere is
 *  reported once, at the first setting it fails. */
function checkRuns(model: WhatifModel, path: Path): void {
  const spec = model.spec;
  const failed = new Set<string>();
  for (const { where, setting } of checkedSettings(spec)) {
    const run = runWhatif(model, setting);
    if (run.series && !failed.has("series")) {
      const t = run.series.findIndex((v) => v === null);
      if (t >= 0) {
        failed.add("series");
        report("VALIDATION_FAILED", [...path, "series", "y"], `at ${where}, y cannot be worked out at x ${JSON.stringify(spec.series!.x[t])} (a division by zero, or a number too large)`, GUARD);
      }
    }
    run.outputs.forEach((v, i) => {
      const o = spec.outputs[i]!;
      if (v !== null || failed.has(o.id)) return;
      failed.add(o.id);
      report("VALIDATION_FAILED", [...path, "outputs", i, "expr"], `at ${where}, ${o.id} cannot be worked out (a division by zero, a number too large, or a series point that cannot)`, GUARD);
    });
  }
}

/** Throwing form, for checkMoreBlockSpec. */
export function checkWhatif(raw: unknown, path: Path): WhatifSpec {
  const spec = parseShape(whatifSchemas().whatifSpecSchema, normalise(raw), path, SHAPE_HINT);
  const before = collectedNow();
  checkIds(spec, path);
  checkInputs(spec, path);
  checkSeries(spec, path);
  checkOptions(spec, path);
  // the expressions are read only over a sound spec, and run only when they all parsed
  if (collectedNow() !== before) return spec;
  const compiled = compileWhatif(spec);
  if (!compiled.ok) {
    for (const f of compiled.faults) report("VALIDATION_FAILED", [...path, ...f.path], f.message, f.hint);
    return spec;
  }
  checkRuns(compiled.model, path);
  return spec;
}

/** Milliseconds per unit of a redraw: the lines drawn (the defaults, the person's setting, each option), each an
 *  evaluation of the model (its `work` in expression nodes) and a path of its points. */
const MS = { base: 5, node: 0.0002, point: 0.005, output: 0.02 } as const;

export function whatifCost(spec: WhatifSpec): number {
  const compiled = compileWhatif(spec);
  const work = compiled.ok ? compiled.model.work : 0;
  const lines = 2 + (spec.options?.length ?? 0);
  return MS.base + lines * (work * MS.node + (spec.series?.x.length ?? 0) * MS.point) + spec.outputs.length * MS.output;
}

/** The fallback table: a row per input and output; a column for the recommendation (the defaults) and each option, an
 *  option whose setting is the defaults standing for it. */
export function whatifRows(spec: WhatifSpec): Array<Record<string, unknown>> {
  const compiled = compileWhatif(spec);
  const recommended = recommendedOption(spec);
  const columns = [
    ...(recommended ? [] : [{ name: "Recommended", setting: defaultSetting(spec) }]),
    ...(spec.options ?? []).map((o) => ({ name: o === recommended ? `${o.name} (recommended)` : o.name, setting: optionSetting(spec, o) })),
  ];
  const runs = columns.map((c) => (compiled.ok ? runWhatif(compiled.model, c.setting) : undefined));
  const inputRows = spec.inputs.map((i) => Object.fromEntries([["", i.label], ...columns.map((c) => [c.name, formatInput(i, c.setting[i.id]!)])]));
  const outputRows = spec.outputs.map((o, n) =>
    Object.fromEntries([["", o.label], ...columns.map((c, k) => [c.name, runs[k] ? `${formatWhatif(runs[k]!.outputs[n] ?? null, lookOf(o))}${runs[k]!.flags[n] && o.flag ? ` (${o.flag.text})` : ""}` : null])]),
  );
  return [...inputRows, ...outputRows];
}

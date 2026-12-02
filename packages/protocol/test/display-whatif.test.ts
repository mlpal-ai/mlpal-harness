import { describe, expect, test } from "bun:test";
import {
  checkShowInput,
  compileWhatif,
  defaultSetting,
  displayEnvelopeSchema,
  evalExpr,
  EXPR_LIMITS,
  formatWhatif,
  MORE_BLOCK_KINDS,
  moreBlockCost,
  optionSetting,
  parseExpr,
  recommendedOption,
  runWhatif,
  validateBlock,
  WHATIF_LIMITS,
  type BlockKind,
  type Expr,
  type WhatifNumberInput,
  type WhatifSpec,
} from "../src/index";
import { checkedSettings } from "../src/display/whatif-checks";
import { WHATIF } from "./fixtures/display/whatif";

/**
 * The what-if block (whatif.ts, whatif-checks.ts) and its expression language (whatif-expr.ts): what parses and what
 * is refused with words to repair from, how values are worked out (null where they cannot be), the bounds, the spec's
 * checks, its fallback table and cost, and that only a client that names it is offered it.
 */

const clone = <T>(x: T): T => structuredClone(x);
const many = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));

const NAMES = new Set(["qty", "uplift", "d", "n", "a", "b", "c"]);
const known = (n: string) => (NAMES.has(n) ? undefined : { message: `"${n}" is not a name here`, hint: `names: ${[...NAMES].join(", ")}` });
const SCOPE: Record<string, number> = { qty: 1200, uplift: 10, d: 0, n: 5, a: 2, b: 3, c: 4 };

function parsed(src: string): Expr {
  const r = parseExpr(src, known);
  if (!r.ok) throw new Error(`${src}: ${r.message}`);
  return r.expr;
}
const value = (src: string, scope: Record<string, number> = SCOPE) => evalExpr(parsed(src), (n) => scope[n] ?? null);
function refused(src: string): { message: string; hint?: string } {
  const r = parseExpr(src, known);
  if (r.ok) throw new Error(`${src}: expected a refusal`);
  return r;
}

describe("the expression language: what it works out", () => {
  const cases: Array<[string, number | null]> = [
    ["1 + 2 * 3", 7],
    ["(1 + 2) * 3", 9],
    ["10 - 4 - 3", 3],
    ["12 / 4 / 3", 1],
    ["-a * b", -6],
    ["- -a", 2],
    ["a < b", 1],
    ["a >= b", 0],
    ["a + 1 == b", 1],
    ["a != b", 1],
    ["1300 + 1.5 * qty", 3100],
    ["(3400 - qty) / 420", 2200 / 420],
    ["2 × 3 ÷ 4 − 1", 0.5],
    ["min(a, b, c)", 2],
    ["max(a, b, c)", 4],
    ["round(2.5)", 3],
    ["round(-2.5)", -3],
    ["round(5.2381, 1)", 5.2],
    ["floor(-1.5)", -2],
    ["ceil(1.2)", 2],
    ["abs(-a)", 2],
    ["clamp(qty, 0, 1000)", 1000],
    ["if(qty > 1000, 1, 2)", 1],
    ["and(a, b, 0)", 0],
    ["or(0, 0, c)", 1],
    ["not(0)", 1],
    [".5 + 1e3", 1000.5],
    ["uplift / 100", 0.1],
  ];
  for (const [src, want] of cases) test(src, () => expect(value(src)).toBe(want));
});

describe("the expression language: null is what cannot be worked out", () => {
  test("a division by zero is null, and null carries through to the result", () => {
    expect(value("n / d")).toBeNull();
    expect(value("1 + n / d")).toBeNull();
    expect(value("min(1, n / d)")).toBeNull();
    expect(value("n / d < 1")).toBeNull();
    expect(value("round(n / d)")).toBeNull();
  });

  test("if evaluates only the branch it takes, so it guards a division; and and or stop at their answer", () => {
    expect(value("if(d == 0, 0, n / d)")).toBe(0);
    expect(value("if(n / d, 1, 2)")).toBeNull();
    expect(value("and(0, n / d)")).toBe(0);
    expect(value("or(1, n / d)")).toBe(1);
    expect(value("and(1, n / d)")).toBeNull();
  });

  test("a number too large to be finite is null; -0 is 0", () => {
    expect(value("1e308 * 10")).toBeNull();
    expect(value("1e308 + 1e308")).toBeNull();
    expect(Object.is(value("-0"), 0)).toBe(true);
    expect(Object.is(value("0 * -1"), 0)).toBe(true);
    expect(Object.is(value("round(-0.4)"), 0)).toBe(true);
  });

  test("clamp with its low above its high is null", () => {
    expect(value("clamp(n, 3, 1)")).toBeNull();
  });

  test("an unknown name read at run time is null (the parse refuses it first)", () => {
    expect(evalExpr(parsed("qty + 1"), () => null)).toBeNull();
  });
});

describe("the expression language: refused, with words to repair from", () => {
  const cases: Array<[string, RegExp, RegExp?]> = [
    ["", /empty/],
    ["   ", /empty/],
    ["pow(a, 2)", /no function pow/, /min, max, round/],
    ["eval(a)", /no function eval/],
    ["constructor", /not a name here/, /names: qty/],
    ["__proto__ + 1", /not a name here/],
    ["price * 2", /"price" is not a name here/, /names: qty/],
    ["min", /min is a function/, /call it/],
    ["min(a)", /min takes 2 to 12 arguments; 1 given/],
    ["not(a, b)", /not takes 1 argument; 2 given/],
    ["if(a, b)", /if takes 3 arguments; 2 given/],
    ["round(a, b)", /round's digits/],
    ["round(a, 7)", /round's digits/],
    ["round(a, 1.5)", /round's digits/],
    ["a < b < c", /do not chain/, /and\(a < b, b < c\)/],
    ["a && b", /"&&" is not part/, /and\(a, b\)/],
    ["a || b", /"\|\|" is not part/, /or\(a, b\)/],
    ["a ** 2", /"\*\*" is not part/, /no power/],
    ["a ^ 2", /"\^" is not part/, /no power/],
    ["a ? b : c", /"\?" is not part/, /if\(condition, then, else\)/],
    ["10%", /"%" is not part/, /fraction/],
    ["a = 2", /"=" is not part/, /==/],
    ["!a", /"!" is not part/, /not\(a\)/],
    ["1,200 + a", /comma outside/, /1200, not 1,200/],
    ["2qty", /runs a number into a name/, /2 \* qty/],
    ["(a + b", /bracket is not closed/],
    ["a + b)", /closing bracket has no opening one/],
    ["min(a, b", /min\( is not closed/],
    ["a +", /ends where a number or a name should be/],
    ["a b", /unexpected "b"/, /operator/],
    ["+a", /leading "\+"/],
    ["a * * b", /"\*" where a number or a name should be/],
    ['"text"', /"""? is not part|is not part/],
    ["a; b", /";" is not part/],
    ["1e999", /too large/],
    ["a".repeat(33), /over 32 characters/],
  ];
  for (const [src, message, hint] of cases) {
    test(JSON.stringify(src), () => {
      const e = refused(src);
      expect(e.message).toMatch(message);
      if (hint) expect(e.hint ?? "").toMatch(hint);
    });
  }

  test("there is no way to reach the host: no member access, strings or calls of anything but the functions", () => {
    for (const src of ["a.constructor", "a['x']", "`a`", "a => a", "new Date()", "this", "globalThis"]) expect(parseExpr(src, known).ok).toBe(false);
  });
});

describe("the expression language: bounded", () => {
  test(`at most ${EXPR_LIMITS.chars} characters`, () => {
    expect(parseExpr(`${" ".repeat(EXPR_LIMITS.chars - 1)}1`, known).ok).toBe(true);
    expect(refused(`${"1 + ".repeat(100)}1`).message).toMatch(/characters; an expression is at most 400/);
  });

  test(`at most ${EXPR_LIMITS.nodes} nodes`, () => {
    const sum = (n: number) => many(n, () => "1").join("+");
    // n numbers and n - 1 operators
    expect(parseExpr(sum(60), known).ok).toBe(true);
    const e = refused(sum(61));
    expect(e.message).toMatch(/over 120/);
    expect(e.hint).toMatch(/its own output/);
  });

  test(`at most ${EXPR_LIMITS.depth} deep, so the parser and the evaluator never run deep`, () => {
    const nest = (n: number) => `${"(".repeat(n)}1${")".repeat(n)}`;
    expect(parseExpr(nest(EXPR_LIMITS.depth), known).ok).toBe(true);
    expect(refused(nest(EXPR_LIMITS.depth + 1)).message).toMatch(/nested over 16/);
    expect(refused(`${"-".repeat(40)}1`).message).toMatch(/nested over 16/);
    expect(refused(`${"abs(".repeat(20)}1${")".repeat(20)}`).message).toMatch(/nested over 16/);
  });

  test("a parse never throws, whatever the input", () => {
    for (const src of ["(", ")", ",", "((((", "min(,)", "min(a,,b)", "\u0000", "‮1", "a\nb", "1e", "1.2.3", "٣"]) expect(() => parseExpr(src, known)).not.toThrow();
  });
});

describe("the expression language: deterministic", () => {
  test("the same tree and scope give the same value, every time", () => {
    const e = parsed("round((3400 - qty) / 420, 1) + min(a, b) * if(qty > 1000, 1.5, 0.5) - abs(c - n) / 3");
    const first = evalExpr(e, (n) => SCOPE[n] ?? null);
    for (let i = 0; i < 1000; i++) expect(evalExpr(e, (n) => SCOPE[n] ?? null)).toBe(first);
    expect(first).toBe(5.2 + 3 - 1 / 3);
  });

  test("parsing twice gives the same tree", () => {
    const src = "max(0, prev + qty - round(d * (1 + uplift / 100)))";
    const k = (n: string) => (["prev", "qty", "d", "uplift"].includes(n) ? undefined : { message: "no" });
    expect(parseExpr(src, k)).toEqual(parseExpr(src, k));
  });
});

// --- the block -------------------------------------------------------------------------------------------------------

const ALL: ReadonlySet<BlockKind> = new Set<BlockKind>(["chart", "kpis", "grid", ...MORE_BLOCK_KINDS]);
const FALLBACK = "Transfer 1,200 units from Reno: lowest point 780 units, freight $3,100, Reno keeps 5.2 weeks of cover.";
const show = (spec: unknown, over: Record<string, unknown> = {}) => ({ block_id: "ridgeline-whatif", kind: "whatif", spec, fallback: { text: FALLBACK }, ...over });

function refusal(spec: unknown): { code: string; path?: string; message: string; hint?: string } {
  const r = validateBlock("whatif", spec);
  if (r.ok) throw new Error("expected a refusal");
  return r.error;
}
/** A copy to change; its inputs are the sliders. */
const spec = () => clone(WHATIF) as unknown as Omit<WhatifSpec, "inputs"> & { inputs: WhatifNumberInput[] } & Record<string, unknown>;
const model = (s: WhatifSpec = WHATIF as unknown as WhatifSpec) => {
  const c = compileWhatif(s);
  if (!c.ok) throw new Error(c.faults[0]!.message);
  return c.model;
};

describe("whatif: a valid spec", () => {
  test("passes, as the envelope carries it", () => {
    const r = validateBlock("whatif", WHATIF);
    expect(r.ok).toBe(true);
    const env = { v: 1, block_id: "w", revision: 1, op: "snapshot", level: "block", kind: "whatif", catalog: "harness.v1/1", spec: r.ok ? r.value : null, fallback: { text: FALLBACK }, source: { by: "model" }, status: "ok" };
    expect(displayEnvelopeSchema.safeParse(env).success).toBe(true);
  });

  test("its model works out the prototype's numbers at the defaults", () => {
    const run = runWhatif(model(), defaultSetting(WHATIF as unknown as WhatifSpec));
    expect(run.series).toEqual([1340, 1660, 780, 3660, 3230]);
    expect(run.outputs).toEqual([780, 3100, 2200 / 420]);
    expect(run.flags).toEqual([false, false, false]);
  });

  test("each option is its own setting; one that equals the defaults is the recommended one", () => {
    const s = WHATIF as unknown as WhatifSpec;
    const m = model();
    const none = runWhatif(m, optionSetting(s, s.options![0]!));
    expect(none.series).toEqual([1340, 460, 0, 2880, 2450]);
    expect(none.outputs.slice(0, 2)).toEqual([0, 0]);
    expect(none.flags).toEqual([true, false, false]);
    expect(runWhatif(m, { qty: 2000, uplift: 10 }).flags).toEqual([false, false, true]);
    expect(recommendedOption(s)?.id).toBe("rec");
  });

  test("a choice input reads its values", () => {
    const s = spec();
    s.inputs.push({ id: "route", label: "Route", type: "choice", choices: [{ value: 0, label: "Road" }, { value: 1, label: "Air" }], default: 0 } as never);
    s.outputs[1] = { ...s.outputs[1]!, expr: "if(route == 1, 2 * (1300 + 1.5 * qty), 1300 + 1.5 * qty)" };
    expect(validateBlock("whatif", s).ok).toBe(true);
    expect(runWhatif(model(s), { qty: 1200, uplift: 10, route: 1 }).outputs[1]).toBe(6200);
  });

  test("a numeric x may be read as x; no series, no options", () => {
    expect(validateBlock("whatif", { inputs: [{ id: "p", label: "Price", type: "number", min: 1, max: 9, step: 1, default: 5 }], outputs: [{ id: "rev", label: "Revenue", expr: "p * 100" }] }).ok).toBe(true);
    const s = { inputs: [{ id: "p", label: "Price", type: "number", min: 1, max: 9, step: 1, default: 5 }], outputs: [{ id: "peak", label: "Peak", expr: "series_max" }], series: { label: "Demand", x: [1, 2, 3], y: "100 - p * x" } };
    expect(validateBlock("whatif", s).ok).toBe(true);
    expect(runWhatif(model(s as unknown as WhatifSpec), { p: 5 }).series).toEqual([95, 90, 85]);
  });

  test("the checks run it at the defaults, each option and each input's ends", () => {
    expect(checkedSettings(WHATIF as unknown as WhatifSpec).map((s) => s.where)).toEqual(["the defaults", "option Wait for the PO", "option Transfer 800", "option Transfer 1,200", "qty 0", "qty 2000", "uplift 0", "uplift 40"]);
  });
});

describe("whatif: refused with a path and words to repair from", () => {
  const cases: Array<[string, (s: ReturnType<typeof spec>) => unknown, string, RegExp, RegExp?]> = [
    ["an unknown field", (s) => ({ ...s, colour: "red" }), "spec.colour", /unknown field "colour"/, /a what-if is/],
    ["an id with a dash, which would read as a minus", (s) => (s.inputs[0]!.id = "qty-a", s), "spec.inputs[0].id", /no dash/],
    ["an id an expression keeps", (s) => (s.outputs[0]!.id = "max", s), "spec.outputs[0].id", /keep for themselves/],
    ["the series' own name as an id", (s) => (s.inputs[1]!.id = "prev", s), "spec.inputs[1].id", /keep for themselves/],
    ["an id twice", (s) => (s.outputs[2]!.id = "qty", s), "spec.outputs[2].id", /already the id of an input/],
    ["a column named as an input", (s) => ((s.series!.columns as Record<string, number[]>).qty = [1, 2, 3, 4, 5], s), "spec.series.columns.qty", /already the id/],
    ["max not above min", (s) => (s.inputs[0]!.max = 0, s), "spec.inputs[0].max", /not above min/],
    ["a default off its steps", (s) => (s.inputs[0]!.default = 1250, s), "spec.inputs[0].default", /not on a step/],
    ["a default outside the range", (s) => (s.inputs[0]!.default = 2100, s), "spec.inputs[0].default", /outside 0 to 2000/],
    ["too many positions on a slider", (s) => (s.inputs[0]!.step = 0.1, s), "spec.inputs[0].step", /20,000 steps/, /larger step/],
    ["a step of zero", (s) => (s.inputs[0]!.step = 0, s), "spec.inputs[0].step", /.+/],
    ["a choice default that is no choice", (s) => (s.inputs[1] = { id: "route", label: "Route", type: "choice", choices: [{ value: 0, label: "Road" }, { value: 1, label: "Air" }], default: 2 } as never, s), "spec.inputs[1].default", /not one of the choices/],
    ["a choice twice", (s) => (s.inputs[1] = { id: "route", label: "Route", type: "choice", choices: [{ value: 0, label: "Road" }, { value: 0, label: "Air" }], default: 0 } as never, s), "spec.inputs[1].choices[1].value", /a choice twice/],
    ["an option setting an unknown input", (s) => (s.options![0]!.values = { price: 3 }, s), "spec.options[0].values.price", /"price" is not an input; inputs: qty, uplift/],
    ["an option off a slider's steps", (s) => (s.options![0]!.values = { qty: 150 }, s), "spec.options[0].values.qty", /not on one of qty's steps/],
    ["an option outside a slider", (s) => (s.options![0]!.values = { qty: 5000 }, s), "spec.options[0].values.qty", /outside qty's 0 to 2000/],
    ["an option that sets nothing", (s) => (s.options![0]!.values = {}, s), "spec.options[0].values", /at least one input/],
    ["an option id twice", (s) => (s.options![1]!.id = "none", s), "spec.options[1].id", /used twice/],
    ["one option", (s) => ({ ...s, options: [s.options![0]] }), "spec.options", /.+/],
    ["a column the wrong length", (s) => ((s.series!.columns as Record<string, number[]>).demand = [800], s), "spec.series.columns.demand", /1 values for 5 points/],
    ["x mixing numbers and words", (s) => ((s.series!.x as unknown[])[0] = 1, s), "spec.series.x", /all numbers or all words/],
    ["prev without a start", (s) => (delete (s.series as { start?: string }).start, s), "spec.series.y", /no start/, /give start/],
    ["x when x is words", (s) => (s.series!.y = "x * qty", s), "spec.series.y", /x is not a number here/, /use t/],
    ["an output in the series", (s) => (s.series!.y = "freight + prev", s), "spec.series.y", /"freight" is not a name the series' y may use/, /names here: qty, uplift, demand/],
    ["an unknown function", (s) => (s.outputs[1]!.expr = "sqrt(qty)", s), "spec.outputs[1].expr", /no function sqrt/, /min, max/],
    ["an output that uses a later one", (s) => (s.outputs[0]!.expr = "reno * 2", s), "spec.outputs[0].expr", /listed after low/, /move it up/],
    ["an output that uses itself", (s) => (s.outputs[1]!.expr = "freight + 1", s), "spec.outputs[1].expr", /cannot use itself/],
    ["a series aggregate without a series", (s) => ({ inputs: s.inputs, outputs: [s.outputs[0]] }), "spec.outputs[0].expr", /series_min needs a series/],
    ["a flag over an unknown name", (s) => (s.outputs[2]!.flag!.when = "cover < 4", s), "spec.outputs[2].flag.when", /"cover" is not a name/],
    ["a division by zero at a slider's end", (s) => (s.outputs[2]!.expr = "3400 / qty", delete s.options, s), "spec.outputs[2].expr", /at qty 0, reno cannot be worked out/, /if\(d == 0, 0, n \/ d\)/],
    ["a division by zero at the defaults", (s) => (s.outputs[1]!.expr = "qty / (uplift - 10)", s), "spec.outputs[1].expr", /at the defaults, freight cannot be worked out/],
    ["a series point that cannot be worked out", (s) => (s.series!.y = "prev + po / uplift", s), "spec.series.y", /at uplift 0, y cannot be worked out at x "2026-12-06"/],
    ["an output over a series point that cannot", (s) => (s.series!.y = "prev / (qty - 800)", s), "spec.series.y", /at option Transfer 800/],
  ];
  for (const [name, make, path, message, hint] of cases) {
    test(name, () => {
      const e = refusal(make(spec()));
      expect([e.code, e.path]).toEqual(["VALIDATION_FAILED", path]);
      expect(e.message).toMatch(message);
      if (hint) expect(e.hint ?? "").toMatch(hint);
    });
  }

  test("every fault is listed at once, for one repair", () => {
    const s = spec();
    s.outputs[1]!.expr = "sqrt(qty)";
    s.outputs[2]!.expr = "reno2 + 1";
    s.options![0]!.values = { qty: 150 };
    const r = validateBlock("whatif", s);
    // the expressions are read only once the rest is sound: the option first
    expect(!r.ok && r.errors.map((e) => e.path)).toEqual(["spec.options[0].values.qty"]);
    s.options![0]!.values = { qty: 0 };
    const again = validateBlock("whatif", s);
    expect(!again.ok && again.errors.map((e) => e.path)).toEqual(["spec.outputs[1].expr", "spec.outputs[2].expr"]);
  });
});

describe("whatif: each limit", () => {
  const input = (i: number) => ({ id: `i${i}`, label: "x", type: "number", min: 0, max: 10, step: 1, default: 1 });
  const over: Array<[string, (s: ReturnType<typeof spec>) => unknown]> = [
    ["inputs", (s) => ({ ...s, inputs: many(WHATIF_LIMITS.inputs + 1, input), options: undefined, series: undefined, outputs: [{ id: "o", label: "o", expr: "i0" }] })],
    ["outputs", (s) => ({ ...s, outputs: many(WHATIF_LIMITS.outputs + 1, (i) => ({ id: `o${i}`, label: "o", expr: "qty" })) })],
    ["choices", (s) => ({ ...s, inputs: [s.inputs[0], { id: "c", label: "c", type: "choice", choices: many(WHATIF_LIMITS.choices + 1, (i) => ({ value: i, label: `c${i}` })), default: 0 }] })],
    ["points", (s) => ({ ...s, series: { label: "y", x: many(WHATIF_LIMITS.points + 1, (i) => i), y: "qty" } })],
    ["columns", (s) => ({ ...s, series: { label: "y", x: [1, 2], y: "qty", columns: Object.fromEntries(many(WHATIF_LIMITS.columns + 1, (i) => [`k${i}`, [1, 2]])) } })],
    ["options", (s) => ({ ...s, options: many(WHATIF_LIMITS.options + 1, (i) => ({ id: `o${i}`, name: `O${i}`, values: { qty: i * 100 } })) })],
    ["rules", (s) => ({ ...s, series: { ...s.series, rules: many(WHATIF_LIMITS.rules + 1, (i) => ({ y: i, label: "r" })) } })],
    ["an expression's characters", (s) => (s.outputs[1]!.expr = `${"1 + ".repeat(100)}1`, s)],
    ["a label's characters", (s) => (s.inputs[0]!.label = "x".repeat(61), s)],
  ];
  for (const [what, make] of over) {
    test(`one past the most ${what}`, () => expect(refusal(make(spec())).code).toBe("VALIDATION_FAILED"));
  }

  test("at the limits it passes, and costs far under the budget", () => {
    const s = {
      inputs: many(WHATIF_LIMITS.inputs, (i) => ({ id: `i${i}`, label: "x", type: "number", min: 0, max: 10, step: 1, default: 1 })),
      outputs: many(WHATIF_LIMITS.outputs, (i) => ({ id: `o${i}`, label: "o", expr: `series_max + ${many(50, () => "i0").join(" + ")}` })),
      series: { label: "y", x: many(WHATIF_LIMITS.points, (i) => i), y: `${many(60, (i) => `i${i % 6}`).join(" + ")}` },
      options: many(WHATIF_LIMITS.options, (i) => ({ id: `o${i}`, name: `O${i}`, values: { i0: i } })),
    };
    const r = validateBlock("whatif", s);
    expect(r.ok).toBe(true);
    const cost = r.ok ? moreBlockCost("whatif", r.value as WhatifSpec) : Infinity;
    expect(cost).toBeLessThan(50);
    expect(cost).toBeGreaterThan(moreBlockCost("whatif", WHATIF as unknown as WhatifSpec));
  });
});

describe("whatif: forms models write are taken, with a notice", () => {
  test("an input without its type, and value for default", () => {
    const s = spec();
    const [qty] = s.inputs as unknown as Array<Record<string, unknown>>;
    delete qty!.type;
    qty!.value = qty!.default;
    delete qty!.default;
    const r = checkShowInput(show(s), { kinds: ALL });
    expect(r.ok && r.show.notices).toEqual(["spec.inputs[].type: read from the input's fields", "spec.inputs[].value: taken as default"]);
  });
});

describe("whatif: in Show", () => {
  test("drawn only by a client that names it", () => {
    const r = checkShowInput(show(WHATIF));
    expect(!r.ok && r.error.code).toBe("KIND_NOT_ALLOWED");
    expect(checkShowInput(show(WHATIF), { kinds: ALL }).ok).toBe(true);
    expect(checkShowInput(show(WHATIF), { kinds: new Set<BlockKind>(["chart", "scenarios"]) }).ok).toBe(false);
  });

  test("its fallback states a number", () => {
    const r = checkShowInput(show(WHATIF, { fallback: { text: "A transfer from Reno keeps Columbus in stock through the promotion." } }), { kinds: ALL });
    expect(!r.ok && r.error.code).toBe("FALLBACK_UNINFORMATIVE");
  });

  test("its table: a row per input and output, a column for each option, the recommended one named", () => {
    const r = checkShowInput(show(WHATIF, { fallback: { text: FALLBACK, table: { from: "rows" } } }), { kinds: ALL });
    const t = r.ok ? r.show.fallback.slice(FALLBACK.length) : "";
    expect(t).toContain("|  | Wait for the PO | Transfer 800 | Transfer 1,200 (recommended) |");
    expect(t).toContain("| Transfer from Reno | 0 units | 800 units | 1,200 units |");
    expect(t).toContain("| Promotion uplift | 10% | 10% | 10% |");
    expect(t).toContain("| Lowest point | 0 units (Out of stock before the order lands) | 380 units | 780 units |");
    expect(t).toContain("| Freight | $0 | $2,500 | $3,100 |");
    expect(t).toContain("| Reno cover | 8.1 weeks | 6.2 weeks | 5.2 weeks |");
  });

  test("without options its table has the recommendation's column", () => {
    const r = checkShowInput(show({ ...WHATIF, options: undefined }, { fallback: { text: FALLBACK, table: { from: "rows" } } }), { kinds: ALL });
    expect(r.ok && r.show.fallback).toContain("|  | Recommended |");
  });
});

describe("whatif: a value as it reads", () => {
  test("number, integer, percent, currency, units and n/a", () => {
    expect(formatWhatif(1234.567, {})).toBe("1,234.57");
    expect(formatWhatif(1234.567, { format: "integer", unit: "units" })).toBe("1,235 units");
    expect(formatWhatif(12.5, { format: "percent", digits: 1 })).toBe("12.5%");
    expect(formatWhatif(3100, { format: "currency", unit: "USD" })).toBe("$3,100");
    expect(formatWhatif(3100.5, { format: "currency", unit: "USD" })).toBe("$3,100.50");
    expect(formatWhatif(5, { format: "currency", unit: "credits" })).toBe("5 credits");
    expect(formatWhatif(null, { unit: "units" })).toBe("n/a");
    expect(formatWhatif(1234.5, {}, "de-DE")).toBe("1.234,5");
  });
});

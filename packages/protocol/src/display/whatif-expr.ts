/**
 * The what-if block's expression language (whatif.ts): arithmetic over named numbers, parsed and evaluated by this
 * code alone, never by `eval` or `Function`. The engine checks a model's expressions with it; the web UI evaluates the
 * same trees as a person moves a slider, so both sides compute the same numbers.
 *
 *   expr  := cmp
 *   cmp   := sum (("<" | "<=" | ">" | ">=" | "==" | "!=") sum)?
 *   sum   := term (("+" | "-") term)*
 *   term  := unary (("*" | "/") unary)*
 *   unary := "-" unary | atom
 *   atom  := number | name | name "(" expr ("," expr)* ")" | "(" expr ")"
 *
 * × ÷ and − are read as * / and -. There are no loops, no recursion, no assignment and no strings: an expression is a
 * finite tree, at most EXPR_LIMITS.nodes nodes and EXPR_LIMITS.depth deep, so evaluating one is bounded by its size.
 *
 * Values are numbers or null. Null is "cannot be worked out": a division by zero, a result too large to be finite, or
 * any operation on a null (so it carries through to the result). A comparison is 1 when true, 0 when false; `if`,
 * `and` and `or` read any non-zero number as true and evaluate only the branches they need, so `if(d == 0, 0, n / d)`
 * guards a division.
 */

export const EXPR_LIMITS = {
  /** Characters in one expression. */
  chars: 400,
  /** Numbers, names, operators, calls and brackets in one expression. */
  nodes: 120,
  /** Nesting: a call or a bracket inside another, an operator's operand. */
  depth: 16,
  /** Arguments to one call. */
  args: 12,
  /** The digits round() may keep. */
  roundDigits: 6,
} as const;

/** The functions an expression may call, with how many arguments each takes. */
export const EXPR_FUNCTIONS = {
  min: [2, EXPR_LIMITS.args],
  max: [2, EXPR_LIMITS.args],
  round: [1, 2],
  floor: [1, 1],
  ceil: [1, 1],
  abs: [1, 1],
  clamp: [3, 3],
  if: [3, 3],
  and: [2, EXPR_LIMITS.args],
  or: [2, EXPR_LIMITS.args],
  not: [1, 1],
} as const satisfies Record<string, readonly [number, number]>;
export type ExprFunction = keyof typeof EXPR_FUNCTIONS;

const FUNCTION_LIST = Object.keys(EXPR_FUNCTIONS).join(", ");
const isFunction = (name: string): name is ExprFunction => Object.hasOwn(EXPR_FUNCTIONS, name);

export type BinaryOp = "+" | "-" | "*" | "/" | "<" | "<=" | ">" | ">=" | "==" | "!=";

export type Expr =
  | { op: "num"; v: number }
  | { op: "name"; name: string }
  | { op: "neg"; a: Expr }
  | { op: "bin"; f: BinaryOp; a: Expr; b: Expr }
  | { op: "call"; f: ExprFunction; args: Expr[] };

export interface ExprFault {
  message: string;
  hint?: string;
}

export type ExprParse = { ok: true; expr: Expr; nodes: number; names: ReadonlySet<string> } | ({ ok: false } & ExprFault);

// --- tokens --------------------------------------------------------------------------------------------------------

type Token = { t: "num"; v: number } | { t: "name"; v: string } | { t: "sym"; v: string };

const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;
const SYMBOLS = ["<=", ">=", "==", "!=", "+", "-", "*", "/", "<", ">", "(", ")", ","] as const;
const ALIASES: Readonly<Record<string, string>> = { "×": "*", "÷": "/", "−": "-" };
/** What a model writes from other languages, and what to write instead. */
const NOT_HERE: ReadonlyArray<readonly [string, string]> = [
  ["&&", "write and(a, b)"],
  ["||", "write or(a, b)"],
  ["**", "multiply it out: there is no power"],
  ["^", "multiply it out: there is no power"],
  ["?", "write if(condition, then, else)"],
  ["%", "write a percentage as a fraction: 10% is 0.1, or uplift / 100"],
  ["=", "compare with ==; there is no assignment"],
  ["!", "write not(a), or != to compare"],
];

class Fault extends Error {
  constructor(
    readonly fault: ExprFault,
  ) {
    super(fault.message);
  }
}
const fault = (message: string, hint?: string): never => {
  throw new Fault(hint ? { message, hint } : { message });
};

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\n") {
      i++;
      continue;
    }
    const rest = src.slice(i);
    const num = NUMBER.exec(rest);
    if (num) {
      const v = Number(num[0]);
      if (!Number.isFinite(v)) fault(`the number ${num[0]} is too large`);
      if (NAME.test(src.slice(i + num[0].length))) fault(`"${src.slice(i, i + num[0].length + 1)}" runs a number into a name`, "put an operator between them: 2 * qty");
      tokens.push({ t: "num", v });
      i += num[0].length;
      continue;
    }
    const name = NAME.exec(rest);
    if (name) {
      if (name[0].length > 32) fault(`the name ${name[0].slice(0, 32)}... is over 32 characters`);
      tokens.push({ t: "name", v: name[0] });
      i += name[0].length;
      continue;
    }
    const alias = ALIASES[c];
    if (alias) {
      tokens.push({ t: "sym", v: alias });
      i++;
      continue;
    }
    const sym = SYMBOLS.find((s) => rest.startsWith(s));
    // "**" before "*", but "!=" and "==" are ours
    const foreign = NOT_HERE.find(([s]) => rest.startsWith(s) && !(sym && sym.length > s.length));
    if (foreign) fault(`"${foreign[0]}" is not part of this language`, foreign[1]);
    if (sym) {
      tokens.push({ t: "sym", v: sym });
      i += sym.length;
      continue;
    }
    fault(`"${c}" is not part of this language`, `numbers, names, + - * /, comparisons, brackets and ${FUNCTION_LIST}`);
  }
  return tokens;
}

// --- parse ---------------------------------------------------------------------------------------------------------

const COMPARE: ReadonlySet<string> = new Set(["<", "<=", ">", ">=", "==", "!="]);

class Parser {
  private i = 0;
  nodes = 0;
  readonly used = new Set<string>();
  constructor(
    private readonly tokens: Token[],
    private readonly known: (name: string) => ExprFault | undefined,
  ) {}

  private peek(): Token | undefined {
    return this.tokens[this.i];
  }
  private isSym(v: string): boolean {
    const t = this.peek();
    return t?.t === "sym" && t.v === v;
  }
  private node(depth: number): void {
    if (++this.nodes > EXPR_LIMITS.nodes) fault(`over ${EXPR_LIMITS.nodes} numbers, names and operators`, "split it: give a part its own output and use that output's id");
    if (depth > EXPR_LIMITS.depth) fault(`nested over ${EXPR_LIMITS.depth} deep`, "split it: give a part its own output and use that output's id");
  }

  parse(): Expr {
    if (!this.tokens.length) fault("the expression is empty");
    const e = this.compare(0);
    const t = this.peek();
    if (t?.v === ")") fault("a closing bracket has no opening one");
    if (t?.v === ",") fault("a comma outside a function's brackets", "write numbers without separators: 1200, not 1,200");
    if (t) fault(`unexpected "${t.v}" after a complete expression`, "join the parts with an operator");
    return e;
  }

  private compare(depth: number): Expr {
    const a = this.sum(depth);
    const t = this.peek();
    if (t?.t !== "sym" || !COMPARE.has(t.v)) return a;
    this.i++;
    this.node(depth);
    const b = this.sum(depth + 1);
    const next = this.peek();
    if (next?.t === "sym" && COMPARE.has(next.v)) fault("comparisons do not chain", "write and(a < b, b < c)");
    return { op: "bin", f: t.v as BinaryOp, a, b };
  }

  private sum(depth: number): Expr {
    let a = this.term(depth);
    while (this.isSym("+") || this.isSym("-")) {
      const f = this.tokens[this.i++]!.v as BinaryOp;
      this.node(depth);
      a = { op: "bin", f, a, b: this.term(depth + 1) };
    }
    return a;
  }

  private term(depth: number): Expr {
    let a = this.unary(depth);
    while (this.isSym("*") || this.isSym("/")) {
      const f = this.tokens[this.i++]!.v as BinaryOp;
      this.node(depth);
      a = { op: "bin", f, a, b: this.unary(depth + 1) };
    }
    return a;
  }

  private unary(depth: number): Expr {
    if (this.isSym("-")) {
      this.i++;
      this.node(depth);
      return { op: "neg", a: this.unary(depth + 1) };
    }
    if (this.isSym("+")) fault('a leading "+" is not needed', "drop it");
    return this.atom(depth);
  }

  private atom(depth: number): Expr {
    const t = this.peek();
    if (!t) return fault("the expression ends where a number or a name should be");
    this.node(depth);
    this.i++;
    if (t.t === "num") return { op: "num", v: t.v };
    if (t.t === "sym") {
      if (t.v !== "(") return fault(`"${t.v}" where a number or a name should be`);
      const e = this.compare(depth + 1);
      if (!this.isSym(")")) fault("a bracket is not closed");
      this.i++;
      return e;
    }
    if (this.isSym("(")) return this.call(t.v, depth);
    if (isFunction(t.v)) fault(`${t.v} is a function`, `call it: ${t.v}(...)`);
    const unknown = this.known(t.v);
    if (unknown) throw new Fault(unknown);
    this.used.add(t.v);
    return { op: "name", name: t.v };
  }

  private call(name: string, depth: number): Expr {
    if (!isFunction(name)) return fault(`there is no function ${name}`, `the functions: ${FUNCTION_LIST}`);
    this.i++;
    const args: Expr[] = [];
    if (!this.isSym(")")) {
      for (;;) {
        args.push(this.compare(depth + 1));
        if (!this.isSym(",")) break;
        this.i++;
      }
    }
    if (!this.isSym(")")) fault(`${name}( is not closed`, "separate its arguments with commas");
    this.i++;
    const [lo, hi] = EXPR_FUNCTIONS[name];
    if (args.length < lo || args.length > hi) fault(`${name} takes ${lo === hi ? lo : `${lo} to ${hi}`} argument${hi === 1 ? "" : "s"}; ${args.length} given`);
    if (name === "round" && args[1]) {
      const d = args[1];
      if (d.op !== "num" || !Number.isInteger(d.v) || d.v > EXPR_LIMITS.roundDigits) fault(`round's digits are a whole number from 0 to ${EXPR_LIMITS.roundDigits}, written as a number`, "round(x, 1) keeps one decimal");
    }
    return { op: "call", f: name, args };
  }
}

/**
 * Parses one expression. `known` answers a name: undefined when the expression may use it, else the fault that says
 * why not (the caller knows which names are in scope). Never throws.
 */
export function parseExpr(src: string, known: (name: string) => ExprFault | undefined): ExprParse {
  if (src.length > EXPR_LIMITS.chars) return { ok: false, message: `${src.length} characters; an expression is at most ${EXPR_LIMITS.chars}`, hint: "split it: give a part its own output and use that output's id" };
  try {
    const p = new Parser(tokenize(src), known);
    const expr = p.parse();
    return { ok: true, expr, nodes: p.nodes, names: p.used };
  } catch (e) {
    if (e instanceof Fault) return { ok: false, ...e.fault };
    throw e;
  }
}

// --- evaluate ------------------------------------------------------------------------------------------------------

/** A value: a finite number, or null where it cannot be worked out. */
export type Value = number | null;

const finite = (v: number): Value => (Number.isFinite(v) ? (v === 0 ? 0 : v) : null);
const truth = (v: Value): boolean | null => (v === null ? null : v !== 0);

function binary(f: BinaryOp, a: Value, b: Value): Value {
  if (a === null || b === null) return null;
  switch (f) {
    case "+":
      return finite(a + b);
    case "-":
      return finite(a - b);
    case "*":
      return finite(a * b);
    case "/":
      // a division by zero is never finite (±Infinity, or NaN for 0 / 0): null
      return finite(a / b);
    case "<":
      return a < b ? 1 : 0;
    case "<=":
      return a <= b ? 1 : 0;
    case ">":
      return a > b ? 1 : 0;
    case ">=":
      return a >= b ? 1 : 0;
    case "==":
      return a === b ? 1 : 0;
    case "!=":
      return a !== b ? 1 : 0;
  }
}

/** Half away from zero at the kept digit, so 2.5 is 3 and -2.5 is -3 on every engine. */
function roundTo(v: number, digits: number): Value {
  const k = 10 ** digits;
  return finite((Math.sign(v) * Math.round(Math.abs(v) * k)) / k);
}

/**
 * The expression's value with each name read from `scope`. Pure: the same tree and scope give the same value. The
 * recursion is bounded by the tree's depth (EXPR_LIMITS.depth, held by parseExpr).
 */
export function evalExpr(e: Expr, scope: (name: string) => Value): Value {
  switch (e.op) {
    case "num":
      return e.v;
    case "name":
      return scope(e.name);
    case "neg": {
      const a = evalExpr(e.a, scope);
      return a === null ? null : finite(-a);
    }
    case "bin":
      return binary(e.f, evalExpr(e.a, scope), evalExpr(e.b, scope));
    case "call":
      return call(e.f, e.args, scope);
  }
}

function call(f: ExprFunction, args: Expr[], scope: (name: string) => Value): Value {
  const at = (i: number) => evalExpr(args[i]!, scope);
  switch (f) {
    case "if": {
      const c = truth(at(0));
      return c === null ? null : at(c ? 1 : 2);
    }
    case "and":
    case "or": {
      for (let i = 0; i < args.length; i++) {
        const c = truth(at(i));
        if (c === null) return null;
        if (c === (f === "or")) return c ? 1 : 0;
      }
      return f === "and" ? 1 : 0;
    }
    case "not": {
      const c = truth(at(0));
      return c === null ? null : c ? 0 : 1;
    }
    default:
      break;
  }
  const vs: number[] = [];
  for (let i = 0; i < args.length; i++) {
    const v = at(i);
    if (v === null) return null;
    vs.push(v);
  }
  const [a = 0, b = 0, c = 0] = vs;
  switch (f) {
    case "min":
      return finite(Math.min(...vs));
    case "max":
      return finite(Math.max(...vs));
    case "round":
      return roundTo(a, vs.length > 1 ? b : 0);
    case "floor":
      return finite(Math.floor(a));
    case "ceil":
      return finite(Math.ceil(a));
    case "abs":
      return Math.abs(a);
    case "clamp":
      return b > c ? null : Math.min(Math.max(a, b), c);
  }
}

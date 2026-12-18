import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { BLOCK_ID, CONTROL, CRITERIA_LIMITS, parseRunCriteria, type CriterionInput, type HopCriteriaTask, HOME_BLOCK_KINDS, HOME_BLOCK_SIZES, HOME_LIMITS, HOME_NEED_REF, HOME_NEEDS_LIMITS, HOME_SOURCE_NAMES, type HomeSourceName, APP_LIMITS, CSP_ORIGIN, HOP_UI_APPS, HOP_UI_DETAILS, PERSONALISE_ALLOW, VOCABULARY_LIMITS, type HomeBlockKind, type HomeBlockSize, type HomePersonalise, type HopUiApps, type HopUiDetail, type HopUiView, type HopVocabulary } from "@mlpal/harness-protocol";
import { z } from "zod";

/**
 * W3-1: the `ui` section of hop.yaml, first version (WAVE-3-HOP-SHAPED-HOME §2): starters, and a home of one to four
 * blocks, each fed by one script inside the HOP's directory. Inline, or `ui: file:<relpath>` naming a YAML file of the
 * same shape. It is the HOP's own: a child HOP never inherits its parent's (a parent's scripts are its own files), and
 * it is not a tunable surface. A script path is always relative to the HOP's directory, whichever file declares it.
 *
 * 0.37.0 (protocol home-authoring.ts) adds a block's `size`, a block fed by one read-only MCP tool call (`tool`, of a
 * server `requires.mcp` lists) instead of a script, and the HOP's `vocabulary`. The whole authoring path:
 *
 *   ui:
 *     starters: [What changed before the 02:10 page?]
 *     vocabulary:
 *       object: { one: incident, many: incidents }
 *       run: { one: investigation, many: investigations }
 *       verbs: { start: Start an investigation, ask: Ask about this incident }
 *     home:
 *       headline: Incidents across your services
 *       blocks:
 *         - { id: open, title: Open incidents, script: ui/open.py, kind: kpis, refresh: 15m }
 *         - { id: queue, title: Waiting on you, tool: { server: tickets, name: home_queue, args: { limit: 10 } }, kind: grid, size: full }
 *     personalise: { allow: [keep, hide, order], lock: [open] }
 *
 * 0.41.0 (protocol home-needs.ts) adds what a block needs to run (`needs`: entries of the HOP's own `requires`,
 * `binary:<name>` or `mcp:<name>`) and one platform read the engine hands its script on stdin (`source`):
 *
 *         - { id: hops, title: Your HOPs, script: ui/home/hops.py, kind: kpis, needs: [binary:mlpal] }
 *         - { id: spend, title: Gateway spend, script: ui/home/spend.py, kind: chart, source: usage }
 *
 * `yodex hop lint` checks it at load; `yodex hop lint --home` runs each script and calls each tool once.
 */

/** A home line is one line: the display titles' character rule (CONTROL, shared), and no tab or newline either. */
const LINE_BREAK = /[\t\n]/;
const REFRESH = /^(\d{1,4})(m|h)$/;

const plain = (max: number, what: string) =>
  z
    .string()
    .refine((s) => s.trim().length > 0, `${what} is empty`)
    .refine((s) => [...s].length <= max, `${what} is at most ${max} characters`)
    .refine((s) => !CONTROL.test(s) && !LINE_BREAK.test(s), `${what} has a control or invisible character (a bidi override or isolate, a zero-width space, a line break): it would read differently from what it is`);

function refreshMinutes(s: string): number | null {
  const m = REFRESH.exec(s);
  return m ? Number(m[1]) * (m[2] === "h" ? 60 : 1) : null;
}

/** An MCP server name as a HOP's `requires.mcp` names one; a tool name as MCP allows it. */
const MCP_SERVER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MCP_TOOL = /^[A-Za-z0-9_][A-Za-z0-9_.\-/]{0,127}$/;
/** A tool block's fixed arguments, as compact JSON. */
const TOOL_ARGS_BYTES = 4 * 1024;

/** 0.37.0 (protocol home-authoring.ts): a block fed by one call of a read-only tool of a server the HOP requires. */
const toolSchema = z
  .object({
    server: z.string().regex(MCP_SERVER, "tool.server is the name of an MCP server the HOP lists in requires.mcp"),
    name: z.string().regex(MCP_TOOL, "tool.name is the tool's name as its server lists it"),
    args: z
      .record(z.unknown())
      .refine((a) => Buffer.byteLength(JSON.stringify(a)) <= TOOL_ARGS_BYTES, `tool.args is at most ${TOOL_ARGS_BYTES} bytes as JSON`)
      .optional(),
  })
  .strict();

const blockSchema = z
  .object({
    id: z.string().regex(BLOCK_ID, "a home block id is lowercase letters, digits and hyphens, starting with a letter, at most 40"),
    title: plain(HOME_LIMITS.titleChars, "a home block title"),
    script: z.string().min(1).optional(),
    tool: toolSchema.optional(),
    /** The kind the script prints, declared so the home can be laid out before it runs. */
    kind: z.enum(HOME_BLOCK_KINDS, { errorMap: () => ({ message: `kind is one of ${HOME_BLOCK_KINDS.join(", ")}` }) }).optional(),
    size: z.enum(HOME_BLOCK_SIZES, { errorMap: () => ({ message: `size is ${HOME_BLOCK_SIZES.join(" or ")}: half shares a row with the next half block, full takes the row` }) }).optional(),
    /** 0.41.0: entries of the HOP's `requires` the block depends on (load.ts checks each names one). */
    needs: z
      .array(z.string().regex(HOME_NEED_REF, "a need is binary:<name> or mcp:<name>, an entry of the HOP's requires.binaries or requires.mcp"))
      .min(1, "needs lists at least one entry; leave it out when the block needs nothing")
      .max(HOME_NEEDS_LIMITS.perBlock, `a block lists at most ${HOME_NEEDS_LIMITS.perBlock} needs`)
      .refine((l) => new Set(l).size === l.length, "a need is listed twice")
      .optional(),
    /** 0.41.0: one platform read the engine makes and hands the script on stdin. */
    source: z.enum(HOME_SOURCE_NAMES as [HomeSourceName, ...HomeSourceName[]], { errorMap: () => ({ message: `source is one of the engine's platform reads: ${HOME_SOURCE_NAMES.join(", ")}` }) }).optional(),
    refresh: z
      .string()
      .refine((s) => {
        const m = refreshMinutes(s);
        return m !== null && m >= HOME_LIMITS.refreshMinMinutes && m <= HOME_LIMITS.refreshMaxMinutes;
      }, `refresh is <n>m or <n>h, from ${HOME_LIMITS.refreshMinMinutes}m to 24h`)
      .default(HOME_LIMITS.refreshDefault),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.script === undefined && b.tool === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `home block ${b.id} has neither script nor tool: give it one` });
    if (b.script !== undefined && b.tool !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `home block ${b.id} has both script and tool: give it one` });
    if (b.source !== undefined && b.tool !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `home block ${b.id} has a source and a tool: a source is handed to a script` });
  });

/** A noun in both forms, each a word or a short phrase on one line. */
const nounSchema = z
  .object({ one: plain(VOCABULARY_LIMITS.nounChars, "vocabulary noun (one)"), many: plain(VOCABULARY_LIMITS.nounChars, "vocabulary noun (many)") })
  .strict();

/** 0.37.0 (protocol home-authoring.ts `HopVocabulary`): the HOP's own words. */
const vocabularySchema = z
  .object({
    object: nounSchema.optional(),
    run: nounSchema.optional(),
    verbs: z
      .object({ start: plain(VOCABULARY_LIMITS.labelChars, "vocabulary.verbs.start").optional(), ask: plain(VOCABULARY_LIMITS.labelChars, "vocabulary.verbs.ask").optional() })
      .strict()
      .optional(),
  })
  .strict();

/** `full` is the display spec's first word for `developer`, kept as its alias. */
const detailSchema = z.preprocess(
  (v) => (v === "full" ? "developer" : v),
  z.enum(HOP_UI_DETAILS, { errorMap: () => ({ message: "detail is summary, steps or developer (full is developer): the most a hosted user of this HOP may choose to see" }) }),
);

/** W3-C (protocol ui-state.ts): what a person may change on the home. `false` keeps the home the author's alone;
 *  `allow` absent allows every change; `lock` names home blocks a person can neither hide nor move. */
const personaliseObject = z
  .object({
    allow: z
      .array(z.enum(PERSONALISE_ALLOW, { errorMap: () => ({ message: `personalise.allow lists ${PERSONALISE_ALLOW.join(", ")}` }) }))
      .refine((l) => new Set(l).size === l.length, "personalise.allow lists a change twice")
      .optional(),
    lock: z.array(z.string().regex(BLOCK_ID, "personalise.lock names home block ids")).max(HOME_LIMITS.blocks).optional(),
  })
  .strict();
/** Not a zod union, whose refusal would say only "Invalid input": the object's faults keep their paths and words. */
const personaliseSchema = z.unknown().transform((v, ctx): false | z.infer<typeof personaliseObject> => {
  if (v === false) return false;
  const r = personaliseObject.safeParse(v);
  if (r.success) return r.data;
  for (const issue of r.error.issues) ctx.addIssue({ ...issue, code: z.ZodIssueCode.custom, message: issue.message });
  return z.NEVER;
});

/** 0.37.0: default acceptance criteria for a kind of task: the same rules as `run.criteria`, at least one. */
const criteriaItems = z.unknown().transform((v, ctx): CriterionInput[] => {
  const r = parseRunCriteria(v);
  if (!r.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.error });
  else if (!r.value.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a kind of task lists at least one criterion" });
  return r.ok ? r.value : z.NEVER;
});
const criteriaTaskSchema = z.object({ task: plain(CRITERIA_LIMITS.taskChars, "a criteria task"), items: criteriaItems }).strict();

export const uiSchema = z
  .object({
    starters: z
      .array(plain(HOME_LIMITS.starterChars, "a starter"))
      .max(HOME_LIMITS.starters, `at most ${HOME_LIMITS.starters} starters`)
      .refine((l) => new Set(l).size === l.length, "a starter is listed twice")
      .default([]),
    home: z
      .object({
        headline: plain(HOME_LIMITS.headlineChars, "a home headline").optional(),
        blocks: z
          .array(blockSchema)
          .min(1, "a home has at least one block")
          .max(HOME_LIMITS.blocks, `a home has at most ${HOME_LIMITS.blocks} blocks`)
          .refine((bs) => new Set(bs.map((b) => b.id)).size === bs.length, "a home block id is used twice"),
      })
      .strict()
      .optional(),
    detail: detailSchema.optional(),
    personalise: personaliseSchema.optional(),
    /** W3-A: which apps run in a sealed frame (DISPLAY-PROTOCOL-v0 §9.4): none, the author's widgets, or those and
     *  model-written apps. Absent: both in a person's own workspace; a hosted page never runs a model-written app. */
    apps: z.enum(HOP_UI_APPS, { errorMap: () => ({ message: "apps is none, author or author_and_model" }) }).optional(),
    /** W3-A: per MCP server, the only origins its widgets may reach, narrowing what the server declares (`[]`: none). */
    vocabulary: vocabularySchema.optional(),
    widget_domains: z
      .record(
        z.string().min(1).max(128),
        z.array(z.string().max(APP_LIMITS.domainChars).regex(CSP_ORIGIN, "a widget domain is https:// or wss:// and a lowercase host, an optional *. and port")).max(APP_LIMITS.domains),
      )
      .optional(),
    /** 0.37.0: default acceptance criteria per kind of task, offered to a person starting a run. */
    criteria: z
      .array(criteriaTaskSchema)
      .max(CRITERIA_LIMITS.tasks, `at most ${CRITERIA_LIMITS.tasks} kinds of task`)
      .refine((l) => new Set(l.map((t) => t.task)).size === l.length, "a criteria task is listed twice")
      .optional(),
  })
  .strict()
  .superRefine((ui, ctx) => {
    const lock = ui.personalise ? (ui.personalise.lock ?? []) : [];
    const ids = new Set(ui.home?.blocks.map((b) => b.id) ?? []);
    for (const [i, id] of lock.entries()) if (!ids.has(id)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["personalise", "lock", i], message: `personalise.lock names ${id}, which is not a home block` });
  });

export type UiSection = z.infer<typeof uiSchema>;

/** What hop.yaml's `ui` key takes: the section inline, or `file:<relpath>`. Not a zod union, whose refusal would say
 *  only "Invalid input": an inline section's faults keep their own paths and messages. */
export const uiFieldSchema = z.unknown().transform((v, ctx): string | UiSection => {
  if (typeof v === "string") {
    if (!v.startsWith("file:")) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "ui is the section itself or file:<relpath>" });
    return v;
  }
  const r = uiSchema.safeParse(v);
  if (r.success) return r.data;
  for (const issue of r.error.issues) ctx.addIssue({ ...issue, code: z.ZodIssueCode.custom, message: issue.message });
  return z.NEVER;
});

/** 0.37.0: a tool block's call, as hop.yaml declares it. */
export interface HomeToolCall {
  server: string;
  name: string;
  args?: Record<string, unknown>;
}

/** A home block: fed by `script` (with `scriptPath`) or by `tool`, never both. */
export interface HopUiBlock {
  id: string;
  title: string;
  /** As declared: relative to the HOP's directory. */
  script?: string;
  /** The script's absolute path (inside the HOP's directory after links). */
  scriptPath?: string;
  tool?: HomeToolCall;
  refresh: string;
  refreshMs: number;
  kind?: HomeBlockKind;
  size?: HomeBlockSize;
  /** 0.41.0: as declared, `binary:<name>` / `mcp:<name>`. */
  needs?: string[];
  /** 0.41.0: the platform read handed to its script. */
  source?: HomeSourceName;
}

/** What feeds a block, for an author's message: its script's path, or `mcp <server>.<tool>`. */
export const blockSource = (b: Pick<HopUiBlock, "script" | "tool">): string => (b.tool ? `mcp ${b.tool.server}.${b.tool.name}` : (b.script ?? "?"));

/** The composed `ui` of a Profile. */
export interface HopUi {
  starters: string[];
  home?: { headline?: string; blocks: HopUiBlock[] };
  detail?: HopUiDetail;
  /** Normalised: `allow` and `lock` always present when it is not `false`. */
  personalise?: HomePersonalise;
  apps?: HopUiApps;
  widgetDomains?: Record<string, string[]>;
  criteria?: HopCriteriaTask[];
  vocabulary?: HopVocabulary;
}

/** Whether `abs` is strictly inside `root`, by its text and after links (a path that does not resolve: by its text). */
function inside(abs: string, root: string): boolean {
  const within = (p: string, r: string) => {
    const rel = relative(r, p);
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
  if (!within(resolve(abs), resolve(root))) return false;
  try {
    return within(realpathSync(abs), realpathSync(root));
  } catch {
    return true;
  }
}

function parseIssue(file: string, e: z.ZodError): Error {
  const first = e.issues[0]!;
  const at = first.path.length ? ` at ui.${first.path.join(".")}` : "";
  return new Error(`${file} is not a valid profile${at}: ${first.message}`);
}

/**
 * The `ui` value as declared (inline or `file:`), parsed and resolved against the HOP's directory `dir`: every script
 * is inside `dir` after links, exists, and is a file the engine can run (a `.py` or `.sh`, or an executable). `confine`
 * (LoadProfileOptions.confineTo) additionally holds a `file:` reference to that root. Throws a load error naming the
 * field.
 */
export function resolveUi(value: string | UiSection, dir: string, confine: (abs: string, field: string) => string): HopUi {
  let section: UiSection;
  if (typeof value === "string") {
    const rel = value.slice("file:".length);
    const abs = confine(isAbsolute(rel) ? rel : join(dir, rel), "ui");
    if (!inside(abs, dir)) throw new Error(`profile ui references ${value}, outside the HOP's directory`);
    if (!existsSync(abs)) throw new Error(`profile ui references ${value} but ${abs} does not exist`);
    let raw: unknown;
    try {
      raw = Bun.YAML.parse(readFileSync(abs, "utf8"));
    } catch (e) {
      throw new Error(`${abs} is not valid YAML: ${(e as Error).message}`);
    }
    const r = uiSchema.safeParse(raw);
    if (!r.success) throw parseIssue(abs, r.error);
    section = r.data;
  } else section = value;
  const blocks = section.home?.blocks.map((b, i): HopUiBlock => {
    const common = { id: b.id, title: b.title, refresh: b.refresh, refreshMs: refreshMinutes(b.refresh)! * 60_000, ...(b.kind ? { kind: b.kind } : {}), ...(b.size ? { size: b.size } : {}), ...(b.needs ? { needs: [...b.needs] } : {}), ...(b.source ? { source: b.source } : {}) };
    if (b.tool) return { ...common, tool: { server: b.tool.server, name: b.tool.name, ...(b.tool.args ? { args: b.tool.args } : {}) } };
    const script = b.script!;
    const field = `ui.home.blocks[${i}].script`;
    if (isAbsolute(script)) throw new Error(`profile ${field} is ${script}: a script is a path relative to the HOP's directory`);
    const scriptPath = confine(join(dir, script), field);
    if (!inside(scriptPath, dir)) throw new Error(`profile ${field} references ${script}, outside the HOP's directory`);
    if (!existsSync(scriptPath) || !statSync(scriptPath).isFile()) throw new Error(`profile ${field} references ${script} but ${scriptPath} is not a file`);
    if (!INTERPRETERS[extname(scriptPath)]) {
      try {
        accessSync(scriptPath, constants.X_OK);
      } catch {
        throw new Error(`profile ${field} references ${script}, which is neither a .py or .sh file nor executable`);
      }
    }
    return { ...common, script, scriptPath };
  });
  const headline = section.home?.headline;
  const p = section.personalise;
  const personalise: HomePersonalise | undefined = p === undefined ? undefined : p === false ? false : { allow: p.allow ?? [...PERSONALISE_ALLOW], lock: p.lock ?? [] };
  return {
    starters: section.starters,
    ...(blocks ? { home: { ...(headline !== undefined ? { headline } : {}), blocks } } : {}),
    ...(section.detail ? { detail: section.detail } : {}),
    ...(personalise !== undefined ? { personalise } : {}),
    ...(section.apps ? { apps: section.apps } : {}),
    ...(section.widget_domains ? { widgetDomains: section.widget_domains } : {}),
    ...(section.criteria?.length ? { criteria: section.criteria.map((t) => ({ task: t.task.trim(), items: t.items })) } : {}),
    ...(section.vocabulary ? { vocabulary: section.vocabulary } : {}),
  };
}

/** How a script is started, by extension; any other file is run itself. */
const INTERPRETERS: Readonly<Record<string, string>> = { ".py": "python3", ".sh": "/bin/bash" };

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The shell line that runs a home script: what the sandbox wraps and what the HOP's deny rules judge. `python`: the
 *  interpreter and its leading arguments a `.py` script runs with in place of `python3` (home-script.ts HomePython). */
export function scriptCommand(scriptPath: string, python?: readonly [string, ...string[]]): string {
  if (python && extname(scriptPath) === ".py") return [...python, scriptPath].map(quote).join(" ");
  const interpreter = INTERPRETERS[extname(scriptPath)];
  return interpreter ? `${interpreter} ${quote(scriptPath)}` : quote(scriptPath);
}

/** `ui` as `describe_hop` carries it. */
export function describeUi(ui: HopUi): HopUiView {
  return {
    starters: [...ui.starters],
    ...(ui.home
      ? {
          home: {
            ...(ui.home.headline !== undefined ? { headline: ui.home.headline } : {}),
            blocks: ui.home.blocks.map((b) => ({ id: b.id, title: b.title, ...(b.tool ? { tool: { server: b.tool.server, tool: b.tool.name } } : { script: b.script! }), refresh: b.refresh, ...(b.kind ? { kind: b.kind } : {}), ...(b.size ? { size: b.size } : {}), ...(b.needs ? { needs: [...b.needs] } : {}), ...(b.source ? { source: b.source } : {}) })),
          },
        }
      : {}),
    ...(ui.detail ? { detail: ui.detail } : {}),
    ...(ui.personalise !== undefined ? { personalise: ui.personalise === false ? false : { allow: [...ui.personalise.allow], lock: [...ui.personalise.lock] } } : {}),
    ...(ui.apps ? { apps: ui.apps } : {}),
    ...(ui.widgetDomains ? { widget_domains: ui.widgetDomains } : {}),
    ...(ui.criteria ? { criteria: ui.criteria.map((t) => ({ task: t.task, items: t.items.map((i) => ({ ...i })) })) } : {}),
    ...(ui.vocabulary ? { vocabulary: structuredClone(ui.vocabulary) } : {}),
  };
}

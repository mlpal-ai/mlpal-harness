import { isAbsolute, resolve } from "node:path";
import {
  CRITERIA_BLOCK_ID,
  CRITERIA_LIMITS,
  CRITERIA_TOOL,
  CRITERION_ID,
  CONTROL,
  DISPLAY_CATALOG,
  criteriaCounts,
  criteriaFallback,
  foldCriteria,
  inertFallbackText,
  type ConversationEntry,
  type CriteriaCounts,
  type CriteriaDisplay,
  type CriteriaSpec,
  type CriterionEvidence,
  type CriterionServed,
  type CriterionState,
  type TextDisplay,
} from "@mlpal/harness-protocol";
import { z } from "zod";
import { foldDisplayHistory } from "../display/history";
import type { DisplayPolicy } from "../display/policy";
import type { Logger } from "../obs/logger";
import type { Metrics } from "../obs/metrics";
import { defineTool, type Tool, type ToolContext, type ToolResult } from "../tools/types";

/**
 * 0.37.0 (protocol criteria.ts): the engine's `Criteria` tool, how the agent reports on the acceptance criteria a person
 * set. It is offered only on a session that has criteria (the host says so: `AgentConfig.criteria`), and every call is
 * checked whole against the session's record before anything changes:
 *
 * - `met` needs at least one piece of evidence the engine finds in this session, before the message holding the call:
 *   a call that completed without an error (by its id, by a file it read or wrote, by the command it ran, or by a tool
 *   called once since the person's last message), or a block shown. Words alone never mark a criterion met.
 * - `not_met` needs a note: why.
 * - `waived` is the person's (`run.waive`); the agent can neither waive nor change a waived criterion.
 *
 * A refusal lists every fault and changes nothing. A change is written on the step's `tool_result.criteria` (the state
 * the session folds), drawn as the `criteria` block for a client that names the kind, as its text for any other display
 * client, and counted on the session's record (`SessionSummary.criteria`). Nothing the agent or the person wrote is
 * logged: counters and log lines carry statuses, counts and fault codes only.
 */

export { CRITERIA_TOOL };

const DESCRIPTION =
  "Report on the acceptance criteria the person set (listed with their message). " +
  "Set working_on to the criterion you are about to act for. Mark one met only with evidence already in this session: ref.path of a file a call read or wrote, ref.command of a command that ran, ref.block_id of a block you showed, ref.tool_use_id, or ref.tool for a tool called once since the person's last message. " +
  "Mark one not_met with a note saying why when it cannot be met. Only the person waives a criterion. Report every criterion before your final answer.";

const refSchema = z
  .object({
    path: z.string().optional().describe("a file a call of this session read or wrote"),
    command: z.string().optional().describe("a shell command that ran in this session, as written"),
    block_id: z.string().optional().describe("a block shown in this session"),
    tool_use_id: z.string().optional(),
    tool: z.string().optional().describe("a tool called exactly once since the person's last message"),
  })
  .describe("what the evidence points at; one is enough");

const inputSchema = z.object({
  updates: z
    .array(
      z.object({
        id: z.string().describe("the criterion's id"),
        status: z.string().describe("met | not_met | open"),
        evidence: z.array(z.object({ text: z.string().describe("what it shows, in a few words"), ref: refSchema })).optional().describe(`met: at least one, at most ${CRITERIA_LIMITS.evidence}`),
        note: z.string().optional().describe("not_met: why"),
      }),
    )
    .optional(),
  working_on: z.string().nullable().optional().describe("the criterion you are acting for now (an approval names it); null when none"),
});
type Input = z.infer<typeof inputSchema>;

export interface CriteriaToolDeps {
  /** The session's effective entries (after rewinds), as they stand now. */
  entries: () => Promise<ConversationEntry[]>;
  /** What the run's client draws, or null (no display: the state is still written on the step). */
  policy: DisplayPolicy | null;
  /** Writes the session's counts on its record (`SessionSummary.criteria`). A failure is logged, never the call's. */
  record: (counts: CriteriaCounts) => Promise<void>;
  logger: Logger;
  metrics: Metrics;
  now?: () => string;
}

export interface CriteriaTool extends Tool<Input> {
  /** The criterion the agent last said it works toward, for an ask's card; undefined when none. */
  serving(): Promise<CriterionServed | undefined>;
}

type Fault = { code: string; message: string };

/** What a call may cite: the calls that completed without an error before the message holding this call, in the order
 *  they completed, with their inputs; the blocks shown; the calls since the person's last message. */
interface Citable {
  calls: Map<string, { name: string; input: Record<string, unknown> }>;
  order: string[];
  recent: ReadonlyArray<{ id: string; name: string }>;
  blocks: ReadonlyMap<string, number>;
}

const NOT_EVIDENCE: ReadonlySet<string> = new Set([CRITERIA_TOOL, "Show"]);
const PATH_KEYS = ["file_path", "path", "notebook_path"] as const;

function citable(entries: ConversationEntry[], toolUseId: string | undefined): Citable {
  const h = foldDisplayHistory(entries, toolUseId);
  const inputs = new Map<string, { name: string; input: Record<string, unknown> }>();
  for (const { payload } of entries) {
    if (payload.type !== "assistant" || !Array.isArray(payload.message.content)) continue;
    for (const b of payload.message.content) {
      if (b.type !== "tool_use") continue;
      const input = typeof b.input === "object" && b.input !== null && !Array.isArray(b.input) ? (b.input as Record<string, unknown>) : {};
      inputs.set(b.id, { name: b.name, input });
    }
  }
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
  for (const id of h.verifiableIds ?? []) {
    const c = inputs.get(id);
    if (c && !NOT_EVIDENCE.has(c.name)) calls.set(id, c);
  }
  return { calls, order: [...calls.keys()], recent: (h.recentCalls ?? []).filter((c) => !NOT_EVIDENCE.has(c.name)), blocks: h.revisions };
}

type Ref = NonNullable<NonNullable<NonNullable<Input["updates"]>[number]["evidence"]>[number]["ref"]>;

/** The call or block a ref names, or why it names none. The last matching call wins for a path or a command. */
function resolveRef(ref: Ref, c: Citable, cwd: string): { tool_use_id?: string; block_id?: string; path?: string } | string {
  if (ref.tool_use_id !== undefined) return c.calls.has(ref.tool_use_id) ? { tool_use_id: ref.tool_use_id } : "names no call of this session that completed";
  if (ref.block_id !== undefined) return c.blocks.has(ref.block_id) ? { block_id: ref.block_id } : "names no block shown in this session";
  if (ref.path !== undefined) {
    const want = resolve(cwd, ref.path.trim());
    const hit = [...c.order].reverse().find((id) => {
      const input = c.calls.get(id)!.input;
      return PATH_KEYS.some((k) => typeof input[k] === "string" && resolve(cwd, input[k] as string) === want);
    });
    const shown = isAbsolute(ref.path) ? ref.path : ref.path.trim();
    return hit ? { tool_use_id: hit, path: shown } : "names no file a call of this session read or wrote";
  }
  if (ref.command !== undefined) {
    const want = ref.command.trim();
    const hit = want.length >= 2 ? [...c.order].reverse().find((id) => typeof c.calls.get(id)!.input.command === "string" && (c.calls.get(id)!.input.command as string).includes(want)) : undefined;
    return hit ? { tool_use_id: hit } : "names no command that ran in this session";
  }
  if (ref.tool !== undefined) {
    const hits = c.recent.filter((r) => r.name === ref.tool!.trim());
    return hits.length === 1 ? { tool_use_id: hits[0]!.id } : hits.length ? `${hits.length} calls of that tool since the person's last message: name one by its path or command` : "names no tool called since the person's last message";
  }
  return "names nothing";
}

const plainLine = (s: string | undefined, max: number): boolean => typeof s === "string" && s.trim().length > 0 && [...s.trim()].length <= max && !CONTROL.test(s) && !/[\r\n]/.test(s.trim());

/** The call's changes applied to `spec`, or every fault found (nothing applies then). */
function apply(spec: CriteriaSpec, input: Input, c: Citable, cwd: string, at: string): { spec: CriteriaSpec; dropped: number } | { faults: Fault[] } {
  const faults: Fault[] = [];
  const byId = new Map(spec.items.map((i) => [i.id, i]));
  const known = spec.items.map((i) => i.id).join(", ");
  const updates = input.updates ?? [];
  if (!updates.length && input.working_on === undefined) faults.push({ code: "nothing_to_report", message: "give updates or working_on" });
  if (updates.length > CRITERIA_LIMITS.items) faults.push({ code: "too_many", message: `at most ${CRITERIA_LIMITS.items} updates` });
  const next = new Map<string, CriterionState>();
  let dropped = 0;
  updates.slice(0, CRITERIA_LIMITS.items).forEach((u, i) => {
    const at_ = `updates[${i}]`;
    const cur = byId.get(u.id);
    if (!cur) return void faults.push({ code: "unknown_criterion", message: `${at_}.id ${CRITERION_ID.test(u.id) ? u.id : "(invalid)"} is not a criterion of this session; they are ${known}` });
    if (next.has(u.id)) return void faults.push({ code: "twice", message: `${at_}: ${u.id} is updated twice` });
    if (u.status === "waived") return void faults.push({ code: "waive_is_the_persons", message: `${at_}: only the person waives a criterion; if ${u.id} cannot be met, report not_met with a note` });
    if (cur.status === "waived") return void faults.push({ code: "waived", message: `${at_}: the person waived ${u.id}; leave it` });
    if (u.status !== "met" && u.status !== "not_met" && u.status !== "open") return void faults.push({ code: "status", message: `${at_}.status is met, not_met or open` });
    const evidence = u.evidence ?? [];
    if (evidence.length > CRITERIA_LIMITS.evidence) return void faults.push({ code: "too_much_evidence", message: `${at_}: at most ${CRITERIA_LIMITS.evidence} pieces of evidence` });
    if (u.note !== undefined && !plainLine(u.note, CRITERIA_LIMITS.noteChars)) return void faults.push({ code: "note", message: `${at_}.note is one plain line of at most ${CRITERIA_LIMITS.noteChars} characters` });
    if (u.status === "not_met" && u.note === undefined) return void faults.push({ code: "not_met_needs_note", message: `${at_}: not_met needs a note saying why` });
    const kept: CriterionEvidence[] = [];
    const why: string[] = [];
    for (const [j, e] of evidence.entries()) {
      if (!plainLine(e.text, CRITERIA_LIMITS.evidenceChars)) {
        faults.push({ code: "evidence_text", message: `${at_}.evidence[${j}].text is one plain line of at most ${CRITERIA_LIMITS.evidenceChars} characters` });
        continue;
      }
      const ref = resolveRef(e.ref ?? {}, c, cwd);
      if (typeof ref === "string") {
        why.push(`evidence[${j}].ref ${ref}`);
        dropped++;
        continue;
      }
      kept.push({ text: e.text.trim(), ref, verified: true });
    }
    if (u.status === "met" && !kept.length) {
      return void faults.push({
        code: "met_without_evidence",
        message: `${at_}: met needs at least one piece of evidence found in this session${why.length ? ` (${why.join("; ")})` : ""}: ref.path of a file a call read or wrote, ref.command of a command that ran, ref.block_id of a block shown, or ref.tool_use_id`,
      });
    }
    const state: CriterionState = { id: cur.id, text: cur.text, status: u.status, by: "agent", at };
    if (u.status !== "open" && kept.length) state.evidence = kept;
    if (u.status === "not_met" && u.note) state.note = u.note.trim();
    next.set(u.id, state);
  });
  let working = spec.working_on;
  if (input.working_on === null) working = undefined;
  else if (input.working_on !== undefined) {
    const w = byId.get(input.working_on);
    const after = next.get(input.working_on)?.status ?? w?.status;
    if (!w) faults.push({ code: "unknown_criterion", message: `working_on ${CRITERION_ID.test(input.working_on) ? input.working_on : "(invalid)"} is not a criterion of this session; they are ${known}` });
    else if (after === "waived" || after === "met") faults.push({ code: "working_on_closed", message: `working_on: ${w.id} is ${after}` });
    else working = w.id;
  }
  if (faults.length) return { faults };
  // a criterion the agent closes is no longer what it works toward
  if (working && (next.get(working)?.status === "met" || next.get(working)?.status === "not_met") && input.working_on !== working) working = undefined;
  return { spec: { items: spec.items.map((i) => next.get(i.id) ?? i), ...(working ? { working_on: working } : {}) }, dropped };
}

function summaryLine(spec: CriteriaSpec): string {
  const c = criteriaCounts(spec);
  const open = spec.items.filter((i) => i.status === "open").map((i) => i.id);
  const notMet = spec.items.filter((i) => i.status === "not_met").map((i) => i.id);
  return `Criteria: ${c.met} of ${c.total} met${notMet.length ? `; not met: ${notMet.join(", ")}` : ""}${c.waived ? `; ${c.waived} waived by the person` : ""}${open.length ? `; open: ${open.join(", ")}` : ""}${spec.working_on ? `. Working on ${spec.working_on}.` : "."}`;
}

export function createCriteriaTool(deps: CriteriaToolDeps): CriteriaTool {
  const { logger: log, metrics } = deps;
  const now = deps.now ?? (() => new Date().toISOString());
  /** The state after this engine's last change, so an ask needs no store read; null until a call or a read. */
  let current: CriteriaSpec | null | undefined;
  /** The block's revisions this engine assigned (two calls in one message run concurrently). */
  let assigned = 0;

  const envelope = (spec: CriteriaSpec, revision: number, toolUseId: string | undefined): CriteriaDisplay | TextDisplay | undefined => {
    const policy = deps.policy;
    if (!policy) return undefined;
    const fallback = { text: inertFallbackText(criteriaFallback(spec)) };
    const source = { by: "engine" as const, ...(toolUseId ? { tool_use_ids: [toolUseId] } : {}) };
    if (policy.criteria) return { v: 1, block_id: CRITERIA_BLOCK_ID, revision, op: "snapshot", level: "block", kind: "criteria", catalog: DISPLAY_CATALOG, spec, fallback, source, title: "Done when", status: "ok" };
    // a display client that does not draw the kind reads its text, as it would any block it cannot draw
    return { v: 1, block_id: CRITERIA_BLOCK_ID, revision, op: "snapshot", level: "text", fallback, source, status: "fallback_only" };
  };

  const tool = defineTool<Input>({
    name: CRITERIA_TOOL,
    hands: "pure",
    description: DESCRIPTION,
    readOnly: true,
    schema: inputSchema,
    async call(input: Input, ctx: ToolContext): Promise<ToolResult> {
      const entries = await deps.entries();
      const spec = foldCriteria(entries.map((e) => e.payload));
      if (!spec) {
        metrics.increment("criteria.refused", 1, { code: "no_criteria" });
        return { content: "This session has no acceptance criteria: there is nothing to report. Carry on with the task.", isError: true };
      }
      const outcome = apply(spec, input, citable(entries, ctx.toolUseId), ctx.cwd, now());
      if ("faults" in outcome) {
        for (const f of outcome.faults.slice(0, 1)) metrics.increment("criteria.refused", 1, { code: f.code });
        log.warn("criteria update refused", { codes: outcome.faults.map((f) => f.code).slice(0, 12), faults: outcome.faults.length });
        current = spec;
        return { content: `Nothing changed. ${outcome.faults.length === 1 ? "Fix this" : "Fix them all"} and call ${CRITERIA_TOOL} again:\n${outcome.faults.map((f) => `- ${f.message}`).join("\n")}\n${summaryLine(spec)}`, isError: true };
      }
      const next = outcome.spec;
      current = next;
      const counts = criteriaCounts(next);
      for (const i of next.items) if (spec.items.find((s) => s.id === i.id)?.status !== i.status) metrics.increment("criteria.status", 1, { status: i.status, by: "agent" });
      if (outcome.dropped) metrics.increment("criteria.evidence_dropped", outcome.dropped);
      await deps.record(counts).catch((e: unknown) => log.warn("criteria counts not written to the session record", { error: e instanceof Error ? e.name : typeof e }));
      const revision = (assigned = Math.max(assigned, foldDisplayHistory(entries).revisions.get(CRITERIA_BLOCK_ID) ?? 0) + 1);
      const display = envelope(next, revision, ctx.toolUseId);
      if (display) metrics.increment("display.emitted", 1, { level: display.level, kind: "criteria", source: "engine" });
      log.info("criteria updated", { ...counts, revision, level: display?.level ?? "none" });
      const notice = outcome.dropped ? `\nNote: ${outcome.dropped === 1 ? "1 piece of evidence was" : `${outcome.dropped} pieces of evidence were`} not found in this session and left out.` : "";
      const line = summaryLine(next);
      return {
        content: `${line}${notice}`,
        meta: { criteria: next, displayText: `${line}\n${criteriaFallback(next)}`, ...(display ? { display: [display] } : {}) },
      };
    },
  });

  return {
    ...tool,
    async serving() {
      if (current === undefined) current = foldCriteria((await deps.entries()).map((e) => e.payload));
      const w = current?.working_on;
      const item = w ? current!.items.find((i) => i.id === w) : undefined;
      return item ? { id: item.id, text: item.text } : undefined;
    },
  };
}

/** What the model reads after the person's words on a turn that set or waived criteria: data, in the person's order.
 *  How to work with them is the system prompt's (CRITERIA_INSTRUCTIONS). */
export function criteriaContext(criteria: ReadonlyArray<{ id: string; text: string }> | undefined, waived: ReadonlyArray<{ id: string; note?: string }> | undefined): string | null {
  const lines: string[] = [];
  if (criteria) {
    lines.push(criteria.length ? "Acceptance criteria (the person's; done when each is met):" : "The person cleared the acceptance criteria.");
    for (const c of criteria) lines.push(`- [${c.id}] ${c.text}`);
  }
  if (waived?.length) {
    lines.push("The person waived these criteria (no longer required):");
    for (const w of waived) lines.push(`- [${w.id}]${w.note ? ` ${w.note}` : ""}`);
  }
  return lines.length ? `<acceptance-criteria>\n${lines.join("\n")}\n</acceptance-criteria>` : null;
}

/** The system prompt's section on a session with criteria. */
export const CRITERIA_INSTRUCTIONS =
  "# Acceptance criteria\n" +
  `The person set acceptance criteria for this work (in <acceptance-criteria> after their message). The work is done when each one is met. Use the ${CRITERIA_TOOL} tool: set working_on before you act for a criterion; mark one met only with evidence already in this session (a file a call wrote or read, a command that ran, a block you showed); mark one not_met with a note when it cannot be met. Never claim a criterion is met in prose without marking it. Only the person waives a criterion. Report every criterion before your final answer, and say plainly which are not met.`;

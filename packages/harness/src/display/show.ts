import {
  asDisplayError,
  checkShowInput,
  DISPLAY_CATALOG,
  DISPLAY_LIMITS,
  HOST_OWNED_KINDS,
  isBlockKind,
  isMediaKind,
  mediaByteCap,
  mediaPaths,
  noteInputSchema,
  showInputSchema,
  type BlockDisplay,
  type DisplayEnvelope,
  type MediaDisplay,
  type DisplayError,
  type DisplaySource,
  type Evidence,
  type Replaces,
  type HypothesesSpec,
  type Note,
  type TextDisplay,
  type ShowCheck,
  type ValidShow,
  type AppShowSpec,
} from "@mlpal/harness-protocol";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { Logger } from "../obs/logger";
import type { Metrics } from "../obs/metrics";
import { parseJsonLenient } from "../tools/json";
import { declaredArgsOf, defineTool, type Tool, type ToolContext, type ToolResult } from "../tools/types";
import type { DisplayHistory } from "./history";
import type { DisplayPolicy } from "./policy";
// The model's schema (schema.ts). The tool's own schema accepts anything, so that every fault is answered with a
// typed code by the check (and the fallback shown), never with the registry's generic error.
import { showJsonSchemaFor } from "./schema";
import type { MediaProbe } from "./media";
import { modelAppEnvelope, modelAppsWhy } from "./apps";
import { withAppMembers } from "./app-schema";

/**
 * Show (DISPLAY-PROTOCOL-v0 §3): the engine's tool for putting one typed block in front of the person. Its input is
 * checked before any client sees it; a refusal is a tool error carrying the code, path and hint the model repairs
 * from, and while it repairs the person sees the fallback (a `text` envelope, `repairing`). Each block gets one
 * repair a turn: a second failure is RETRY_EXHAUSTED and the fallback stays (`fallback_only`); a third call is refused
 * unseen. Only a client that draws blocks is offered Show (resolveDisplay).
 *
 * Counting, deliberately: the repair is one per failure, and a success clears it, so a block that alternates between
 * failing and succeeding in one turn gets a repair after each failure (bounded by 200 revisions a block). Two failing
 * Shows of one block in one message count as the failure and its repair, as two calls in a row would.
 * `display.repair{outcome=attempted}` is counted at the first failure: a repair is now owed; `repaired` and
 * `exhausted` say how it ended.
 *
 * The model reads one short line; the step's `content` (what a client that draws nothing else shows) is that line
 * and the complete fallback. Nothing the model wrote is logged: counters and log lines carry the id, kind, level,
 * revision, size and error code only.
 */

export const SHOW_TOOL = "Show";

/** What a call falls back to when the store cannot be read: revisions continue from this session's own. */
const EMPTY_HISTORY: DisplayHistory = { revisions: new Map(), toolUseIds: new Set() };

export interface ShowToolDeps {
  policy: DisplayPolicy;
  /** The session's record as it stands now (the store, after rewinds), seen from the Show call `toolUseId`. */
  history: (toolUseId?: string) => Promise<DisplayHistory>;
  logger: Logger;
  metrics: Metrics;
  /** Reads the workspace files a media Show names (display/media.ts). Absent: a media Show finds no file, so the agent
   *  passes it exactly when the policy offers a media kind. */
  probe?: MediaProbe;
}

/** The keys Show declares, read from the protocol's input before sanitising (which drops additionalProperties: false):
 *  a rule that reads arguments can judge a Show call, and a key outside them is undeclared (permission/engine.ts). */
const SHOW_DECLARED_ARGS = declaredArgsOf(zodToJsonSchema(showInputSchema, { $refStrategy: "none" }));

const DESCRIPTION =
  "Show the person one block beside your answer: kpis for 2 to 6 headline numbers, grid for rows they will scan or sort, chart for a trend or a comparison. " +
  "Write the answer's sentence first and do not repeat the block's table in prose. fallback.text is required: the conclusion and the key numbers. " +
  "Your instructions give each kind's smallest spec. Name sources in words. A refusal lists every fault: fix them all and Show again once with the same block_id.";

/** Object-typed arguments models hand over as JSON strings (E4): parsed once, each at most the input's byte limit; a
 *  fallback is text in its own right, so only an object-looking one is parsed. `spec.vl` too. What did not parse is
 *  remembered, so the refusal can say a string arrived and where its JSON breaks. */
const NESTED = ["spec", "notes", "placement", "sources"] as const;

interface Lenient {
  input: unknown;
  unparsed: Map<string, string>;
  /** Every argument that arrived as a JSON string, parsed or not. */
  strings: Set<string>;
}

function parseString(v: unknown, openers: RegExp): { ok: true; value: unknown } | { ok: false; error: string } | null {
  if (typeof v !== "string" || !openers.test(v) || v.length > DISPLAY_LIMITS.inputBytes) return null;
  // A string the reader cannot take (a stack overflow on a pathological nesting included) stays a string.
  try {
    const parsed = parseJsonLenient(v);
    return parsed.ok ? { ok: true, value: parsed.value } : { ok: false, error: parsed.error };
  } catch {
    return { ok: false, error: "it could not be read" };
  }
}

function lenientInput(raw: unknown): Lenient {
  const unparsed = new Map<string, string>();
  const strings = new Set<string>();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { input: raw, unparsed, strings };
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const take = (k: string, openers: RegExp) => {
    const r = parseString(out[k], openers);
    if (r) strings.add(k);
    if (r?.ok) out[k] = r.value;
    else if (r) unparsed.set(k, r.error);
  };
  for (const k of NESTED) take(k, /^\s*[[{]/);
  take("fallback", /^\s*\{/);
  const spec = out.spec;
  if (typeof spec === "object" && spec !== null && !Array.isArray(spec)) {
    const r = parseString((spec as Record<string, unknown>).vl, /^\s*\{/);
    if (r) strings.add("spec.vl");
    if (r?.ok) out.spec = { ...(spec as Record<string, unknown>), vl: r.value };
    else if (r) unparsed.set("spec.vl", r.error);
  }
  return { input: out, unparsed, strings };
}

/** The last line of every refusal and text-only outcome (run 2: two of three fallback answers still talked about "the
 *  display rejected the spec"). */
const ANSWER_LINE = "The person sees the text version: in your answer, do not mention the display, a rejection or a redraw.";

/** The first line of a refusal whose spec arrived as a string (run 2: Haiku's strings were all malformed). */
const SPEC_AS_OBJECT = "Send spec as a JSON object, not a string.";

function leadWith(r: ToolResult, line: string): ToolResult {
  if (typeof r.content === "string") return { ...r, content: `${line}\n${r.content}` };
  const [head, ...rest] = r.content;
  return head?.type === "text" ? { ...r, content: [{ ...head, text: `${line}\n${head.text}` }, ...rest] } : { ...r, content: [{ type: "text", text: line }, ...r.content] };
}

/** A fault at an argument that arrived as an unparsable JSON string says so. */
function explainUnparsed(e: DisplayError, unparsed: Map<string, string>): DisplayError {
  const why = e.path !== undefined ? unparsed.get(e.path) : undefined;
  if (why === undefined) return e;
  return { ...e, message: `${e.path} arrived as a string that is not valid JSON (${why}); send it as an object, not a string`, hint: "send the same content as a JSON object" };
}

type Outcome = { ok: true; show: ValidShow; provenance: Provenance } | { ok: false; error: DisplayError; errors?: DisplayError[]; omitted?: number; block_id?: string; fallback?: string };

/** Per-turn repair state and the revisions this session assigned but may not have written yet (calls in one
 *  message run concurrently). */
class ShowState {
  private run: string | undefined;
  private failures = new Map<string, number>();
  private lastFallback = new Map<string, string>();
  /** Blocks whose latest envelope this run is `repairing`, with that fallback (E3: settled at the run's end). */
  readonly repairing = new Map<string, string>();
  private shownThisTurn = new Set<string>();
  private readonly assigned = new Map<string, number>();

  turn(runId: string | undefined): void {
    if (runId === this.run) return;
    this.run = runId;
    this.failures = new Map();
    this.lastFallback = new Map();
    this.repairing.clear();
    this.shownThisTurn = new Set();
  }

  failuresOf(id: string): number {
    return this.failures.get(id) ?? 0;
  }

  fail(id: string, fallback: string | undefined): number {
    const n = this.failuresOf(id) + 1;
    this.failures.set(id, n);
    if (fallback) this.lastFallback.set(id, fallback);
    return n;
  }

  succeed(id: string): void {
    this.failures.delete(id);
    this.lastFallback.delete(id);
    this.repairing.delete(id);
  }

  /** The last valid fallback this turn's failed attempts at a block carried. */
  fallbackOf(id: string): string | undefined {
    return this.lastFallback.get(id);
  }

  revisionOf(id: string, history: DisplayHistory): number {
    return Math.max(history.revisions.get(id) ?? 0, this.assigned.get(id) ?? 0);
  }

  nextRevision(id: string, history: DisplayHistory): number {
    const r = this.revisionOf(id, history) + 1;
    this.assigned.set(id, r);
    this.shownThisTurn.add(id);
    return r;
  }

  isNewThisTurn(id: string): boolean {
    return !this.shownThisTurn.has(id);
  }

  blocksThisTurn(): number {
    return this.shownThisTurn.size;
  }
}

function sourceOf(show: ValidShow, ids: string[]): DisplaySource {
  return { by: "model", ...(ids.length ? { tool_use_ids: ids } : {}), ...(show.as_of ? { as_of: show.as_of } : {}) };
}

/** How a source the model named was taken: an id of this session (verified), a tool name called once since the
 *  person's last message (mapped, verified), words (unverified, kept as a label), or unusable (dropped: control
 *  characters, too long, empty; never echoed). */
type SourceState = "verified" | "mapped" | "unverified" | "dropped";

/** A label as a source note's text: what the protocol's note text allows. */
const LABEL = noteInputSchema.shape.text;

interface Provenance {
  ids: string[];
  notes: Note[];
  states: SourceState[];
  /** A hypotheses spec with each evidence item's ref resolved and `verified` set by the engine. */
  spec?: HypothesesSpec;
}

/**
 * Provenance is verified when it can be, never a gate (the first real-model run cited the command line: models do not
 * reliably know their tool call ids). Sources and notes' tool call refs are resolved against the calls that completed
 * without an error before this Show's message (DisplayHistory.verifiableIds); what does not resolve is shown
 * unverified or dropped, and the block is shown.
 */
function resolveProvenance(show: ValidShow, history: DisplayHistory, state: ShowState): Provenance {
  const recent = history.recentCalls ?? [];
  const callOf = (s: string): { id: string; state: "verified" | "mapped" } | null => {
    if (history.verifiableIds?.has(s)) return { id: s, state: "verified" };
    const hits = recent.filter((c) => c.name === s.trim());
    return hits.length === 1 ? { id: hits[0]!.id, state: "mapped" } : null;
  };
  const usable = (s: string) => LABEL.safeParse(s.trim()).success;
  const states: SourceState[] = [];
  const ids: string[] = [];
  const labels: string[] = [];
  for (const s of show.sources ?? []) {
    const call = callOf(s);
    if (call) {
      if (!ids.includes(call.id)) ids.push(call.id);
      states.push(call.state);
    } else if (usable(s)) {
      labels.push(s.trim());
      states.push("unverified");
    } else states.push("dropped");
  }
  const notes: Note[] = [];
  for (const n of show.notes ?? []) {
    const id = n.ref?.tool_use_id;
    const block = n.ref?.block_id;
    if (id === undefined) {
      const verified = block !== undefined ? state.revisionOf(block, history) > 0 : undefined;
      notes.push(verified === undefined ? n : { ...n, verified });
      continue;
    }
    const call = callOf(id);
    if (call) {
      states.push(call.state);
      notes.push({ ...n, ref: { ...n.ref, tool_use_id: call.id }, verified: true });
      continue;
    }
    states.push(usable(id) && id.length <= 128 ? "unverified" : "dropped");
    const { tool_use_id: _dropped, ...rest } = n.ref!;
    const { ref: _ref, ...note } = n;
    notes.push({ ...note, ...(Object.keys(rest).length ? { ref: rest } : {}), verified: false });
  }
  const taken = new Set(notes.map((n) => n.id));
  let next = 1;
  for (const text of labels) {
    if (notes.length >= DISPLAY_LIMITS.notes) {
      states[states.indexOf("unverified")] = "dropped";
      continue;
    }
    while (taken.has(`source-${next}`)) next++;
    taken.add(`source-${next}`);
    notes.push({ id: `source-${next}`, kind: "source", text, verified: false });
  }
  const spec = show.kind === "hypotheses" ? resolveEvidence(show.spec as HypothesesSpec, (id) => callOf(id), (block) => state.revisionOf(block, history) > 0, states) : undefined;
  return { ids, notes, states, ...(spec ? { spec } : {}) };
}

/** Evidence is verified as notes are: a tool call id of this session (kept as the call's own id), or a block shown in
 *  this session. An id that names no call is dropped from the ref, and the item shown unverified; an item with no
 *  ref is words, and claims nothing. Whatever `verified` the input carried is the engine's to write (the check refuses
 *  one from the model). */
function resolveEvidence(spec: HypothesesSpec, callOf: (id: string) => { id: string; state: "verified" | "mapped" } | null, shownBlock: (id: string) => boolean, states: SourceState[]): HypothesesSpec {
  const resolve = (e: Evidence): Evidence => {
    const { verified: _v, ...item } = e;
    if (!item.ref) return item;
    const call = item.ref.tool_use_id !== undefined ? callOf(item.ref.tool_use_id) : null;
    if (item.ref.tool_use_id !== undefined) states.push(call ? call.state : "unverified");
    const ref = { ...(item.ref.block_id !== undefined ? { block_id: item.ref.block_id } : {}), ...(call ? { tool_use_id: call.id } : {}) };
    const verified = Boolean(call) || (ref.block_id !== undefined && shownBlock(ref.block_id));
    const { ref: _given, ...words } = item;
    return Object.keys(ref).length ? { ...words, ref, verified } : { ...words, verified };
  };
  return { items: spec.items.map((it) => (it.evidence ? { ...it, evidence: it.evidence.map(resolve) } : it)) };
}

function displayError(code: DisplayError["code"], path: string, message: string, hint?: string): DisplayError {
  return { code, path, message, ...(hint ? { hint } : {}) };
}

/** Engine checks the protocol cannot make: the turn's block count, a block's revision count. They run whatever the
 *  input's own faults, so every fault is reported in the first refusal. */
function sessionFaults(blockId: string, history: DisplayHistory, state: ShowState): DisplayError[] {
  const faults: DisplayError[] = [];
  if (state.isNewThisTurn(blockId) && state.blocksThisTurn() >= DISPLAY_LIMITS.blocksPerTurn) {
    faults.push(displayError("TOO_MANY_BLOCKS", "block_id", `at most ${DISPLAY_LIMITS.blocksPerTurn} blocks a turn`, "replace a block you showed (same block_id) or say the rest in prose"));
  }
  if (state.revisionOf(blockId, history) >= DISPLAY_LIMITS.revisionsPerBlock) {
    faults.push(displayError("TOO_MANY_BLOCKS", "block_id", `${blockId} has ${DISPLAY_LIMITS.revisionsPerBlock} revisions`, "show it under a new block_id"));
  }
  return faults;
}

/** The input's check and the engine's, as one outcome. Provenance is resolved for a block that is shown, and never
 *  refuses. A block over a limit shows nothing at all (it would be one more block). */
function checkSession(check: ShowCheck, history: DisplayHistory, state: ShowState): Outcome {
  const id = check.ok ? check.show.block_id : check.block_id;
  const limits = id ? sessionFaults(id, history, state).slice(0, 1) : [];
  const replace = check.ok ? replacesFaults(check.show, history, state) : [];
  if (check.ok && !limits.length && !replace.length) return { ok: true, show: check.show, provenance: resolveProvenance(check.show, history, state) };
  const errors = [...(check.ok ? [] : check.errors), ...limits, ...replace];
  if (limits.length) return { ok: false, error: errors[0]!, errors };
  // a replaces that names no block is the model's to repair: the person sees the fallback meanwhile
  if (check.ok) return { ok: false, error: errors[0]!, errors, block_id: check.show.block_id, fallback: check.show.fallback };
  return check as Extract<ShowCheck, { ok: false }>;
}

/** W3-C (protocol display/replace.ts): `replaces` names an earlier block of this session, never the block itself. */
function replacesFaults(show: ValidShow, history: DisplayHistory, state: ShowState): DisplayError[] {
  const r = show.replaces;
  if (r === undefined) return [];
  if (r === show.block_id) return [displayError("VALIDATION_FAILED", "replaces", "replaces names this block itself", "to change a block, Show it again with its own block_id and leave replaces out")];
  if (state.revisionOf(r, history) === 0) return [displayError("VALIDATION_FAILED", "replaces", `${r} is not a block this session showed`, "give the block_id of a block already shown, or leave replaces out")];
  return [];
}

function blockEnvelope(show: ValidShow, provenance: Provenance, revision: number, replaces?: Replaces): BlockDisplay | MediaDisplay {
  return {
    v: 1,
    block_id: show.block_id,
    revision,
    op: "snapshot",
    // a file is only ever a download card
    level: show.kind === "file" ? "file" : "block",
    kind: show.kind,
    catalog: DISPLAY_CATALOG,
    spec: provenance.spec ?? show.spec,
    fallback: { text: show.fallback },
    source: sourceOf(show, provenance.ids),
    ...(show.title ? { title: show.title } : {}),
    ...(show.caption ? { caption: show.caption } : {}),
    ...(show.placement ? { placement: show.placement } : {}),
    ...(provenance.notes.length ? { notes: provenance.notes } : {}),
    ...(show.simulated ? { simulated: true } : {}),
    ...(replaces ? { replaces } : {}),
    status: "ok",
  } as BlockDisplay | MediaDisplay;
}

/** What Show answers: `model` is what the model reads, `shown` the step's display string (the line and the fallback). */
function result(o: { model: string; shown: string; display?: DisplayEnvelope[]; outcome: "shown" | "refused" }): ToolResult {
  return {
    content: [{ type: "text", text: o.model }],
    ...(o.outcome === "refused" ? { isError: true } : {}),
    meta: { displayText: o.shown, ...(o.display ? { display: o.display } : {}) },
  };
}

/** The final text of a block whose repair failed and none of whose attempts carried a valid fallback. */
const COULD_NOT_SHOW = "This block could not be shown; the answer is in the conversation.";

/** Show, and what the session asks of it at a run's end. */
export interface ShowTool extends Tool<unknown> {
  /** The final envelopes for blocks this run left `repairing`; the state is cleared. */
  settle(): TextDisplay[];
}

export function createShowTool(deps: ShowToolDeps): ShowTool {
  const { policy, logger: log, metrics } = deps;
  const state = new ShowState();

  function shown(show: ValidShow, provenance: Provenance, history: DisplayHistory): ToolResult {
    const repaired = state.failuresOf(show.block_id) > 0;
    state.succeed(show.block_id);
    if (repaired) metrics.increment("display.repair", 1, { outcome: "repaired" });
    // the replaced block's newest revision, read before this block takes a revision of its own
    const replaces = show.replaces ? { block_id: show.replaces, revision: state.revisionOf(show.replaces, history) } : undefined;
    const revision = state.nextRevision(show.block_id, history);
    const envelope =
      show.kind === "app" && policy.apps
        ? modelAppEnvelope({ blockId: show.block_id, revision, spec: show.spec as AppShowSpec, fallback: show.fallback, source: sourceOf(show, provenance.ids), ...(show.title ? { title: show.title } : {}), ...(show.caption ? { caption: show.caption } : {}), policy: policy.apps })
        : blockEnvelope(show, provenance, revision, replaces);
    const level = envelope.level;
    for (const st of provenance.states) metrics.increment("display.sources", 1, { state: st });
    const unknown = provenance.states.filter((st) => st === "unverified" || st === "dropped").length;
    if (unknown) metrics.increment("display.notices", 1, { code: "SOURCE_UNKNOWN" });
    const bytes = Buffer.byteLength(JSON.stringify(envelope));
    metrics.increment("display.emitted", 1, { level, kind: show.kind, source: "model" });
    metrics.histogram("display.bytes", bytes, { level, kind: show.kind });
    log.info("display shown", { block_id: show.block_id, kind: show.kind, level, revision, bytes });
    const where = `${show.placement?.surface === "canvas" ? "on the canvas" : "in the thread"}${replaces ? `, in place of ${replaces.block_id}` : ""}`;
    const notice = unknown
      ? `\nSOURCE_UNKNOWN (a notice, not an error): ${unknown === 1 ? "1 source is not a tool call" : `${unknown} sources are not tool calls`} of this session, so ${unknown === 1 ? "it is" : "they are"} shown as unverified.`
      : "";
    const normalised = (show.notices ?? []).map((n) => `\nNote: ${n}.`).join("");
    return result({ model: `Shown ${show.block_id} r${revision} (${show.kind}) ${where}.${notice}${normalised}`, shown: `[shown ${show.block_id} r${revision} · ${show.kind}]\n${show.fallback}`, display: [envelope], outcome: "shown" });
  }

  /** One text envelope for a block, counted. */
  function textEnvelope(id: string, text: string, status: TextDisplay["status"], history: DisplayHistory): TextDisplay {
    metrics.increment("display.fallback_shown", 1, { reason: "validation" });
    metrics.increment("display.emitted", 1, { level: "text", kind: "none", source: "model" });
    return { v: 1, block_id: id, revision: state.nextRevision(id, history), op: "snapshot", level: "text", fallback: { text }, source: { by: "model" }, status };
  }

  function refused(o: Extract<Outcome, { ok: false }>, kind: string, history: DisplayHistory): ToolResult {
    const { error } = o;
    const faults = o.errors?.length ? o.errors : [error];
    // counters count the primary code only, one per refused call
    metrics.increment("display.validation_errors", 1, { code: error.code, kind });
    const list = faultList(faults, o.omitted ?? 0);
    if (!o.block_id) {
      log.warn("display refused", { code: error.code, kind, attempt: 1, faults: faults.length + (o.omitted ?? 0), fallback_shown: false });
      return { content: `${JSON.stringify({ error: error.code, ...withoutCode(error), attempt: 1, ...faultFields(faults, o.omitted) })}\n${list}Nothing was shown.\n${ANSWER_LINE}`, isError: true };
    }
    const id = o.block_id;
    const attempt = state.fail(id, o.fallback);
    if (attempt >= 2) return exhausted(id, error, kind, attempt, o.fallback, history, faults, o.omitted);
    metrics.increment("display.repair", 1, { outcome: "attempted" });
    log.warn("display refused", { code: error.code, block_id: id, kind, attempt, faults: faults.length + (o.omitted ?? 0), fallback_shown: o.fallback !== undefined });
    const body = JSON.stringify({ error: error.code, block_id: id, ...withoutCode(error), attempt, ...faultFields(faults, o.omitted) });
    const fix = faults.length > 1 ? "Fix them all" : "Fix this";
    if (!o.fallback) return { content: `${body}\n${list}Nothing was shown. ${fix} and call Show again with block_id "${id}"; it is the one repair this block gets this turn.\n${ANSWER_LINE}`, isError: true };
    const envelope = textEnvelope(id, o.fallback, "repairing", history);
    state.repairing.set(id, o.fallback);
    return result({
      model: `${body}\n${list}The person sees your fallback meanwhile. ${fix} and call Show again with block_id "${id}"; it is the one repair this block gets this turn.\n${ANSWER_LINE}`,
      shown: `[display ${id} r${envelope.revision} · repairing]\n${o.fallback}`,
      display: [envelope],
      outcome: "refused",
    });
  }

  /** The repair failed: the block ends `fallback_only` on this attempt's fallback, else the last valid one this turn,
   *  else a plain sentence, so no block is left `repairing` by a model that gave up. */
  function exhausted(id: string, cause: DisplayError, kind: string, attempt: number, fallback: string | undefined, history: DisplayHistory, faults: DisplayError[], omitted?: number): ToolResult {
    metrics.increment("display.repair", 1, { outcome: "exhausted" });
    const last = fallback ?? state.fallbackOf(id);
    state.repairing.delete(id);
    const envelope = textEnvelope(id, last ?? COULD_NOT_SHOW, "fallback_only", history);
    log.warn("display refused", { code: cause.code, block_id: id, kind, attempt, fallback_shown: true, final: true });
    const sees = fallback ? "your fallback" : last ? "your last valid fallback" : `a note that ${id} could not be shown`;
    return result({
      model: `${JSON.stringify({ error: "RETRY_EXHAUSTED", block_id: id, cause, attempt, ...faultFields(faults, omitted) })}\n${faultList(faults, omitted ?? 0)}The repair failed, so the person sees ${sees}. Do not call Show for ${id} again this turn; say what it would have shown in your reply.\n${ANSWER_LINE}`,
      shown: `[display ${id} r${envelope.revision} · fallback only]\n${envelope.fallback.text}`,
      display: [envelope],
      outcome: "refused",
    });
  }

  /** E3: at the run's end, every block still `repairing` (the model never retried) becomes `fallback_only`. */
  function settle(): TextDisplay[] {
    const out: TextDisplay[] = [];
    for (const [id, text] of state.repairing) {
      metrics.increment("display.repair", 1, { outcome: "abandoned" });
      out.push(textEnvelope(id, text, "fallback_only", EMPTY_HISTORY));
      log.info("display settled at run end", { block_id: id, status: "fallback_only" });
    }
    state.repairing.clear();
    return out;
  }

  const tool = defineTool<unknown>({
    name: SHOW_TOOL,
    hands: "pure",
    description: DESCRIPTION,
    readOnly: true,
    schema: z.unknown(),
    async call(raw: unknown, ctx: ToolContext): Promise<ToolResult> {
      state.turn(ctx.runId);
      const { input, unparsed, strings } = lenientInput(raw);
      const id = typeof (input as { block_id?: unknown })?.block_id === "string" ? (input as { block_id: string }).block_id : undefined;
      const kind = kindLabel((input as { kind?: unknown })?.kind);
      if (id && state.failuresOf(id) >= 2) {
        metrics.increment("display.validation_errors", 1, { code: "RETRY_EXHAUSTED", kind });
        log.warn("display refused", { code: "RETRY_EXHAUSTED", block_id: id, kind, attempt: state.failuresOf(id) + 1, fallback_shown: false });
        return { content: `${JSON.stringify({ error: "RETRY_EXHAUSTED", block_id: id })}\n${id} failed twice this turn; the person sees its fallback. Do not call Show for it again this turn.\n${ANSWER_LINE}`, isError: true };
      }
      // checkShowInput never throws (a validator bug is its VALIDATION_INTERNAL); the store read and the session
      // checks may, and become the same typed refusal, so the fallback is shown and the attempt counted.
      // a media spec's files are probed first (the protocol's check never touches disk); at most as many as a set takes,
      // whatever the input lists (the check refuses a longer list)
      const kindName = (input as { kind?: unknown })?.kind;
      const media =
        typeof kindName === "string" && isMediaKind(kindName) && policy.kinds.has(kindName) && deps.probe
          ? await deps.probe.probe(
              mediaPaths(kindName, (input as { spec?: unknown }).spec)
                .slice(0, DISPLAY_LIMITS.media.setImages + 1)
                // a video's second path is its poster, an image
                .map((path, i) => ({ path, maxBytes: kindName === "video" && i === 1 ? DISPLAY_LIMITS.media.posterBytes : mediaByteCap(kindName) })),
              ctx,
            )
          : undefined;
      const check = checkShowInput(input, {
        kinds: policy.kinds,
        marks: policy.marks,
        ...(media ? { media } : {}),
        ...(policy.formats ? { formats: policy.formats } : {}),
        apps: policy.apps?.model.allowed === true,
        appsWhy: modelAppsWhy(policy.apps),
      });
      let history = EMPTY_HISTORY;
      let outcome: Outcome;
      try {
        history = await deps.history(ctx.toolUseId);
        outcome = checkSession(check, history, state);
      } catch (e) {
        log.error("display check failed unexpectedly", { error: e instanceof Error ? e.name : typeof e, kind });
        const known = check.ok ? { block_id: check.show.block_id, fallback: check.show.fallback } : { block_id: check.block_id, fallback: check.fallback };
        outcome = { ok: false, error: asDisplayError(e), ...known };
      }
      if (!outcome.ok && unparsed.size) {
        const errors = (outcome.errors ?? [outcome.error]).map((e) => explainUnparsed(e, unparsed));
        outcome = { ...outcome, error: errors[0]!, errors };
      }
      if (outcome.ok) return shown(outcome.show, outcome.provenance, history);
      const r = refused(outcome, kind, history);
      const atSpec = (outcome.errors ?? [outcome.error]).some((e) => e.path === "spec" || e.path?.startsWith("spec.") === true);
      return (strings.has("spec") || strings.has("spec.vl")) && atSpec ? leadWith(r, SPEC_AS_OBJECT) : r;
    },
  });
  const jsonSchema = showJsonSchemaFor(policy.kinds);
  return { ...tool, jsonSchema: policy.apps?.model.allowed ? withAppMembers(jsonSchema) : jsonSchema, ...(SHOW_DECLARED_ARGS ? { declaredArgs: SHOW_DECLARED_ARGS } : {}), settle };
}

/** A metric label from the model's kind: a catalog or host kind as it is, anything else one bucket (low cardinality,
 *  and nothing the model wrote reaches a label). */
function kindLabel(kind: unknown): string {
  if (typeof kind !== "string") return "none";
  return isBlockKind(kind) || HOST_OWNED_KINDS.has(kind) || kind === "app" ? kind : "other";
}

/** Every fault of a refusal, for the model's JSON line: listed only when there is more than one. */
function faultFields(faults: DisplayError[], omitted?: number): { faults?: DisplayError[]; more?: number } {
  return faults.length > 1 || omitted ? { faults, ...(omitted ? { more: omitted } : {}) } : {};
}

/** The faults as plain lines, so one repair can fix them all; empty for a single fault (the JSON line says it). */
function faultList(faults: DisplayError[], omitted: number): string {
  if (faults.length < 2 && !omitted) return "";
  const total = faults.length + omitted;
  const lines = faults.map((f) => `- ${f.code}${f.path ? ` at ${f.path}` : ""}: ${f.message}${f.hint ? ` (${f.hint})` : ""}`);
  return `${total} faults; fix all of them in this one repair:\n${lines.join("\n")}\n${omitted ? `(and ${omitted} more)\n` : ""}`;
}

function withoutCode(e: DisplayError): Omit<DisplayError, "code"> {
  const { code: _code, ...rest } = e;
  return rest;
}

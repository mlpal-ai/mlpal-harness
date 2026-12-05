import { CONTROL } from "./display/control.js";

/**
 * 0.37.0 (capability "criteria"): acceptance criteria, and the evidence that each one was met.
 *
 * A person states what "done" means when they start a run (`run.criteria`, short plain sentences), or picks a HOP's
 * defaults for a kind of task (`ui.criteria`, HopUiView). The engine puts them in the agent's context, and the agent
 * reports on each with the engine's `Criteria` tool: met (only with at least one piece of evidence the engine could
 * find in this session: a tool call, a block shown, a file a call touched), not met (with a note), or open again.
 * Only the person waives one (`run.waive`, on their own turn). The state after every change rides on the step's
 * `tool_result.criteria` (render-only, like `diff`) and is drawn as the host-owned display kind `criteria`; a client
 * that does not name that kind in `run.display.kinds` gets the block's text fallback instead.
 *
 * Everything here is light (no zod), so a client's first page can read and fold criteria without the validators.
 */

export const CRITERIA_LIMITS = {
  /** Criteria a run may carry. */
  items: 12,
  /** One criterion, in characters: a short plain sentence. */
  textChars: 200,
  /** Evidence one criterion keeps. */
  evidence: 8,
  /** One piece of evidence's words. */
  evidenceChars: 200,
  /** A `not_met` reason, or a person's waiver note. */
  noteChars: 300,
  /** A path an evidence ref names. */
  pathChars: 300,
  /** Kinds of task a HOP declares defaults for (`ui.criteria`). */
  tasks: 8,
  /** A kind of task's name. */
  taskChars: 60,
} as const;

/** A criterion's id: lowercase letters, digits, `-` and `_`, at most 32, chosen by whoever wrote the list. */
export const CRITERION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** The display block the engine draws criteria in: one per session, a new revision on every change. */
export const CRITERIA_BLOCK_ID = "criteria";

/** The engine's tool the agent reports with. */
export const CRITERIA_TOOL = "Criteria";

export const CRITERION_STATUSES = ["open", "met", "not_met", "waived"] as const;
export type CriterionStatus = (typeof CRITERION_STATUSES)[number];

/** One criterion as a person (or a HOP's defaults) writes it. */
export interface CriterionInput {
  id: string;
  text: string;
}

/** A person's waiver of one criterion (`run.waive`): the agent stops working toward it. */
export interface CriterionWaiver {
  id: string;
  note?: string;
}

/** What a piece of evidence points at, all of it already in the session: a tool call by its id, a block shown by its
 *  id, or a file a call of this session read or wrote (resolved to that call). Same shape as a display note's ref. */
export interface CriterionRef {
  tool_use_id?: string;
  block_id?: string;
  path?: string;
}

export interface CriterionEvidence {
  /** What it shows, in a few words ("p99 342 ms from 14:21 to 14:26"). */
  text: string;
  ref: CriterionRef;
  /** The engine's: true when the ref names a call that completed without an error, or a block, of this session. */
  verified?: boolean;
}

export interface CriterionState {
  id: string;
  text: string;
  status: CriterionStatus;
  /** `met`: at least one verified piece. */
  evidence?: CriterionEvidence[];
  /** `not_met`: why; `waived`: the person's note, when they wrote one. */
  note?: string;
  /** Who set the status: the agent (met, not met, open) or the person (waived). Absent while open from the start. */
  by?: "agent" | "person";
  /** When the status was set (ISO 8601, engine clock). */
  at?: string;
}

/** The `criteria` block's spec and `tool_result.criteria`: every criterion of the session, in the person's order. */
export interface CriteriaSpec {
  items: CriterionState[];
  /** The criterion the agent says it is working toward now: an approval asked meanwhile names it
   *  (`permission_request.criterion`). */
  working_on?: string;
}

/** A session's criteria as counts, on its record and its `SessionSummary` (an inbox row's "1 not met"). Open is
 *  `total - met - not_met - waived`. */
export interface CriteriaCounts {
  total: number;
  met: number;
  not_met: number;
  waived: number;
}

/** The criterion an action serves, on an approval card (`permission_request.criterion`). */
export interface CriterionServed {
  id: string;
  text: string;
}

/** 0.37.0: why a run's criteria or waivers were refused (`error.code`; nothing runs). */
export type CriteriaRefusal = "criteria_invalid";

const LINE_BREAK = /[\r\n\t]/;
const chars = (s: string) => [...s].length;

/** A person-readable line: trimmed, non-empty, at most `max` characters, no control or invisible character, one line. */
function line(v: unknown, max: number, what: string): string | { error: string } {
  if (typeof v !== "string") return { error: `${what} is text` };
  const s = v.trim();
  if (!s) return { error: `${what} is empty` };
  if (chars(s) > max) return { error: `${what} is at most ${max} characters` };
  if (CONTROL.test(s) || LINE_BREAK.test(s)) return { error: `${what} has a control or invisible character, or a line break` };
  return s;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

export type CriteriaParse<T> = { ok: true; value: T } | { ok: false; error: string };

/** `run.criteria` (and a HOP's `ui.criteria[].items`) at the boundary: 0 to 12 criteria, ids unique, each text one
 *  plain sentence of at most 200 characters (trimmed). An empty list clears the session's criteria. */
export function parseRunCriteria(x: unknown): CriteriaParse<CriterionInput[]> {
  if (!Array.isArray(x)) return { ok: false, error: "criteria is a list of {id, text}" };
  if (x.length > CRITERIA_LIMITS.items) return { ok: false, error: `at most ${CRITERIA_LIMITS.items} criteria` };
  const seen = new Set<string>();
  const out: CriterionInput[] = [];
  for (const [i, c] of x.entries()) {
    if (!isObj(c)) return { ok: false, error: `criteria[${i}] is {id, text}` };
    for (const k of Object.keys(c)) if (k !== "id" && k !== "text") return { ok: false, error: `criteria[${i}] has an unknown field ${k.slice(0, 40)}` };
    if (typeof c.id !== "string" || !CRITERION_ID.test(c.id)) return { ok: false, error: `criteria[${i}].id is lowercase letters, digits, - and _, at most 32` };
    if (seen.has(c.id)) return { ok: false, error: `criteria id ${c.id} is used twice` };
    seen.add(c.id);
    const text = line(c.text, CRITERIA_LIMITS.textChars, `criteria[${i}].text`);
    if (typeof text !== "string") return { ok: false, error: text.error };
    out.push({ id: c.id, text });
  }
  return { ok: true, value: out };
}

/** `run.waive` at the boundary: ids unique, at most 12, each with an optional one-line note. Whether each names a
 *  criterion of the session is the engine's to check (an unknown id is dropped and counted, never the run). */
export function parseCriteriaWaivers(x: unknown): CriteriaParse<CriterionWaiver[]> {
  if (!Array.isArray(x)) return { ok: false, error: "waive is a list of {id, note?}" };
  if (x.length > CRITERIA_LIMITS.items) return { ok: false, error: `at most ${CRITERIA_LIMITS.items} waivers` };
  const seen = new Set<string>();
  const out: CriterionWaiver[] = [];
  for (const [i, w] of x.entries()) {
    if (!isObj(w)) return { ok: false, error: `waive[${i}] is {id, note?}` };
    for (const k of Object.keys(w)) if (k !== "id" && k !== "note") return { ok: false, error: `waive[${i}] has an unknown field ${k.slice(0, 40)}` };
    if (typeof w.id !== "string" || !CRITERION_ID.test(w.id)) return { ok: false, error: `waive[${i}].id is a criterion id` };
    if (seen.has(w.id)) return { ok: false, error: `waive names ${w.id} twice` };
    seen.add(w.id);
    if (w.note === undefined) {
      out.push({ id: w.id });
      continue;
    }
    const note = line(w.note, CRITERIA_LIMITS.noteChars, `waive[${i}].note`);
    if (typeof note !== "string") return { ok: false, error: note.error };
    out.push({ id: w.id, note });
  }
  return { ok: true, value: out };
}

const STATUSES: ReadonlySet<string> = new Set(CRITERION_STATUSES);
const shortString = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max && !CONTROL.test(v);

function readRef(v: unknown): CriterionRef | null {
  if (!isObj(v)) return null;
  const ref: CriterionRef = {};
  if (v.tool_use_id !== undefined) {
    if (!shortString(v.tool_use_id, 128)) return null;
    ref.tool_use_id = v.tool_use_id as string;
  }
  if (v.block_id !== undefined) {
    if (!shortString(v.block_id, 40)) return null;
    ref.block_id = v.block_id as string;
  }
  if (v.path !== undefined) {
    if (!shortString(v.path, CRITERIA_LIMITS.pathChars)) return null;
    ref.path = v.path as string;
  }
  return Object.keys(ref).length ? ref : null;
}

/**
 * A `criteria` spec (an envelope's, a `tool_result.criteria`) as a client reads it, or null when it is not one: the
 * structural check a client runs before drawing, with no validator bundle. Unknown fields are dropped; a malformed
 * evidence item is dropped alone.
 */
export function readCriteriaSpec(x: unknown): CriteriaSpec | null {
  if (!isObj(x) || !Array.isArray(x.items) || x.items.length > CRITERIA_LIMITS.items) return null;
  const items: CriterionState[] = [];
  const ids = new Set<string>();
  for (const it of x.items) {
    if (!isObj(it) || typeof it.id !== "string" || !CRITERION_ID.test(it.id) || ids.has(it.id)) return null;
    if (!shortString(it.text, CRITERIA_LIMITS.textChars * 2) || typeof it.status !== "string" || !STATUSES.has(it.status)) return null;
    ids.add(it.id);
    const state: CriterionState = { id: it.id, text: it.text as string, status: it.status as CriterionStatus };
    if (Array.isArray(it.evidence)) {
      const evidence = it.evidence.slice(0, CRITERIA_LIMITS.evidence).flatMap((e): CriterionEvidence[] => {
        if (!isObj(e) || !shortString(e.text, CRITERIA_LIMITS.evidenceChars * 2)) return [];
        const ref = readRef(e.ref);
        return ref ? [{ text: e.text as string, ref, ...(typeof e.verified === "boolean" ? { verified: e.verified } : {}) }] : [];
      });
      if (evidence.length) state.evidence = evidence;
    }
    if (shortString(it.note, CRITERIA_LIMITS.noteChars * 2)) state.note = it.note as string;
    if (it.by === "agent" || it.by === "person") state.by = it.by;
    if (typeof it.at === "string" && it.at.length <= 40) state.at = it.at;
    items.push(state);
  }
  const spec: CriteriaSpec = { items };
  if (typeof x.working_on === "string" && ids.has(x.working_on)) spec.working_on = x.working_on;
  return spec;
}

export function criteriaCounts(spec: CriteriaSpec): CriteriaCounts {
  const n = (s: CriterionStatus) => spec.items.filter((i) => i.status === s).length;
  return { total: spec.items.length, met: n("met"), not_met: n("not_met"), waived: n("waived") };
}

/** The open criteria of a count: what is neither met, not met nor waived. */
export function criteriaOpen(c: CriteriaCounts): number {
  return Math.max(0, c.total - c.met - c.not_met - c.waived);
}

/** Whether a set of counts is complete: every criterion met or waived. */
export function criteriaDone(c: CriteriaCounts): boolean {
  return c.total > 0 && c.met + c.waived === c.total;
}

const MARK: Record<CriterionStatus, string> = { open: "[ ]", met: "[x]", not_met: "[!]", waived: "[~]" };
const WORD: Record<CriterionStatus, string> = { open: "open", met: "met", not_met: "not met", waived: "waived" };

/** The block's text version: one line per criterion with its status, its evidence and note. Plain words: the fallback
 *  is stored neutralised by the engine like any other (no HTML, no links). */
export function criteriaFallback(spec: CriteriaSpec): string {
  const c = criteriaCounts(spec);
  const head = `Done when: ${c.met} of ${c.total} met${c.not_met ? `, ${c.not_met} not met` : ""}${c.waived ? `, ${c.waived} waived` : ""}.`;
  const rows = spec.items.map((i) => {
    const ev = i.evidence?.length ? ` Evidence: ${i.evidence.map((e) => e.text).join("; ")}.` : "";
    const note = i.note ? ` ${i.status === "waived" ? "Waived" : "Why"}: ${i.note}` : "";
    return `- ${MARK[i.status]} ${i.text} (${WORD[i.status]}).${ev}${note}`;
  });
  return [head, "", ...rows].join("\n");
}

/** One stored event as the fold reads it: a person's turn (`user.criteria`, `user.waived`), or a step's
 *  `tool_result.criteria`. Anything else is skipped. */
type Payload = Record<string, unknown>;

/**
 * A session's criteria from its record, oldest event first (pass the effective entries, after rewinds): what the
 * engine checks a `Criteria` call against and what a client's header and rows count. A person's `criteria` replaces
 * the list (a criterion kept with the same id and text keeps its state); a waiver is the person's and stands (no later
 * step changes a waived criterion); a step's `criteria` is the whole state after it. Null: no criteria.
 */
export function foldCriteria(payloads: Iterable<unknown>): CriteriaSpec | null {
  let spec: CriteriaSpec | null = null;
  for (const raw of payloads) {
    if (!isObj(raw)) continue;
    const p = raw as Payload;
    if (p.type === "user") {
      const set = Array.isArray(p.criteria) ? parseRunCriteria(p.criteria) : null;
      if (set?.ok) {
        const prev = new Map<string, CriterionState>((spec?.items ?? []).map((i): [string, CriterionState] => [i.id, i]));
        spec = set.value.length
          ? {
              items: set.value.map((c): CriterionState => {
                const kept: CriterionState | undefined = prev.get(c.id);
                return kept && kept.text === c.text ? kept : { id: c.id, text: c.text, status: "open" as const };
              }),
            }
          : null;
      }
      const waive = Array.isArray(p.waived) ? parseCriteriaWaivers(p.waived) : null;
      if (spec && waive?.ok && waive.value.length) {
        const at = typeof p.ts === "string" ? p.ts : undefined;
        const by = new Map(waive.value.map((w) => [w.id, w]));
        spec = {
          ...spec,
          items: spec.items.map((i) => {
            const w = by.get(i.id);
            if (!w) return i;
            const { note: _note, at: _at, ...rest } = i;
            return { ...rest, status: "waived" as const, by: "person" as const, ...(w.note ? { note: w.note } : {}), ...(at ? { at } : {}) };
          }),
        };
        if (spec.working_on && by.has(spec.working_on)) delete spec.working_on;
      }
    } else if (p.type === "tool_result" && spec) {
      const next = readCriteriaSpec(p.criteria);
      if (!next) continue;
      const mine = new Map(next.items.map((i) => [i.id, i]));
      spec = {
        items: spec.items.map((i) => {
          const s = mine.get(i.id);
          // the person's waiver stands, and a step never speaks for a criterion the person has since rewritten
          return !s || i.status === "waived" || s.text !== i.text ? i : s;
        }),
        ...(next.working_on && spec.items.some((i) => i.id === next.working_on && i.status !== "waived") ? { working_on: next.working_on } : {}),
      };
    }
  }
  return spec;
}

import { USD_PER_CU } from "./usage.js";

/**
 * 0.37.0 (capability "briefs"): a run's brief, its goal and the limits the engine holds the session to from then on.
 * Additive: a client that sends no brief runs as before, and one that reads no `budget` frame sees a paused run as a
 * run that ended `budget_paused`.
 *
 * - Spend is counted in compute units from the session's per-call ledger (the same one `session_usage` reads); a
 *   dollar limit is the same limit at USD_PER_CU, `spendShownAs` only says how the person gave it.
 * - Minutes are working time: the time a run of the session works, not the time it sits idle between runs or paused.
 * - Turns are the main loop's model calls.
 * - The engine checks before every model call. At BUDGET_NEAR of any limit the budget is `near`; at a whole limit
 *   the run stops before the call, ends `budget_paused` with its work kept, and the budget is `paused` until the
 *   person answers `budget_response`: `continue` raises each reached limit (by `offer`, or by what the answer adds)
 *   and the run goes on; `stop` leaves it `stopped`. A run on a `paused` or `stopped` budget that still has a limit
 *   reached pauses again before its first call: the engine never starts a call past a limit.
 * - A run with a new brief replaces the session's brief and counts from zero.
 */

export interface BriefLimits {
  /** Spend, compute units (1 CU = USD_PER_CU dollars). */
  computeUnits?: number;
  /** Working time, minutes. */
  minutes?: number;
  /** Model turns of the main loop. */
  turns?: number;
}

export type BriefLimit = keyof BriefLimits;

export const BRIEF_LIMITS: readonly BriefLimit[] = ["computeUnits", "minutes", "turns"];

export interface RunBrief {
  /** What the run is for, in the person's words. Absent: the run's prompt, cut to BRIEF_GOAL_MAX characters. */
  goal?: string;
  /** At least one limit. */
  limits: BriefLimits;
  /** How the person gave the spend limit, so a client shows it back the same way. Absent: "usd". */
  spendShownAs?: "usd" | "cu";
}

/** `within`: under BUDGET_NEAR of every limit. `near`: at or past it on one. `paused`: a limit was reached and the run
 *  waits for the person. `stopped`: the person chose to stop at the limit. */
export type BudgetState = "within" | "near" | "paused" | "stopped";

export interface BudgetSpent {
  computeUnits: number;
  minutes: number;
  turns: number;
  /** False while no call of the brief has been metered by the gateway: a spend limit is then not yet enforceable. */
  metered: boolean;
}

/** A session's budget as the engine holds it. */
export interface BudgetView {
  goal: string;
  limits: BriefLimits;
  spendShownAs?: "usd" | "cu";
  spent: BudgetSpent;
  /** Each limit's use, spent / limit. Over 1 only by the call that was in flight when the limit was reached. */
  used: Partial<Record<BriefLimit, number>>;
  state: BudgetState;
  /** `paused` and `stopped`: the limits reached. */
  reached?: BriefLimit[];
  /** `paused`: what `continue` adds when the answer names nothing. */
  offer?: BriefLimits;
  /** When the brief was given and when this view was taken (ISO 8601). */
  setAt: string;
  updatedAt: string;
}

/** Client → server: the person's answer to a paused budget. `add` overrides the offer per limit (each > 0). */
export interface BudgetResponseMessage {
  type: "budget_response";
  requestId: string;
  sessionId: string;
  decision: "continue" | "stop";
  add?: BriefLimits;
}

/** Server → client: the session's budget after it changed (a run started under it, a call, near, paused, raised,
 *  stopped), to the connections watching the session; with `requestId` it answers a `budget_response`. */
export interface BudgetFrame {
  type: "budget";
  sessionId: string;
  requestId?: string;
  budget: BudgetView;
}

/** `brief_invalid`: a run's brief or an answer's `add` that is not well formed (nothing ran). `budget_not_paused`: a
 *  budget_response for a session whose budget is not paused, or that has none (nothing changed). */
export type BriefErrorCode = "brief_invalid" | "budget_not_paused";

export const BUDGET_NEAR = 0.8;
export const BRIEF_GOAL_MAX = 500;
/** Upper bounds a brief is checked against: a typo of three extra zeros is refused, not enforced. */
export const BRIEF_MAX: Required<BriefLimits> = { computeUnits: 10_000, minutes: 7 * 24 * 60, turns: 10_000 };

/** A brief's faults, empty when it is well formed: at least one limit, each a finite number above 0 and within
 *  BRIEF_MAX (turns whole), a goal that is a string. Nothing else is read. */
export function briefFaults(brief: unknown): string[] {
  if (typeof brief !== "object" || brief === null || Array.isArray(brief)) return ["brief must be an object"];
  const b = brief as Record<string, unknown>;
  const faults = limitFaults(b.limits, "limits");
  if (b.goal !== undefined && typeof b.goal !== "string") faults.push("goal must be a string");
  if (b.spendShownAs !== undefined && b.spendShownAs !== "usd" && b.spendShownAs !== "cu") faults.push('spendShownAs must be "usd" or "cu"');
  return faults;
}

/** The faults of a set of limits (a brief's, or what an answer adds); `at` names the field. */
export function limitFaults(limits: unknown, at: string): string[] {
  if (typeof limits !== "object" || limits === null || Array.isArray(limits)) return [`${at} must be an object`];
  const l = limits as Record<string, unknown>;
  const faults: string[] = [];
  for (const k of Object.keys(l)) if (!BRIEF_LIMITS.includes(k as BriefLimit)) faults.push(`${at}.${k} is not a limit`);
  let any = false;
  for (const k of BRIEF_LIMITS) {
    const v = l[k];
    if (v === undefined) continue;
    any = true;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) faults.push(`${at}.${k} must be a number above 0`);
    else if (v > BRIEF_MAX[k]) faults.push(`${at}.${k} must be at most ${BRIEF_MAX[k]}`);
    else if (k === "turns" && !Number.isInteger(v)) faults.push(`${at}.turns must be a whole number`);
  }
  if (!any) faults.push(`${at} must name at least one limit`);
  return faults;
}

/** Each limit's use, spent / limit, for the limits set. */
export function budgetUse(limits: BriefLimits, spent: BudgetSpent): Partial<Record<BriefLimit, number>> {
  const used: Partial<Record<BriefLimit, number>> = {};
  for (const k of BRIEF_LIMITS) {
    const limit = limits[k];
    if (limit !== undefined) used[k] = spent[k] / limit;
  }
  return used;
}

/** The limits at or past their whole. A spend limit counts only once a call was metered. */
export function reachedLimits(limits: BriefLimits, spent: BudgetSpent): BriefLimit[] {
  const used = budgetUse(limits, spent);
  return BRIEF_LIMITS.filter((k) => (used[k] ?? 0) >= 1 && (k !== "computeUnits" || spent.metered));
}

/** The highest use over the limits set (0 when none is), what a one-bar meter draws. */
export function budgetFraction(view: Pick<BudgetView, "used">): number {
  return Math.max(0, ...Object.values(view.used).filter((v): v is number => typeof v === "number"));
}

/** `within` or `near` from the use alone (the engine's state for a budget that is neither paused nor stopped). */
export function budgetState(limits: BriefLimits, spent: BudgetSpent): "within" | "near" {
  const used = budgetUse(limits, spent);
  return BRIEF_LIMITS.some((k) => (used[k] ?? 0) >= BUDGET_NEAR && (k !== "computeUnits" || spent.metered)) ? "near" : "within";
}

/** What `continue` adds by default: half of each reached limit's original, rounded up to a figure a person reads
 *  (spend to 2 significant digits, minutes and turns whole), and never less than what is already over the limit. */
export function budgetOffer(limits: BriefLimits, spent: BudgetSpent, reached: readonly BriefLimit[]): BriefLimits {
  const offer: BriefLimits = {};
  for (const k of reached) {
    const limit = limits[k];
    if (limit === undefined) continue;
    const over = Math.max(0, spent[k] - limit);
    offer[k] = k === "computeUnits" ? roundUp2(Math.max(limit / 2, over * 1.5)) : Math.max(1, Math.ceil(Math.max(limit / 2, over * 1.5)));
  }
  return offer;
}

function roundUp2(v: number): number {
  if (v <= 0) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(v)) - 1);
  return Math.ceil(v / p - 1e-9) * p;
}

/** A limit's amount in words: "$12.50", "1.25 CU", "45 min", "1 h 30 min", "30 turns". */
export function limitWords(k: BriefLimit, v: number, spendShownAs: "usd" | "cu" = "usd"): string {
  if (k === "computeUnits") return spendShownAs === "usd" ? `$${(v * USD_PER_CU).toFixed(2)}` : `${trimNumber(v)} CU`;
  if (k === "minutes") {
    const m = Math.round(v);
    return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${Math.max(0, m)} min`;
  }
  return `${Math.round(v)} ${Math.round(v) === 1 ? "turn" : "turns"}`;
}

function trimNumber(v: number): string {
  return v >= 100 ? String(Math.round(v)) : String(Number(v.toFixed(2)));
}

/** "+$5.00 and +15 min": what an offer (or an answer's `add`) raises, in words. */
export function offerWords(offer: BriefLimits, spendShownAs?: "usd" | "cu"): string {
  const parts = BRIEF_LIMITS.filter((k) => offer[k] !== undefined).map((k) => `+${limitWords(k, offer[k]!, spendShownAs)}`);
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** "Budget reached: $10.20 of $10.00": the reason a paused run's result carries, naming the reached limits. */
export function budgetReason(limits: BriefLimits, spent: BudgetSpent, reached: readonly BriefLimit[], spendShownAs?: "usd" | "cu"): string {
  const parts = reached.map((k) => `${limitWords(k, spent[k], spendShownAs)} of ${limitWords(k, limits[k] ?? 0, spendShownAs)}`);
  return `Budget reached: ${parts.join(", ")}`;
}

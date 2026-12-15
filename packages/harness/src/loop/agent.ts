import { stripAbuseMarker } from "./abuse-marker";
import {
  addUsage,
  type AskAnswered,
  type AskWhy,
  type AssistantEvent,
  type Author,
  type ModelFallbackEvent,
  type ModelFamilyChange,
  type ContentBlock,
  criteriaCounts,
  type CriteriaCounts,
  type CriterionInput,
  type CriterionServed,
  type CriterionWaiver,
  type DisplayCaps,
  type DisplayEnvelope,
  type ToolAskDetail,
  type ConversationEntry,
  emptyUsage,
  HUMAN,
  SYSTEM,
  type EngineEvent,
  isMediaKind,
  isPersisted,
  type Message,
  type ResultEvent,
  type ModelRefusal,
  type SandboxRecord,
  type SandboxRefusal,
  type ToolResultBlock,
  type ToolResultBlocks,
  type ToolResultEvent,
  type ToolUseBlock,
  type Usage,
  type UserEvent,
  foldCriteria,
} from "@mlpal/harness-protocol";
import { CRITERIA_INSTRUCTIONS, createCriteriaTool, type CriteriaTool } from "../criteria";
import { memoryTrace } from "../memory/trace";
import { redactText } from "../obs/redact";
import { maybeCompact, renderTranscript } from "../context/compaction";
import { type EventInbox, renderEvents, waitForEvent } from "../events/inbox";
import { newToParent, type SessionEventBus, type SideEvent, SideQueue } from "../events/session-bus";
import type { HookEngine } from "../hooks/engine";
import type { HookContext, HookNoVerdict, HookResult, SessionEndInput } from "../hooks/types";
import { classifyStartRung } from "../routing/classifier";
import type { ModelRouter } from "../routing/router";
import { chargedUsage, GatewayError, type ModelClient, type ModelResult, sameFamily, sameModel, SIDE_CALL_EFFORT } from "../gateway/client";
import { budgetRefusal, ModelAccessError, modelRefusal, spendRefusal } from "../profile/model-policy";
import { type Logger, silentLogger } from "../obs/logger";
import { type RunStamp, type StampConfig, stampFields } from "../telemetry/stamp";
import { stripInvisible } from "../input/sanitize";
import { type Metrics, noopMetrics } from "../obs/metrics";
import { type CanUseTool, canonicalInput, type Decision, filePathOf, type PermissionRequest, undeclaredArgs } from "../permission/engine";
import { isReadOnlyShell } from "../permission/readonly-shell";
import { noVerdictWhy } from "../permission/ask-why";
import type { SafetyReason } from "../permission/safety-envelope";
import type { Effort } from "../gateway/client";
import type { InboxConsume, Store } from "../store/types";
import { runTool, type ToolRegistry } from "../tools/registry";
import { createShowTool, displayInstructions, foldDisplayHistory, localMediaProbe, resolveDisplay, SHOW_TOOL, type DisplayPolicy, type ShowTool } from "../display";
import { type AppsHost, type McpAppResult, sendableApp, widgetEnvelope } from "../display/apps";
import type { ExecPolicy, Tool, ToolContext, ToolResult } from "../tools/types";
import { effectiveEntries, loadMessages } from "./messages";
import { EventTooLargeError } from "../store/errors";
import { diffStat } from "../usage/stats";
import { frameHandoff, postHandoffReply } from "./handoff";

/**
 * Domain heuristics (which commands count as verification, churn thresholds, nudge texts,
 * side-call prompts) live in the harness profile's LoopPolicy — see profile/types.ts. The
 * coding profile carries the values that used to be hardcoded here; `cfg.loop` unset means
 * the coding defaults, so the engine standalone behaves exactly as before the split.
 */
import type { LoopPolicy } from "../profile/types";
import { CODING_PROFILE } from "../profile/builtins/coding";
import {
  buildRunOutcome, providerOfCommand,
  classifyFailure,
  type MemoryProjectionStat,
  type RunResult,
  type RunRole,
  type TelemetrySink,
  type VerifierVerdict,
} from "../telemetry/contract";

export interface AgentConfig {
  agentId: string;
  displayName?: string;
  sessionId: string;
  workspace: string;
  /** telemetry v1: what every record and outbound call is stamped with, beyond session and run. */
  stamp?: StampConfig;
  /** telemetry v1: for a subagent, the parent's run (turn) that spawned it. */
  parentRunId?: string;
  /** A sub-agent: the session and the `Agent` tool_use that spawned it; written to the session
   *  record so listings can hide or nest it. */
  parent?: { sessionId: string; toolUseId: string };
  /** 0.21: written to the session record at creation (never changed on a resume): the principal
   *  that opened it and how it came to exist (`ui` | `api` | `schedule:<id>`). */
  owner?: string;
  origin?: string;
  /** Protocol 0.26.5: written to a new session's record (never changed after); a sub-agent inherits its parent's. */
  memory?: "incognito";
  /** Routes side events (a sub-agent's lifecycle, a child's forwarded events) to this session
   *  whether or not its loop is running. Without it, side events raised while a tool runs still
   *  reach the stream; those raised after the run (a background child's end) are dropped. */
  events?: SessionEventBus;
  cwd: string;
  /** Allowed filesystem roots for path-based tools. Defaults to [cwd]; --add-dir extends it. */
  roots?: string[];
  /** Execution sandbox for command-running tools (Bash, background tasks, monitors). */
  exec?: ExecPolicy;
  model: string;
  systemPrompt: string;
  tools: ToolRegistry;
  store: Store;
  model_client: ModelClient;
  canUseTool: CanUseTool;
  maxTokens?: number;
  maxTurns?: number;
  /** Reasoning effort (adaptive thinking + a discrete level), sent to the gateway as
   *  output_config.effort. Held stable for the whole run so it never invalidates the prompt cache. */
  effort?: Effort;
  signal?: AbortSignal;
  logger?: Logger;
  metrics?: Metrics;
  /** Model context window (from the registry). Enables auto-compaction when set. */
  contextWindow?: number;
  compaction?: {
    enabled?: boolean;
    threshold?: number;
    keepRecentTurns?: number;
    /** Model used to summarize (defaults to the main model). */
    model?: string;
    /** memory v13 (DESIGN §3): after a summary compaction the host rebuilds the context from
     *  memory first — the projection, the workspace note, the last log records — and the text
     *  returned here is appended as a system-authored user turn before the next model call. */
    onAfterCompact?: (summary: string) => Promise<string | undefined>;
  };
  /** memory v13 (DESIGN §3, F5): the model does not checkpoint on its own in short runs, so the
   *  host asks every `everyTurns` turns. `nudge` is the HOP's wording; `enabled` is read at each
   *  turn because the memory server may connect after the session was built. */
  memoryCheckpoint?: { everyTurns: number; nudge: (turns: number) => string; enabled?: () => boolean };
  hooks?: HookEngine;
  /** Per-subtask model routing (summaries, sub-agents). Falls back to `model`. */
  router?: ModelRouter;
  /** Cap on how many times a Stop hook can force continuation (verifier loop). */
  maxStopContinuations?: number;
  /**
   * Difficulty-aware model ladder (cheap → strong). When set, the loop starts on the
   * first rung and climbs to the next each time the current rung fails the Stop verifier
   * `escalationPatience` times — cheap-by-default, escalate-only-when-stuck. Inert without
   * a Stop verifier (nothing signals difficulty).
   */
  escalation?: string[];
  /**
   * Verifier blocks a rung must accumulate before the loop climbs to the next model.
   * >1 lets a cheap model self-correct from test feedback before paying for a stronger
   * one — cheap models often fix their own mistake on the 2nd/3rd try. Default 2.
   */
  escalationPatience?: number;
  /**
   * Proactive routing: run a one-shot cheap classifier at the start of each turn to pick
   * the ladder rung to START on (obviously-hard tasks skip a doomed cheap attempt; tasks
   * with no verifier still get difficulty-routed). Fail-safe to rung 0. Requires `escalation`.
   */
  classifyStart?: boolean;
  /** Drain peer messages (inter-agent collaboration) at the finish point. Default true. */
  enablePeerMessages?: boolean;
  /**
   * Background-task watcher hook: returns one-shot notifications for background tasks that have
   * finished/failed or appear stuck on an interactive prompt. Called between turns and at the
   * finish point so the agent learns about them instead of having to poll. Undefined => no watcher.
   */
  drainBackgroundNotifications?: () => string[];
  /**
   * Async event inbox — the typed successor to drainBackgroundNotifications. Background
   * producers (bg shells, bg sub-agents, monitors) push events here; the loop drains at every
   * step boundary (folded into the tool-result turn mid-run; its own turn at the finish point)
   * so long-running work reports without blocking. When set, producers attached to it stop
   * reporting through drainBackgroundNotifications (no double delivery).
   */
  inbox?: EventInbox;
  /**
   * Finish-boundary wait policy ("-p wait-all"): when the model wants to finish but
   * hasLiveWork() is true, park until the next inbox event (then continue) or maxWaitMs
   * (then finish). Leave unset in interactive mode — the REPL owns idle-time surfacing there.
   */
  backgroundWait?: { hasLiveWork: () => boolean; maxWaitMs?: number };
  /**
   * Interactive steering: returns messages the user typed *while this run was working* (via the
   * REPL) to inject into the CURRENT run rather than queue for after it. Drained at every step
   * boundary — folded into the tool-result turn after a tool step, so a steer lands before the
   * next model turn, and injected as its own turn at the finish point, so a steer that arrives as
   * the agent is wrapping up continues the run instead of being lost. Undefined => no steering
   * (headless), so behaviour there is unchanged.
   */
  drainSteering?: () => string[];
  /** The CURRENT plan (task tracker render) appended verbatim after a compaction summary —
   *  plans are anchor state, never summarized. Replaces the old last-TodoWrite capture. */
  planSnapshot?: () => string | null;
  /** Resolve an "ask" decision (interactive prompt). Headless default denies. `ask` carries WHY the
   *  policy asked: a §10 safety edge (`safetyReason`) must always be answered per action — no
   *  session grant or live-mode raise may satisfy it — so the host needs to tell the two apart. */
  onAsk?: (req: PermissionRequest, ask: AskContext) => Promise<Decision | null>;
  /** Observes the EFFECTIVE permission decision for every attempt, after the whole cascade and any
   *  interactive/headless resolution — the seam the host's attempt trace hangs off. Never throws
   *  into the loop (errors are swallowed). */
  onDecision?: (req: PermissionRequest, decision: Decision, via: DecisionVia) => void;
  /** Headless safety runs (§10): when a safety-edge ask has no interactive answerer, END the run
   *  as NEEDS_APPROVAL (stop-and-wait) rather than denying the action and continuing. The host sets
   *  this for a headless run under a HOP with a safety envelope; it writes the hop-run-result-v1
   *  artifact from the terminal result event's pendingApproval. `"every_ask"` parks on any ask with no
   *  answerer (reason `approval_required`): a turn resumed with nobody attached waits for the person
   *  instead of losing the ask. */
  parkHeadless?: boolean | "every_ask";
  /** Awaited before each step the loop starts, naming it: a model call, a tool call (a read-only batch is one step),
   *  the Stop hooks (`hook`: a step, waited for like a tool), or the turn's end after a tool-less answer (`finish`: its
   *  nudges and result; gated again after the Stop hooks). A host that is stopping
   *  (SIGTERM) never resolves it, so the turn halts at a step boundary with nothing more written: the step in flight
   *  finishes and its result is appended, and the turn stays open for the next engine. */
  stepGate?: (next: "model" | "tool" | "hook" | "finish") => Promise<void>;
  /** Protocol 0.37.0 (briefs.ts): asked before each model call, after the step gate. A reason ends the turn there,
   *  before the call, as `budget_paused` with that reason and the turn's work kept; null lets the call go. A throw is
   *  the turn's error. The host keeps the budget; the loop only stops where it says. */
  budgetGate?: () => Promise<{ reason: string } | null>;
  /**
   * Completion self-check: nudge once to verify-or-admit when a run made >= selfCheckMinEdits
   * successful edits but never ran a test/build/typecheck. Default on (undefined => on); set
   * false to disable. Automatically inert when a Stop verifier is wired (it takes precedence).
   */
  selfCheck?: boolean;
  /** Minimum successful edits before the completion self-check may fire. Default 3. */
  selfCheckMinEdits?: number;
  /** Project's detected verify command (e.g. "pytest"), named in the self-check nudge if set. */
  verifyHint?: string;
  /** Same-tier fallback models for the main model, tried on a transient pre-content failure. */
  modelFallbacks?: string[];
  /** D-53 HOP `model.fallback`: under `deny` no fallback is tried and an answer from another model fails the call
   *  (enforced here, whatever `modelFallbacks` holds). */
  modelFallback?: "allow" | "deny";
  /**
   * Condense tool outputs longer than `threshold` chars via a cheap side-model before they enter
   * context. A separate one-shot call, so the main conversation's cache is untouched. Off if unset.
   */
  condense?: { threshold: number; model: string };
  /**
   * Mid-loop anti-churn breaker: when one file is edited churn-threshold times in a run
   * with no verification, nudge once to commit-and-stop. Default on (undefined => on); set false
   * to disable. Inert when a Stop verifier is wired (it takes precedence).
   */
  antiChurn?: boolean;
  /**
   * Harness-profile loop policy: verification vocabulary, churn threshold, nudge texts, and
   * side-call prompts (summarizer/condenser/classifier). Unset => the coding profile's policy
   * (pre-split behavior, byte-identical — pinned by golden tests).
   */
  loop?: LoopPolicy;
  /** 0.26.8 display protocol: what the run's client draws (`run.display`, checked at the host's edge with
   *  parseDisplayCaps). When it declares the block level and draws a kind of catalog `harness.v1/1`, the Show tool is
   *  offered and the catalog's grammar joins the system prompt. Any other declaration, and none, is served exactly as
   *  before: no Show, no display on any event. Showing a block later, on another surface, for a session a text client
   *  started is out of scope for v0.
   *
   *  For the host: tools and prompt are fixed when the session is built, so rebuild it when the declaration changes.
   *  The section differs by viewport (a phone hint), and a run without Show after one with it changes the tool list:
   *  both start the prompt cache afresh, and a model that calls Show again there gets "Unknown tool". Show is added
   *  after the host's tool filter (a HOP's allowlist does not remove it; a deny rule refuses it) until the HOP `ui:`
   *  slice lets an author narrow display. */
  display?: DisplayCaps;
  /** 0.37.0: the session has acceptance criteria (set on this run, or before): the engine offers its Criteria tool and
   *  the system prompt's section on them. Absent: neither (a session without criteria pays nothing for the feature). */
  criteria?: boolean;
  /** W3-A: where this engine runs, for the app policy (display/apps.ts): the HOP's `ui.apps` and whether this is a
   *  hosted page. Absent: a person's own workspace with no HOP setting (author widgets and model-written apps on, for a
   *  client that draws the `app` level). */
  apps?: AppsHost;
  /** E-17: which sandbox confines this session's commands, as the host started it. Carried on `system/init` (and so
   *  into the conversation) and on run.completed; the engine never derives it. */
  sandbox?: SandboxRecord;
  /**
   * HOP telemetry sink (D11.2). When set, the loop emits one content-free RunOutcomeEvent at the
   * finish point of every run — the Capture stage of the HOP optimizer. Fire-and-forget: the
   * emit is wrapped so it can never throw or delay the run. Unset (headless/tests) => no emit and
   * zero behaviour change. The host owns identity/tier resolution (it holds the catalog); the
   * engine only assembles run-state fields.
   */
  telemetry?: {
    hop: { name: string; version: string };
    /** Workspace/repo identity — the episode scope on the memory side. */
    repo: string;
    /** Resolve a served model id to its tier label; host-provided (has the catalog). */
    resolveTier?: (model: string) => string | undefined;
    /** d11.4: main loop vs sub-agent run (host knows which session it built). */
    role: RunRole;
    /** d11.4: the session that spawned this run (sub-agent runs only). */
    parentRunId?: string;
    /** Host override of the HOP's `telemetry.taskType` (an eval kit knows the scenario's class). */
    taskType?: string;
    /** Envelope `source_ref`: how the run began (`interactive` | `one-shot` | `routine:<name>` | …). */
    sourceRef?: string;
    /** d11.5: the event_ids of the memories the host injected into this run's prompt. */
    memoriesInjected?: () => string[];
    /** d11.6: the memory service projection the run started with (counts), when one was used. */
    memoryProjection?: () => MemoryProjectionStat | undefined;
    /** memory v13 (F8): true when the host parked a question for the person during this run. A
     *  run that ended cleanly after parking is recorded as `parked`, never `success`. */
    parked?: () => boolean;
    emit: TelemetrySink;
  };
}

export interface TurnInput {
  text: string;
  /** P1 1.2 inbox mode: the inbox item this turn runs. Its `user` entry is the consuming append's opening event,
   *  isolated and acknowledged before anything else of the turn; a withdrawn item rejects the run with
   *  InboxItemNotPendingError, the turn unwritten. */
  consumes?: InboxConsume;
  /** With `consumes`: events that go first in the same consuming batch, before the `user` entry. A parked question's
   *  answer opens with `question_answered`, so the answer and its turn land atomically (P1 checks the first event). */
  opening?: Array<{ kind: string; data: unknown }>;
  /** The request this turn opens for: carried on its `user` entry (P3 2.6: a message's turn is matched by it). */
  requestId?: string;
  /** Attachments (image/document blocks) sent alongside the text — drag-dropped or
   *  @-mentioned media files. Prepended to the user message content. */
  blocks?: ContentBlock[];
  /** Who is speaking — human by default, or a peer agent for inter-agent injection. */
  author?: Author;
  /** 0.37.0: the acceptance criteria the person sets on this turn (checked by the host: `parseRunCriteria`); empty
   *  clears them. Recorded on the turn's `user` entry. */
  criteria?: CriterionInput[];
  /** 0.37.0: criteria the person waives on this turn (checked by the host). Ids that name no criterion of the session
   *  are dropped; the rest are recorded on the turn's `user` entry. */
  waive?: CriterionWaiver[];
}

function now(): string {
  return new Date().toISOString();
}

const NO_CRITERIA: CriteriaCounts = { total: 0, met: 0, not_met: 0, waived: 0 };

/** A person's answer to a park (`approve`): `principal` is who answered, when the host verified one (U3). */
export interface ApprovalAnswer {
  decision: "allow" | "deny";
  reason?: string;
  parkId: string;
  principal?: string;
}

/** A call's permission, resolved: the decision, how it was reached, the detail a person was shown, and their answer. */
interface Resolved {
  decision: Decision;
  via: DecisionVia;
  shown?: ToolAskDetail;
  answered?: AskAnswered;
}

/** How an attempt's effective decision was reached: straight from the policy, from the interactive
 *  answerer, or from the headless resolution of an ask (parked at the §10 edge, or refused). */
export type DecisionVia = "policy" | "interactive" | "headless_park" | "headless_refused" | "tool";

/** Why the permission policy asked. `safetyReason` is set only for a §10 safety-envelope edge. */
export interface AskContext {
  reason?: string;
  safetyReason?: SafetyReason;
  /** U3: why the policy asked (the layer that asked, its mode and rule), for the person's card. */
  why?: AskWhy;
  /** A PreToolUse policy hook got no verdict from its model on this call (`reason` names it): its rule was never
   *  checked, so the ask is the person's (`personOnlyAsk`). */
  noVerdict?: HookNoVerdict;
  /** The call the ask guards: a host derives a stable ask id from it (P2 1.1, `ask:<toolUseId>`). */
  toolUseId?: string;
  /** The session whose loop asks (a sub-agent's own, when its asks go to its parent's route). */
  sessionId?: string;
  /** E-12: the asking run's stamp, so an answerer's own model call (the permission judge) is the run's at the gateway. */
  stamp?: RunStamp;
  /** E-12: an answerer's model spend, added to the asking turn's usage (its result and run.completed). */
  spend?: (usage: Usage) => void;
  /** The call is always the person's (`Tool.alwaysAsk`: a paid action past its threshold), and why. */
  alwaysAsk?: string;
  /** The tool's own statement of what the call will do (`Tool.askDetail`), for the approval card. */
  askDetail?: ToolAskDetail;
  /** For the host to call just before it shows a PERSON the card, and never for a judge or a policy answerer: the
   *  detail refined (GenerateImage asks the gateway what it will make, within its limit), which is then what the
   *  person approves and what the call is told it was shown. Not called: no refinement, the card is `askDetail`. */
  resolveAskDetail?: () => Promise<ToolAskDetail>;
  /** 0.37.0: the acceptance criterion the agent said it works toward when it made the call, for the card's evidence. */
  criterion?: CriterionServed;
}

/** An ask only the person may answer, one action at a time: a §10 safety edge, a call a policy hook got no verdict
 *  on, a call that is always the person's (a paid action past its threshold), or a command that could reach the
 *  person's keys (protected reach: "asked in every mode, never run unasked", f0fb118). No judge, session grant,
 *  project rule or live-mode raise stands in for the person's answer. Found 2026-12-15: without the last, the REPL in
 *  autopilot re-applied the mode default and ran `find ~/.yodex` unasked, and cruise's judge could allow it. */
export function personOnlyAsk(ask: AskContext | undefined): boolean {
  return Boolean(ask?.safetyReason || ask?.noVerdict || ask?.alwaysAsk || ask?.why?.cause === "protected_reach");
}

/** A PreToolUse policy hook's no verdict on the call: the mark the ask carries and the words the person reads. */
interface UndecidedCheck {
  noVerdict: HookNoVerdict;
  text: string;
}

function undecidedOf(results: HookResult[]): UndecidedCheck | undefined {
  const r = results.find((x) => x.noVerdict);
  return r?.noVerdict ? { noVerdict: r.noVerdict, text: r.reason ?? `policy check ${r.noVerdict.hook} reached no verdict` } : undefined;
}

/** The policy's decision with an undecided check folded in: an allow becomes the person's ask, an ask gains the
 *  check's reason, a deny stands. */
function withUndecided(d: Decision, u: UndecidedCheck | undefined): Decision {
  if (!u || d.behavior === "deny") return d;
  if (d.behavior === "allow") return { behavior: "ask", reason: u.text, why: noVerdictWhy(u.noVerdict.hook, u.text) };
  // the unchecked rule is why the person is asked, whatever else asked too: it alone makes the ask theirs
  return { ...d, reason: d.reason ? `${d.reason}; ${u.text}` : u.text, why: noVerdictWhy(u.noVerdict.hook, u.text, d.why?.mode) };
}

/** U3: the record of a person's answer (or their session grant's) to a call's ask, for its tool_result. */
function answeredRecord(decision: Decision, why: AskWhy | undefined): AskAnswered | undefined {
  if (decision.behavior === "ask" || !decision.answer) return undefined;
  const { by, scope, principal, reason, covers } = decision.answer;
  return { decision: decision.behavior, by, scope, ...(principal ? { principal } : {}), at: now(), ...(decision.behavior === "deny" && reason ? { reason } : {}), ...(covers ? { covers } : {}), ...(why ? { why } : {}) };
}

/** Thrown from the permission gate when a headless run hits the §10 approval edge, so the run
 *  ENDS as NEEDS_APPROVAL (stop-and-wait) instead of denying the action and continuing. */
class SafetyParkSignal extends Error {
  constructor(
    readonly command: string,
    readonly reason: SafetyReason | "approval_required",
    /** The held call: an approval settles exactly this one (D-48), named by its position in its message. */
    readonly call: CallAt,
    /** What a person is shown of the call (`parkedCall`). */
    readonly shown: { toolName: string; args?: string },
    /** Held because a policy check reached no verdict: the mark and its words go on the approval card. */
    readonly undecided?: { noVerdict: HookNoVerdict; detail: string },
    /** U3: why the call was put to a person, for the park's card. */
    readonly why?: AskWhy,
  ) {
    super("safety approval edge (headless park)");
    this.name = "SafetyParkSignal";
  }
}

/** Sleep `ms`, resolving early if `signal` aborts — so a listening worker stops promptly. */
function interruptibleSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** The result a resumed engine records for a tool the dead one had started: it is never run again. */
export const INTERRUPTED_TOOL_RESULT =
  "interrupted: the engine restarted while this tool ran; its effect may already have happened — check before repeating";

/** The result of every call in a message that gives two calls the same id (D-48 I2): a provider id is not trusted to
 *  name one call, so none of that message's calls runs. */
export const DUPLICATE_TOOL_USE_ID =
  "duplicate_tool_use_id: the message gave two or more tool calls the same id, so none of its calls ran — call them again, one id per call";

/** One tool call, by its position: its assistant entry's uuid and its `index` in that message's content. A provider
 *  id may repeat within a message or across messages; the position never does. */
export interface CallAt {
  toolUseId: string;
  entry: string;
  index: number;
}

/** Whether a call's run began, from the session's `tool_started` markers: by position where the marker names it (D-48
 *  round 1), else, for a marker written before, by id. */
export function startedFrom(markers: Array<Record<string, unknown>>): (call: CallAt) => boolean {
  const at = new Set(markers.filter((m) => typeof m.entry === "string").map((m) => `${m.entry}:${m.index}`));
  const ids = new Set(markers.filter((m) => typeof m.entry !== "string").map((m) => m.toolUseId));
  return (c) => at.has(`${c.entry}:${c.index}`) || ids.has(c.toolUseId);
}

/** The person's answer to the held call, at its position, with what the park showed them. */
interface HeldDecision {
  index: number;
  decision: Decision;
  command: string;
  why?: AskWhy;
}

function duplicateRefusal(tu: ToolUseBlock): ToolResultEvent {
  return { type: "tool_result", toolUseId: tu.id, toolName: tu.name, content: DUPLICATE_TOOL_USE_ID, isError: true, ts: new Date().toISOString() };
}

/** The ids that more than one of `calls` carries. */
function duplicateIds(calls: ToolUseBlock[]): Set<string> {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const c of calls) (seen.has(c.id) ? dupes : seen).add(c.id);
  return dupes;
}

/** The turn's last assistant entry: its content, its position in the turn and its uuid; undefined when it has none. */
function lastAssistantContent(turn: ConversationEntry[]): { content: ContentBlock[]; at: number; uuid: string } | undefined {
  for (let i = turn.length - 1; i >= 0; i--) {
    const p = turn[i]!.payload;
    if (p.type === "assistant") return { content: p.message.content as ContentBlock[], at: i, uuid: turn[i]!.uuid };
  }
  return undefined;
}

/** A tool call of an assistant entry with where it is. */
interface PendingCall {
  tu: ToolUseBlock;
  at: CallAt;
}

/** The tool calls of the turn's last assistant entry that no later tool_result answers, each with its position. */
function unansweredToolUses(turn: ConversationEntry[]): PendingCall[] {
  const asst = lastAssistantContent(turn);
  if (!asst) return [];
  const answered = new Set(turn.slice(asst.at + 1).flatMap((e) => (e.payload.type === "tool_result" ? [e.payload.toolUseId] : [])));
  return asst.content.flatMap((b, index) => (b.type === "tool_use" && !answered.has(b.id) ? [{ tu: b, at: { toolUseId: b.id, entry: asst.uuid, index } }] : []));
}

/** What a needs_approval result records of the held call. */
type PendingApprovalRecord = NonNullable<Extract<EngineEvent, { type: "result" }>["pendingApproval"]>;

/** The incognito engine floor (protocol 0.26.5): mlpal-code-server-base scripts/fetch-sources.sh refuses a harness tree
 *  without this export, so an image can never pair an incognito engine with a harness that lacks the record's mode and
 *  SessionMemoryModeError. Bump it only with that check; never remove it. */
export const INCOGNITO_FLOOR = 1;

/** Protocol 0.26.5: a session recorded incognito was opened by a host that did not build it incognito. Nothing ran. */
export class SessionMemoryModeError extends Error {
  override name = "SessionMemoryModeError";
  constructor(readonly sessionId: string) {
    super(`session ${sessionId.slice(0, 8)} is incognito (memory off) but this host built it with memory on: refused before it ran`);
  }
}

/** An approval with no call to settle: nothing is held, the held call was settled or overtaken by a later turn, or the
 *  client named another call than the held one. Nothing was written. */
export class NoHeldCallError extends Error {
  constructor(
    readonly sessionId: string,
    readonly named?: string,
  ) {
    super(named === undefined ? `session ${sessionId.slice(0, 8)} has no action waiting for approval` : `session ${sessionId.slice(0, 8)} is not waiting on park ${named}`);
    this.name = "NoHeldCallError";
  }
}

/** Whether any of `entries` moves a turn on (a sub-agent's lifecycle entry does not). */
function movesTurn(entries: ConversationEntry[]): boolean {
  return entries.some((e) => e.payload.type === "user" || e.payload.type === "assistant" || e.payload.type === "tool_result");
}

/** What a park's binding names a call by: its command, or the path it touches. On a tool other than Bash and the file
 *  tools these are just keys of its input, so this is never what a person approves by: see `parkedCall`. */
function parkCommand(input: Record<string, unknown>): string {
  return String(input.command ?? input.path ?? "");
}

/** The most of a parked call's input a result carries. */
const PARK_ARGS_MAX = 8000;

/** What a person is shown of a parked call: its tool and, where `parkCommand` says nothing reliable, its whole input. */
function parkedCall(req: PermissionRequest): { toolName: string; args?: string } {
  if (req.toolName === "Bash" || filePathOf(req) !== undefined) return { toolName: req.toolName };
  const args = canonicalInput(req.input);
  return { toolName: req.toolName, args: args.length > PARK_ARGS_MAX ? `${args.slice(0, PARK_ARGS_MAX)}… (${args.length - PARK_ARGS_MAX} more characters)` : args };
}

/** The tool call a `needs_approval` park holds (D-48), read from the log so that it binds in any engine process. */
export interface HeldCall {
  toolUse: ToolUseBlock;
  /** Its position: with the park, what names exactly one call. */
  at: CallAt;
  /** What the park showed the person (`pendingApproval.command`). */
  command: string;
  /** The park: its result entry's uuid, which an approval names (the store's approval park id). */
  parkId: string;
  /** The turn that parked: its entries up to the park's result, which is excluded. */
  turn: ConversationEntry[];
  /** The park's result: its index in the entries given. */
  resultAt: number;
  /** U3: why the park put the call to a person (`pendingApproval.why`), for the answer's record. */
  why?: AskWhy;
}

/** The call held by the park the last turn ended at: the one at the position its result names
 *  (`pendingApproval.index`, with its id). A park recorded before the position names its call by id, or before D-48 by
 *  command, and binds only when exactly one unanswered call matches. Undefined when the last turn did not end parked,
 *  its call is not on record, or its message gives another call the same id. */
export function heldCall(entries: ConversationEntry[]): HeldCall | undefined {
  let at = entries.length - 1;
  while (at >= 0 && entries[at]!.payload.type !== "result" && entries[at]!.payload.type !== "error") at--;
  const end = entries[at]?.payload;
  if (end?.type !== "result" || end.subtype !== "needs_approval" || !end.pendingApproval) return undefined;
  const turn = inFlightTurn(entries.slice(0, at));
  const asst = lastAssistantContent(turn);
  const calls = unansweredToolUses(turn);
  const want = end.pendingApproval;
  const matches =
    want.index !== undefined
      ? calls.filter((c) => c.at.index === want.index && c.tu.id === want.toolUseId)
      : calls.filter((c) => (want.toolUseId ? c.tu.id === want.toolUseId : parkCommand(c.tu.input) === want.command));
  const held = matches.length === 1 ? matches[0]! : undefined;
  if (!held || !asst) return undefined;
  if (duplicateIds(asst.content.filter((b): b is ToolUseBlock => b.type === "tool_use")).has(held.tu.id)) return undefined;
  return { toolUse: held.tu, at: held.at, command: want.command, parkId: entries[at]!.uuid, turn, resultAt: at, ...(want.why ? { why: want.why } : {}) };
}

/** The held call an approval can still settle: the park's call, with nothing after the park that moved the turn on
 *  (`approve` refuses otherwise). P2 1.1 (I-1): a host resumes such a call when its park has a recorded decision but
 *  the call has no side-effect marker (the engine that consumed the answer died before running it). */
export function settleableHeldCall(entries: ConversationEntry[]): HeldCall | undefined {
  const held = heldCall(entries);
  return held && !movesTurn(entries.slice(held.resultAt + 1)) ? held : undefined;
}

/** The entries of the turn in flight: from its first user entry since the last `result` or `error`; empty when
 *  no turn is in flight. A turn whose held call was settled after its park (D-48: the call's result follows the
 *  park's) is in flight again, as the parked turn's entries and what followed the park. */
export function inFlightTurn(entries: ConversationEntry[]): ConversationEntry[] {
  const held = heldCall(entries);
  if (held) {
    const after = entries.slice(held.resultAt + 1);
    if (after.some((e) => e.payload.type === "tool_result" && e.payload.toolUseId === held.toolUse.id)) return [...held.turn, ...after];
  }
  let start = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    const type = entries[i]!.payload.type;
    if (type === "result" || type === "error") break;
    if (type === "user") start = i;
  }
  return start < 0 ? [] : entries.slice(start);
}

/** The turn a resume continues: the turn in flight, or (D-48) the parked turn whose held call's approved run began (its
 *  `tool_started` marker is in `started`) and whose result was lost with its engine. Empty when there is none. */
export function turnToResume(entries: ConversationEntry[], started: (call: CallAt) => boolean): ConversationEntry[] {
  const turn = inFlightTurn(entries);
  if (turn.length) return turn;
  const held = heldCall(entries);
  if (!held || movesTurn(entries.slice(held.resultAt + 1)) || !started(held.at)) return [];
  return [...held.turn, ...entries.slice(held.resultAt + 1)];
}

/** The end-of-turn signals a live turn counts as it goes, rebuilt from a turn's entries: its model calls, its
 *  successful edits (in all and per file), and whether a check command ran and whether one passed. */
interface TurnCounts {
  turns: number;
  editsMade: number;
  editsByFile: Map<string, number>;
  verifyRan: boolean;
  verifyObserved: boolean;
}

function countTurn(turn: ConversationEntry[], tools: ToolRegistry, loop: LoopPolicy): TurnCounts {
  const counts: TurnCounts = { turns: 0, editsMade: 0, editsByFile: new Map(), verifyRan: false, verifyObserved: false };
  const results = new Map(turn.flatMap((e) => (e.payload.type === "tool_result" ? [[e.payload.toolUseId, e.payload] as const] : [])));
  for (const e of turn) {
    if (e.payload.type !== "assistant") continue;
    counts.turns++;
    for (const tu of (e.payload.message.content as ContentBlock[]).filter((b): b is ToolUseBlock => b.type === "tool_use")) {
      const tool = tools.get(tu.name);
      const r = results.get(tu.id);
      if (!r) continue;
      if (tool?.edits) {
        if (r.isError) continue;
        counts.editsMade++;
        const path = String((tu.input as { path?: unknown }).path ?? "");
        if (path) counts.editsByFile.set(path, (counts.editsByFile.get(path) ?? 0) + 1);
      } else if (tool?.executes && loop.verifyCommandRe?.test(String((tu.input as { command?: unknown }).command ?? ""))) {
        counts.verifyRan = true;
        if (!(loop.envBrokenRe?.test(r.content) ?? false)) counts.verifyObserved = true;
      }
    }
  }
  return counts;
}

/** Resolve with the tool result, or immediately with an interrupt result on abort. */
function raceAbort(
  work: Promise<ToolResult>,
  signal: AbortSignal | undefined,
): Promise<ToolResult> {
  if (!signal) return work;
  if (signal.aborted) return Promise.resolve({ content: "[interrupted by user]", isError: true });
  return new Promise((resolve) => {
    const onAbort = () => resolve({ content: "[interrupted by user]", isError: true });
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (r) => {
        signal.removeEventListener("abort", onAbort);
        resolve(r);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        resolve({ content: `Tool threw: ${(e as Error).message}`, isError: true });
      },
    );
  });
}

/** A short string view of rich tool-result blocks (for the transcript + rendering). */
function summarizeBlocks(blocks: ToolResultBlocks): string {
  return blocks
    .map((b) => {
      if (b.type === "text") return b.text;
      if (b.type === "image") return `[image ${b.source.media_type}]`;
      return `[document ${b.source.media_type}]`;
    })
    .join(" ");
}

/**
 * A single addressable agent session. The agentic tool-use loop, built
 * against the callModel seam, the unified store, and an author-tagged input.
 */
/** The transcript record of a model switch; `reason` is redacted and bounded whatever the model client gave. */
/**
 * The typed refusal a gateway error ends a run with, or undefined for any other error: the gateway refused the model
 * for this HOP (rule 4) or the session token's models_allow (P6 1.1), refused the call on the account's spend (a spent
 * cap 0.22.1; an empty wallet, or a cap or billing it could not check, 0.26.2), or refused the session token itself
 * after its re-read (P6). The frontend reads it from fields, not from a thrown exception it must parse.
 */
function gatewayRefusal(e: unknown, activeModel: string, stampHop: string | undefined, log: Logger, metrics: Metrics): ModelRefusal | undefined {
  if (!(e instanceof GatewayError) || !(e.modelAccessDenied || e.spendCode || e.sessionTokenRejected)) return undefined;
  const hop = (stampHop ?? "?").split("@")[0]!;
  const model = e.model ?? activeModel;
  const spend = e.spendCode;
  const refusal =
    spend === "budget_exceeded"
      ? budgetRefusal(model, hop, { window: e.window, resetsAt: e.resetAt, subject: e.subject, message: e.gatewayMessage })
      : spend
        ? spendRefusal(spend, model, hop)
        : modelRefusal(model, hop, "gateway");
  log.warn(spend === "budget_exceeded" ? "budget cap spent: the gateway refused the call" : spend ? "the gateway refused the call on the account's spend" : e.sessionTokenRejected ? "session token refused by the gateway after its re-read" : "model refused by the gateway", { model, hop, code: e.code, detail: e.message });
  metrics.increment(`agent.${refusal.code}`, 1, { model, cause: spend ? "budget" : e.sessionTokenRejected ? "session_token" : "model_policy" });
  return refusal;
}

/** Another family than the main model's answers after the switch, or answered before it: the person is told. */
function familyChange(main: string, before: string, after: string): ModelFamilyChange {
  return sameFamily(main, before) && sameFamily(main, after) ? "same" : "cross";
}

function fallbackEvent(from: string, to: string, code: string, reason: string, before: string): ModelFallbackEvent {
  return { type: "model_fallback", from, to, code: code.slice(0, 32), reason: redactText(reason).slice(0, 160), family: familyChange(from, before, to), ts: now() };
}

/** Which fallback was answering for each model asked for when the transcript was written: a switch names the model
 *  asked for in `from`, a return (0.38.0 `restored`) in `to`. A sub-agent's record (`childSessionId`) is the child's. */
export function servingFromHistory(entries: readonly ConversationEntry[]): Map<string, string> {
  const serving = new Map<string, string>();
  for (const e of entries) {
    const p = e.payload;
    if (p.type !== "model_fallback" || p.childSessionId) continue;
    if (p.restored) {
      for (const asked of [...serving.keys()]) if (sameModel(asked, p.to)) serving.delete(asked);
    } else serving.set(p.from, p.to);
  }
  return serving;
}

export class AgentSession {
  private readonly maxTokens: number;
  private readonly maxTurns: number;
  /** char/4-invisible tokens: the serialized tool-schema block + fixed request overhead.
   *  Computed once (the toolset is stable for a run) and fed to compaction. */
  private toolSchemaTokens = 0;
  private initialized = false;
  /** SessionStart fires once per session instance (not per turn). */
  private sessionStartFired = false;

  /** Side events raised while this run's tools execute, yielded on the stream as they arrive. */
  private readonly side = new SideQueue();

  /** The host's tools, plus Show when the run's client declared display (a view: the host registry is unchanged). */
  private readonly tools: ToolRegistry;
  /** The host's system prompt, plus the display section when the client draws blocks. */
  private readonly systemPrompt: string;
  /** The session's Show, when its client draws blocks: at a run's end it settles blocks left repairing (E3). */
  private showTool: ShowTool | null = null;
  /** What this run's client draws, or null (no display: a tool's envelopes are dropped). */
  private readonly displayPolicy: DisplayPolicy | null;
  /** 0.37.0: the Criteria tool, on a session with acceptance criteria. */
  private criteriaTool: CriteriaTool | null = null;
  /** 0.38.0: per model asked for, the fallback answering for it while it fails, so a switch is said once when it
   *  happens and once when the model asked for answers again, not on every call. `undefined` until read back from the
   *  transcript, at each run (a session continued in a new process keeps its state; a rewound one, what is left). */
  private serving: Map<string, string> | undefined;

  constructor(private readonly cfg: AgentConfig) {
    this.maxTokens = cfg.maxTokens ?? 8192;
    this.maxTurns = cfg.maxTurns ?? 50;
    // a media kind needs the workspace's files on this machine (local hands); a host without them never offers one
    const localFiles = (cfg.tools.handsRestriction ?? ["local"]).includes("local");
    const policy = cfg.display ? resolveDisplay(cfg.display, { media: localFiles, ...(cfg.apps ? { apps: cfg.apps } : {}) }) : null;
    this.displayPolicy = policy;
    const shown = policy ? this.withShow(policy) : cfg.tools;
    this.tools = cfg.criteria ? this.withCriteria(shown, policy) : shown;
    const withDisplay = policy ? `${cfg.systemPrompt}\n\n${displayInstructions(policy)}` : cfg.systemPrompt;
    this.systemPrompt = cfg.criteria ? `${withDisplay}\n\n${CRITERIA_INSTRUCTIONS}` : withDisplay;
    // Estimate the tool-schema block once: the JSON the gateway sends as `tools`, which the
    // transcript-only char/4 estimate never sees (easily 5-15k tokens). ~1200 tokens fixed
    // request overhead on top.
    try {
      const schemas = JSON.stringify(this.tools.schemas());
      this.toolSchemaTokens = Math.ceil(schemas.length / 4) + 1200;
    } catch {
      this.toolSchemaTokens = 1200;
    }
  }

  /** The envelopes a tool's result may carry to this run's client: only what it declared it draws (a GenerateImage
   *  image to a client without the image kind is dropped; its text still reaches the step). */
  private drawable(display: DisplayEnvelope[] | undefined, app?: McpAppResult, toolUseId?: string): DisplayEnvelope[] | undefined {
    const policy = this.displayPolicy;
    if (!policy) return undefined;
    const kept = (display ?? []).filter((e) => e.level === "text" || (e.level === "app" ? policy.apps !== undefined : e.kind === "criteria" ? policy.criteria : policy.kinds.has(e.kind)));
    // W3-A: an author widget, for a client that draws apps: sent whole where the policy allows it, else withheld.
    const widget = app && policy.apps && toolUseId ? sendableApp(widgetEnvelope(app, toolUseId, policy.apps)) : undefined;
    if (widget) {
      (this.cfg.metrics ?? noopMetrics).increment("display.emitted", 1, { level: "app", kind: "mcp_app", source: "mcp", status: widget.status });
      kept.push(widget);
    } else if (app && policy.apps) (this.cfg.metrics ?? noopMetrics).increment("display.app_dropped", 1, { reason: "over_caps" });
    return kept.length ? kept : undefined;
  }

  /** The display protocol's Show tool on a view of the host's registry. Its history is the session's record as it
   *  stands at each call, after rewinds. */
  private withShow(policy: DisplayPolicy): ToolRegistry {
    const { cfg } = this;
    const log = cfg.logger ?? silentLogger;
    if (cfg.tools.get(SHOW_TOOL)) log.warn("display: the host registers a tool named Show; the engine's Show replaces it for this run", { sessionId: cfg.sessionId });
    const show = createShowTool({
      policy,
      history: async (toolUseId) => foldDisplayHistory(effectiveEntries(await this.store.conversation.read(cfg.sessionId)), toolUseId),
      logger: log,
      metrics: cfg.metrics ?? noopMetrics,
      ...([...policy.kinds].some((k) => isMediaKind(k)) ? { probe: localMediaProbe } : {}),
    });
    this.showTool = show;
    return cfg.tools.withTools([show]);
  }

  /** 0.37.0: the Criteria tool on a view of `tools`. Its history is the session's record as it stands at each call. */
  private withCriteria(tools: ToolRegistry, policy: DisplayPolicy | null): ToolRegistry {
    const { cfg } = this;
    const log = cfg.logger ?? silentLogger;
    const criteria = createCriteriaTool({
      entries: async () => effectiveEntries(await this.store.conversation.read(cfg.sessionId)),
      policy,
      record: (counts) => this.store.registry.patchSession(cfg.sessionId, { criteria: counts }),
      logger: log,
      metrics: cfg.metrics ?? noopMetrics,
    });
    this.criteriaTool = criteria;
    return tools.withTools([criteria as Tool<unknown>]);
  }

  /** 0.37.0: the person's criteria and waivers for this turn's `user` entry: waivers that name a criterion of the
   *  session (as it stands with this turn's own list), and the session's counts after them, to write on its record. */
  private async turnCriteria(input: TurnInput): Promise<{ fields: Pick<UserEvent, "criteria" | "waived">; counts: CriteriaCounts } | null> {
    if (input.criteria === undefined && !input.waive?.length) return null;
    const before = effectiveEntries(await this.store.conversation.read(this.cfg.sessionId)).map((e) => e.payload);
    const set = input.criteria !== undefined ? { type: "user", criteria: input.criteria } : null;
    const known = new Set((foldCriteria(set ? [...before, set] : before)?.items ?? []).map((i) => i.id));
    const waived = (input.waive ?? []).filter((w) => known.has(w.id));
    const dropped = (input.waive?.length ?? 0) - waived.length;
    if (dropped) (this.cfg.metrics ?? noopMetrics).increment("criteria.waiver_dropped", dropped);
    const fields: Pick<UserEvent, "criteria" | "waived"> = { ...(input.criteria !== undefined ? { criteria: input.criteria } : {}), ...(waived.length ? { waived } : {}) };
    if (!Object.keys(fields).length) return null;
    const after = foldCriteria([...before, { type: "user", ...fields, ts: now() }]);
    if (waived.length) (this.cfg.metrics ?? noopMetrics).increment("criteria.status", waived.length, { status: "waived", by: "person" });
    // cleared: zero counts, which a listing leaves out (a record merges its patches, so absent would keep the old ones)
    return { fields, counts: after ? criteriaCounts(after) : NO_CRITERIA };
  }

  private async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const { store, cfg } = this;
    const ts = now();
    await cfg.store.registry.putAgent({
      agentId: cfg.agentId,
      displayName: cfg.displayName ?? cfg.agentId,
      createdAt: ts,
      lastSeen: ts,
    });
    const existing = await store.registry.getSession(cfg.sessionId);
    // Protocol 0.26.5, the narrow waist: a session recorded incognito never runs under a builder that did not say so.
    // Every host path (serve, a wake, a peer, a CLI resume, a future one) fails here, before its first model call,
    // rather than run a memory-on prompt and tools over an incognito conversation.
    if (existing?.memory === "incognito" && cfg.memory !== "incognito") throw new SessionMemoryModeError(cfg.sessionId);
    // R18: the record says whether this run's commands are confined; a session once confined says `none` when a later
    // run is not, so a sandboxed sender never takes a stale record for a confined peer.
    const sandbox = cfg.sandbox && cfg.sandbox.platform !== "none" ? cfg.sandbox.platform : undefined;
    if (!existing) {
      // 0.21: a sub-agent belongs to whoever owns its parent (and came to exist the same way), so a
      // principal's listing and guard cover its children; an explicit owner on the child wins.
      // An incognito parent's child is incognito whatever its builder said: memory off is never narrowed back on. A
      // parent record that cannot be read fails the child's start: its mode cannot be known.
      const inherited = cfg.parent ? await store.registry.getSession(cfg.parent.sessionId) : null;
      const owner = cfg.owner ?? inherited?.owner;
      const origin = cfg.origin ?? inherited?.origin;
      const memory = cfg.memory ?? inherited?.memory;
      await store.registry.putSession({
        sessionId: cfg.sessionId,
        agentId: cfg.agentId,
        workspace: cfg.workspace,
        cwd: cfg.cwd,
        status: "active",
        head: null,
        model: cfg.model,
        ...(cfg.stamp?.hop ? { hop: cfg.stamp.hop } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...(cfg.parent ? { parent: cfg.parent } : {}),
        ...(owner ? { owner } : {}),
        ...(origin ? { origin } : {}),
        ...(memory ? { memory } : {}),
        createdAt: ts,
        updatedAt: ts,
      });
    } else {
      if (cfg.stamp?.hop && existing.hop !== cfg.stamp.hop) await store.registry.patchSession(cfg.sessionId, { hop: cfg.stamp.hop });
      if ((existing.sandbox ?? "none") !== (sandbox ?? "none")) await store.registry.patchSession(cfg.sessionId, { sandbox: sandbox ?? "none" });
    }
  }

  private get store(): Store {
    return this.cfg.store;
  }

  /** A tool's side event: through the bus when the host has one (so it reaches this session
   *  even after the run), else straight onto this run's queue. */
  private emitSide(e: SideEvent): void {
    if (this.cfg.events) this.cfg.events.emit(this.cfg.sessionId, e);
    else this.side.push(e);
  }

  /** Yield side events on the stream; the persisted ones (a sub-agent's start and end, a child's switch to another
   *  model family, when it is new to this session's record) join the conversation's parent chain and carry their
   *  uuid. Returns the new chain head. */
  private async *flushSide(events: Iterable<SideEvent>, parent: string | null): AsyncGenerator<EngineEvent, string | null, void> {
    for (const e of events) {
      // a child's text streams through here: only a child's model switch waits on the record
      if (e.type === "model_fallback" && e.childSessionId && !(await newToParent(this.store, this.cfg.sessionId, e, this.cfg.logger))) continue;
      if ((e.type === "subagent" || e.type === "model_fallback") && isPersisted(e)) {
        parent = (await this.store.conversation.append(this.cfg.sessionId, e, parent)).uuid;
        yield { ...e, uuid: parent };
      } else {
        yield e;
      }
    }
    return parent;
  }

  /** Run one turn to completion, yielding the live event stream. */
  /** A turn. It holds the session's live lock (Store.lifecycle) while it goes, as resume and approve do. */
  run(input: TurnInput): AsyncGenerator<EngineEvent, void, void> {
    return this.holdingLive(this.runTurn(input));
  }

  /** Another process asking whether this session runs (a delete) reads the lock, whatever a step's length. */
  private async *holdingLive<R>(inner: AsyncGenerator<EngineEvent, R, void>): AsyncGenerator<EngineEvent, R, void> {
    // Which fallback answers is read again from the record at each run: a rewind since the last one may have dropped
    // the switch that said it, and then the switch is said again.
    this.serving = undefined;
    const release = this.store.lifecycle?.holdLive(this.cfg.sessionId);
    try {
      return yield* inner;
    } finally {
      release?.();
    }
  }

  private async *runTurn(input: TurnInput): AsyncGenerator<EngineEvent, void, void> {
    await this.init();
    const { cfg } = this;
    const author = input.author ?? HUMAN;
    // Events for this session raised through the bus during the run land on this run's queue.
    const unsubscribe = cfg.events?.subscribe(cfg.sessionId, (e) => this.side.push(e));
    let parent = await this.store.conversation.head(cfg.sessionId);
    const isNewSession = parent === null;

    if (isNewSession) {
      const sys = {
        type: "system" as const,
        subtype: "init" as const,
        sessionId: cfg.sessionId,
        agentId: cfg.agentId,
        model: cfg.model,
        cwd: cfg.cwd,
        ts: now(),
        ...(cfg.sandbox ? { sandbox: cfg.sandbox } : {}),
      };
      const e = await this.store.conversation.append(cfg.sessionId, sys, parent);
      parent = e.uuid;
      yield { ...sys, uuid: parent };
    }

    // SessionStart hook — fires once, when a session's conversation is first created.
    // Gating on isNewSession (empty conversation) is correct across every host: the REPL
    // builds a fresh AgentSession per turn, so an instance flag alone would misfire — only
    // turn 1 of a genuinely new session has an empty DAG. Any injectContext is seeded as a
    // system-authored turn ahead of the user's, so it lands in the model's context.
    if (isNewSession && !this.sessionStartFired && cfg.hooks?.has("SessionStart")) {
      this.sessionStartFired = true;
      const results = await cfg.hooks.run(
        { event: "SessionStart", source: "startup" },
        this.hookCtx(),
      );
      const seeded = results
        .map((r) => r.injectContext?.trim())
        .filter((c): c is string => Boolean(c))
        .join("\n\n");
      if (seeded) {
        const se: UserEvent = {
          type: "user",
          message: { role: "user", content: seeded },
          author: SYSTEM,
          ts: now(),
        };
        parent = (await this.store.conversation.append(cfg.sessionId, se, parent)).uuid;
        yield { ...se, uuid: parent };
      }
    }

    // UserPromptSubmit: a hook may reject the prompt (the run ends with the reason), rewrite it,
    // or add context to it — before anything is persisted, so a rejected prompt leaves no turn.
    // Invisible characters never reach the model: they hide instructions a person cannot see.
    const stripped = stripInvisible(input.text);
    let promptText = stripped.text;
    if (stripped.removed) {
      (cfg.logger ?? silentLogger).warn("prompt sanitized: invisible characters removed", { removed: stripped.removed, sessionId: cfg.sessionId });
      (cfg.metrics ?? noopMetrics).increment("agent.prompt_sanitized", 1);
    }
    // telemetry v1: one run per turn. The id is minted before the UserPromptSubmit hook so a
    // host that stamps its own records (an MCP call, a checkpoint, a verdict) from that hook's
    // context joins the run that is starting, not the one that ended.
    const runId = crypto.randomUUID();
    const previousRun = this.currentRun;
    this.currentRun = runId;
    if (cfg.hooks?.has("UserPromptSubmit")) {
      const results = await cfg.hooks.run({ event: "UserPromptSubmit", prompt: promptText }, this.hookCtx());
      // A policy check that got no verdict rejects the prompt too: a person who sent it reads why and can send it
      // again; an unattended prompt is refused, never run unchecked.
      // A model that said it could not tell (`unsure`) is not one: the prompt is the person's own text, and a doubt about it
      // would refuse the same prompt every time it is sent.
      const blocker = results.find((r) => r.block) ?? results.find((r) => r.noVerdict && r.noVerdict.reason !== "unsure");
      if (blocker) {
        this.currentRun = previousRun; // a rejected prompt leaves no turn and no run
        unsubscribe?.();
        yield { type: "result", subtype: "error", numTurns: 0, usage: emptyUsage(), ts: now(), reason: `prompt rejected by hook: ${blocker.reason ?? "no reason given"}` };
        return;
      }
      for (const r of results) if (r.updatedPrompt) promptText = r.updatedPrompt;
      const extra = results.map((r) => r.injectContext?.trim()).filter((c): c is string => Boolean(c));
      if (extra.length) promptText = `${promptText}\n\n${extra.join("\n\n")}`;
    }

    // Attachments (images/PDFs) ride ahead of the text in one user message.
    const userContent = input.blocks?.length
      ? [...input.blocks, { type: "text" as const, text: promptText }]
      : promptText;
    const criteria = await this.turnCriteria(input);
    const userEvt: UserEvent = {
      type: "user",
      message: { role: "user", content: userContent },
      author,
      ts: now(),
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(criteria?.fields ?? {}),
    };
    let userUuid: string;
    try {
      userUuid = input.consumes ? await this.consumeOpening(userEvt, parent, input.consumes, input.opening ?? []) : (await this.store.conversation.append(cfg.sessionId, userEvt, parent)).uuid;
    } catch (e) {
      // No turn opened (a withdrawn inbox item, a refused write): the run leaves the session as it found it, its bus
      // subscription included, or the session would read as running forever.
      unsubscribe?.();
      this.currentRun = previousRun;
      throw e;
    }
    parent = userUuid;
    yield { ...userEvt, uuid: parent };
    // the record counts what the person set or waived; a failure costs the inbox row its count, never the turn
    if (criteria) {
      await this.store.registry.patchSession(cfg.sessionId, { criteria: criteria.counts }).catch((e: unknown) => (cfg.logger ?? silentLogger).warn("criteria counts not written to the session record", { sessionId: cfg.sessionId, error: e instanceof Error ? e.name : typeof e }));
    }

    yield* this.turn({ author, task: input.text ?? "", parent, runId, ref: userUuid, unsubscribe });
  }

  /** The consuming append that opens an inbox turn (P1 1.2): `opening` then the user entry, alone in their batch and
   *  acknowledged before the turn goes on. Returns the entry's uuid. */
  private async consumeOpening(userEvt: UserEvent, parent: string | null, consumes: InboxConsume, opening: Array<{ kind: string; data: unknown }>): Promise<string> {
    if (!this.store.consume) throw new Error("this session store takes no consuming append (P1 1.2)");
    const entry: ConversationEntry = { uuid: crypto.randomUUID(), parentUuid: parent, ts: now(), payload: userEvt };
    await this.store.consume(this.cfg.sessionId, consumes, [...opening, { kind: userEvt.type, data: entry }]);
    return entry.uuid;
  }

  /** The turn after its user entry: the model-and-tools loop to the run's result. `run()` enters it
   *  after appending the person's turn; `resume()` after recording what a dead engine left in flight
   *  (`prelude`), without a new user entry. */
  private async *turn(t: {
    author: Author;
    /** What the turn asks, for the start-rung classifier. */
    task: string;
    parent: string | null;
    runId: string;
    /** The entry the turn starts from, for the run.start record. */
    ref: string | null;
    unsubscribe?: () => void;
    resumed?: boolean;
    prelude?: (log: Logger, parent: string | null) => AsyncGenerator<EngineEvent, string | null, void>;
    /** A resumed turn whose model call had answered: its first iteration starts from that answer. */
    answered?: ModelResult;
    /** What the turn had already spent before a resume (its model calls so far). */
    usage?: Usage;
  }): AsyncGenerator<EngineEvent, void, void> {
    const { cfg } = this;
    const { author, runId, unsubscribe } = t;
    let parent = t.parent;
    // The person's prompt names the run; a steer or a peer message keeps the prompt of the turn
    // it lands in.
    this.seq = 0; // record order within the run; (run, seq) is unique across processes
    if (author.type === "human" || !this.currentPrompt) this.currentPrompt = runId;
    await this.event("run.start", { author: author.type, ref: t.ref, ...(t.resumed ? { resumed: true } : {}) });
    const log = (cfg.logger ?? silentLogger).child({
      runId,
      sessionId: cfg.sessionId,
      agentId: cfg.agentId,
    });
    const metrics = cfg.metrics ?? noopMetrics;

    // Mark the session actively-looping so peers (HandoffTask) can tell it's live and route
    // work to it instead of spawning a concurrent editor. Reset to "idle" at the finish.
    await this.store.registry.patchSession(cfg.sessionId, { status: "active" });

    // A resumed turn first records what the dead engine left in flight (plan §5). A call the prelude runs may park
    // (an ask nobody answers): the turn then ends there, as needs_approval, below.
    let totalUsage: Usage = t.usage ?? emptyUsage();
    // What an ask's answerer spends (the judge's call) is this turn's, prelude included.
    this.askSpend = (u) => {
      totalUsage = addUsage(totalUsage, u);
    };
    let preludePark: SafetyParkSignal | undefined;
    if (t.prelude) {
      try {
        parent = yield* t.prelude(log, parent);
      } catch (e) {
        if (!(e instanceof SafetyParkSignal)) throw e;
        preludePark = e;
        parent = await this.store.conversation.head(cfg.sessionId);
      }
    }

    let messages = await loadMessages(this.store, cfg.sessionId);
    let pendingAnswer = t.answered;
    const toolCalls: Record<string, number> = {}; // d11.7: per-tool call counts, names only
    const providerLabels: Record<string, number> = {}; // d11.8: provider CLI counts from Bash calls
    const loop = cfg.loop ?? CODING_PROFILE.loop;
    // A resumed turn goes on from what the dead engine's part of it did, so the self-check and the anti-churn
    // breaker fire as they would have in the live turn; an answered head is counted by the first iteration.
    const counted = t.resumed ? countTurn(inFlightTurn(effectiveEntries(await this.store.conversation.read(cfg.sessionId))), this.tools, loop) : null;
    let turns = counted ? counted.turns - (t.answered ? 1 : 0) : 0;
    let stopContinuations = 0;
    // Max-tokens recovery: a response cut off by the per-request output cap shouldn't be silently
    // accepted (a truncated answer or half-written file). Bounded so a persistently-too-large task
    // can't loop forever. Continues across the max-output-tokens boundary.
    let maxTokensRecoveries = 0;
    const maxTokensRecoveryLimit = 3;
    // The gateway's real input_tokens from the last request this turn — compaction's floor.
    let lastInputTokens = 0;
    // Completion self-check state. Steps aside when any Stop verifier is wired (that takes
    // precedence). Counts successful edits and whether the run ran a test/build/typecheck, so
    // it can nudge once if the run is about to finish having edited real code but never checked.
    const selfCheckOn = cfg.selfCheck !== false && !cfg.hooks?.has("Stop");
    const selfCheckMinEdits = cfg.selfCheckMinEdits ?? 3;
    const antiChurnOn = cfg.antiChurn !== false && !cfg.hooks?.has("Stop");
    let editsMade = counted?.editsMade ?? 0;
    let verifyObserved = counted?.verifyObserved ?? false;
    // A verification command RAN (matched the vocab), independent of whether it passed — the
    // observe mechanism's {ran} vs {passed} for telemetry checks.observe. verifyObserved is
    // {passed} (ran and not env-broken).
    let verifyRan = counted?.verifyRan ?? false;
    let selfCheckFired = false;
    // Anti-churn: edits-per-file this run, and whether the breaker has already fired once.
    const editsByFile = counted?.editsByFile ?? new Map<string, number>();
    let churnFired = false;
    // HOP telemetry run-state (only assembled at the finish point when cfg.telemetry is set).
    const startMs = Date.now();
    let verifierVerdict: VerifierVerdict | null = null;
    let outcome: RunResult | null = null;
    let thrownError: unknown;
    // Cross-repo handoff: correlationIds of received task requests we owe a reply to when
    // this run finishes, and the latest assistant text to send back as that reply.
    const owedReplies: string[] = [];
    let lastAssistantText = "";
    // Difficulty escalation: start on the cheapest rung; climb only after the current rung
    // fails the verifier `patience` times (lets a cheap model self-correct before we pay up).
    const ladder = cfg.escalation ?? [];
    const patience = Math.max(1, cfg.escalationPatience ?? 2);
    let escalationRung = 0;
    let rungBlocks = 0;
    let activeModel = ladder[0] ?? cfg.model;
    const maxStopContinuations = cfg.maxStopContinuations ?? Math.max(3, ladder.length * patience);

    // Proactive routing: a cheap classifier picks the rung to START on. Fail-safe to 0.
    // A resumed answer is already on record: the rung that would have made it is not asked for again.
    if (cfg.classifyStart && ladder.length > 1 && !t.answered && !preludePark) {
      const classifyModel = cfg.router?.resolve("classify") ?? ladder[0]!;
      const rung = await classifyStartRung({
        model_client: cfg.model_client,
        model: classifyModel,
        task: t.task,
        rungs: ladder.length,
        system: loop.classifierSystem,
        signal: cfg.signal,
      });
      if (rung > 0) {
        escalationRung = rung;
        activeModel = ladder[rung]!;
        log.info("classifier picked start rung", { rung, model: activeModel });
        metrics.increment("agent.classify_start", 1, { rung: String(rung) });
      }
    }
    log.info("run start", { model: activeModel, ladder: ladder.length, authorType: author.type });

    try {
    if (preludePark) throw preludePark;
    for (;;) {
      if (cfg.stepGate) await cfg.stepGate("model");
      if (cfg.signal?.aborted) {
        log.warn("run cancelled");
        outcome = "cancelled";
        parent = yield* this.finish("cancelled", turns, totalUsage, parent);
        return;
      }
      if (turns >= this.maxTurns) {
        log.warn("run hit max turns", { maxTurns: this.maxTurns });
        outcome = "max_turns";
        parent = yield* this.finish("max_turns", turns, totalUsage, parent);
        break;
      }
      // A resumed turn's first iteration starts from the answer the dead engine already persisted:
      // no model call, nothing compacted or nudged before it.
      const answered = pendingAnswer;
      pendingAnswer = undefined;
      if (!answered && cfg.budgetGate) {
        const pause = await cfg.budgetGate();
        if (pause) {
          log.info("run paused at its budget", { turns });
          metrics.increment("agent.budget_paused", 1, { model: activeModel });
          // Telemetry's frozen outcome set has no budget pause: a limit reached is a step budget, as max_turns is.
          outcome = "max_turns";
          parent = yield* this.finish("budget_paused", turns, totalUsage, parent, undefined, undefined, undefined, pause.reason);
          break;
        }
      }
      // Auto-compaction: summarize older turns before they overflow the window.
      if (!answered && cfg.contextWindow && cfg.compaction?.enabled !== false) {
        const preCompactCount = messages.length;
        const c = await maybeCompact(messages, this.systemPrompt, {
          contextWindow: cfg.contextWindow,
          maxOutputTokens: this.maxTokens,
          threshold: cfg.compaction?.threshold,
          keepRecentTurns: cfg.compaction?.keepRecentTurns,
          // The tool-schema block the char/4 estimate can't see, plus fixed request overhead.
          overheadTokens: this.toolSchemaTokens,
          // The gateway's real input count from the last request this turn — a lower bound on
          // true occupancy, so an optimistic char/4 estimate can't defer compaction past the
          // model's hard limit.
          knownFloorTokens: lastInputTokens,
          summarize: (older) => this.summarize(older),
          // PreCompact rides on the summarize seam, carrying the verbatim window about to be
          // replaced, so a host checkpoints exactly what is lost (memory v13 DESIGN §3).
          onCompactWindow: cfg.hooks?.has("PreCompact")
            ? async (older) => {
                this.compactions += 1;
                await cfg.hooks!.run(
                  { event: "PreCompact", trigger: "auto", messageCount: preCompactCount, transcript: renderTranscript(older), window: this.compactions },
                  this.hookCtx(),
                );
              }
            : undefined,
        });
        if (c.compacted) {
          messages = c.messages;
          if (!c.summary) {
            // microcompaction only (tool results cleared in-memory) — no boundary to persist
            log.info("microcompacted old tool results");
            metrics.increment("agent.microcompactions", 1, { model: cfg.model });
          } else {
          // Persist a boundary so the next load/resume starts from the summary, not the
          // whole DAG. The live run keeps the recent verbatim turns in `messages`; on
          // reload they fall under the summary — bounded context is the point.
          const ce = {
            type: "compact" as const,
            summary: c.summary ?? "",
            trigger: "auto" as const,
            replacedMessages: c.replaced ?? 0,
            ts: now(),
          };
          parent = (await this.store.conversation.append(cfg.sessionId, ce, parent)).uuid;
          await this.event("compact", { trigger: "auto", replaced: c.replaced ?? 0, summaryTokens: c.summaryTokens, ref: parent });
          yield { ...ce, uuid: parent };
          log.info("compacted context", {
            summaryTokens: c.summaryTokens,
            messages: messages.length,
          });
          metrics.increment("agent.compactions", 1, { model: cfg.model });
          if (cfg.hooks?.has("PostCompact")) await cfg.hooks.run({ event: "PostCompact", trigger: "auto", replaced: c.replaced ?? 0, summaryChars: (c.summary ?? "").length }, this.hookCtx());
          // memory v13 (DESIGN §3): after compaction the context is rebuilt from memory first.
          if (cfg.compaction?.onAfterCompact) {
            const rebuilt = await cfg.compaction.onAfterCompact(c.summary).catch((e) => {
              log.warn("after-compaction memory rebuild failed", { error: String((e as Error)?.message ?? e) });
              return undefined;
            });
            if (rebuilt?.trim()) {
              const ue: UserEvent = { type: "user", message: { role: "user", content: rebuilt }, author: SYSTEM, ts: now() };
              parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
              yield { ...ue, uuid: parent };
              messages.push({ role: "user", content: rebuilt });
              metrics.increment("agent.memory_rebuilds", 1);
            }
          }
          }
        }
      }

      turns++;
      metrics.increment("agent.turns", 1, { model: cfg.model });
      // memory v13 (F5): the periodic checkpoint is a host trigger, not a habit the model keeps.
      if (!answered && cfg.memoryCheckpoint && cfg.memoryCheckpoint.everyTurns > 0 && turns % cfg.memoryCheckpoint.everyTurns === 0 && (cfg.memoryCheckpoint.enabled?.() ?? true)) {
        const note = cfg.memoryCheckpoint.nudge(turns);
        const ue: UserEvent = { type: "user", message: { role: "user", content: note }, author: SYSTEM, ts: now() };
        parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
        yield { ...ue, uuid: parent };
        messages.push({ role: "user", content: note });
        log.info("memory checkpoint nudge", { turns });
        metrics.increment("agent.checkpoint_nudges", 1);
      }

      let result: ModelResult;
      const callStartMs = Date.now();
      const callId = crypto.randomUUID(); // names the model span; the gateway sees it in traceparent
      // Snapshot the tool set SENT: MCP servers may connect during the call, and the ledger must
      // record what the model saw, not what the registry holds afterwards.
      const toolSchemas = this.tools.schemas();
      try {
        if (answered) result = answered;
        else {
          const denied = cfg.modelFallback === "deny";
          const gen = cfg.model_client.stream({
            model: activeModel,
            system: this.systemPrompt,
            messages: [...messages], // snapshot — the model client never sees our mutable array
            tools: toolSchemas,
            maxTokens: this.maxTokens,
            signal: cfg.signal,
            trace: { stamp: this.stamp(), callId },
            ...(activeModel === cfg.model && cfg.modelFallbacks && !denied ? { fallbackModels: cfg.modelFallbacks } : {}),
            ...(denied ? { noFallback: true } : {}),
            ...(cfg.effort ? { effort: cfg.effort } : {}),
          });
          let finished = false;
          let announced = false;
          try {
            for (;;) {
              const step = await gen.next();
              if (step.done) {
                result = step.value;
                finished = true;
                break;
              }
              if (step.value.type === "model_switch") {
                // D-53 review I1: said when it happens, before the new model's first delta, and persisted at once, so a
                // cancel or a failed fallback stream still leaves the record
                announced = true;
                const fb = await this.switchTo(activeModel, step.value.to, step.value.code, step.value.reason, log);
                if (fb) {
                  parent = (await this.store.conversation.append(cfg.sessionId, fb, parent)).uuid;
                  await this.noteSwitch(fb, callId, log);
                  yield { ...fb, uuid: parent };
                }
                continue;
              }
              yield step.value;
            }
          } finally {
            if (!finished) await gen.return?.(undefined as never).catch(() => {});
          }
          // a model client that reports a fallback only on its result (no switch announced): said now, before the answer;
          // the main model answering after a fallback is said the same way (0.38.0)
          const fb =
            result!.fallback && !announced
              ? await this.switchTo(activeModel, result!.model, result!.fallback.code, result!.fallback.reason, log)
              : !result!.fallback && !announced
                ? await this.restoredTo(activeModel, log)
                : undefined;
          if (fb) {
            parent = (await this.store.conversation.append(cfg.sessionId, fb, parent)).uuid;
            await this.noteSwitch(fb, callId, log);
            yield { ...fb, uuid: parent };
          }
        }
      } catch (e) {
        if (e instanceof GatewayError && e.kind === "cancelled") {
          log.warn("run cancelled mid-stream");
          outcome = "cancelled";
          parent = yield* this.finish("cancelled", turns, totalUsage, parent);
          return;
        }
        const refusal = gatewayRefusal(e, activeModel, cfg.stamp?.hop, log, metrics);
        if (refusal) {
          outcome = "error";
          parent = yield* this.finish("error", turns, totalUsage, parent, undefined, refusal);
          return;
        }
        log.error("model call failed", { error: String(e) });
        metrics.increment("agent.errors", 1, { model: cfg.model });
        outcome = "error";
        thrownError = e;
        throw e;
      }

      // C1 §7.4: a trailing abuse marker never reaches the record, the next call's history or the person; its reason
      // rides the run's result.
      const marked = stripAbuseMarker(result!.message);
      if (marked.message !== result!.message) {
        result = { ...result!, message: marked.message };
        // One flag per turn: the first well-formed reason of the run.
        if (marked.reason) this.abuseReason ??= marked.reason;
        else log.warn("malformed abuse marker stripped; no flag raised");
      }
      // A model call is recorded once: a resumed answer was, by the engine that made it.
      if (!answered) {
        // The gateway's charge rides with the token counts (protocol 0.17.0): per call on the
        // assistant event, summed on the run's result.
        const callUsage = chargedUsage(result);
        totalUsage = addUsage(totalUsage, callUsage);
        // Real occupancy of the request just sent (input + cache), the floor for the NEXT
        // turn's compaction check. Cache-read counts against the window too.
        lastInputTokens =
          (result.usage.input_tokens ?? 0) +
          (result.usage.cache_read_input_tokens ?? 0) +
          (result.usage.cache_creation_input_tokens ?? 0);
        const asstEvt: AssistantEvent = {
          type: "assistant",
          message: result.message,
          usage: callUsage,
          stopReason: result.stopReason,
          model: result.model,
          ...(result.effort ? { effort: result.effort } : {}),
          ts: now(),
        };
        parent = (await this.store.conversation.append(cfg.sessionId, asstEvt, parent)).uuid;
        // The per-call ledger /usage reads: duration and the gateway's own compute units ride
        // with the token counts, so session cost is the meter's figure, not an estimate.
        // `ms` is the wall-clock time the run waited for this call, from issuing it to its result:
        // every gateway attempt, backoff and failover, and any host suspension, included. It is one
        // request's latency only when `attempts` is 1 (absent: the client does not count them).
        await this.store.logs.write(cfg.sessionId, "model", {
          ...this.stampFields(),
          callId,
          ref: parent,
          model: result.model,
          stopReason: result.stopReason,
          usage: result.usage,
          ms: Date.now() - callStartMs,
          tools: toolSchemas.length, // a changed tool set is a prompt-prefix change (cache miss cause)
          ...(result.computeUnits === undefined ? {} : { computeUnits: result.computeUnits }),
          ...(result.servingBackend ? { servingBackend: result.servingBackend } : {}),
          ...(result.traceId ? { traceId: result.traceId } : {}),
          ...(result.effort ? { effort: result.effort } : {}),
          ...(result.attempts === undefined ? {} : { attempts: result.attempts }),
        });
        yield { ...asstEvt, uuid: parent };
        messages.push(result.message);
      }

      const content = result.message.content as ContentBlock[];
      // The assistant entry this step's calls belong to (just appended, or the resumed head): it names their positions.
      const asstEntry = parent!;
      const toolUses = content.filter((b): b is ToolUseBlock => b.type === "tool_use");
      for (const tu of toolUses) {
        toolCalls[tu.name] = (toolCalls[tu.name] ?? 0) + 1;
        // d11.8: which infrastructure CLI a Bash call started with — a label, never the command
        if (tu.name === "Bash") {
          const cmd = (tu.input as { command?: unknown } | undefined)?.command;
          const label = typeof cmd === "string" ? providerOfCommand(cmd) : undefined;
          if (label) providerLabels[label] = (providerLabels[label] ?? 0) + 1;
        }
      }
      const asstText = (result.message.content as ContentBlock[])
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("");
      if (asstText.trim()) lastAssistantText = asstText.trim();
      if (toolUses.length === 0) {
        // D-49 (N3): the turn's end is a step too: a stop that began during the model call writes no nudge, Stop hook,
        // result or done after it; the next engine resumes from the answered head.
        if (cfg.stepGate) await cfg.stepGate("finish");
        // Output hit the per-request token cap: the answer was truncated mid-thought. Resume it
        // (splitting large outputs) instead of accepting the cut — up to a bounded number of times.
        if (result.stopReason === "max_tokens" && maxTokensRecoveries < maxTokensRecoveryLimit) {
          maxTokensRecoveries += 1;
          const note =
            "[Output limit] Your last response hit the output token limit and was cut off. Continue " +
            "exactly where you left off — no apology, no recap. If you're producing something large " +
            "(a file, a long list), split it into smaller pieces across multiple steps.";
          const ue: UserEvent = { type: "user", message: { role: "user", content: note }, author: SYSTEM, ts: now() };
          parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
          yield { ...ue, uuid: parent };
          messages.push({ role: "user", content: note });
          log.info("max_tokens recovery: resuming truncated output", { recoveries: maxTokensRecoveries });
          metrics.increment("agent.max_tokens_recovery", 1);
          continue;
        }

        // Inter-agent collaboration: drain peer messages. If any arrived while we were
        // working, inject them as author-tagged turns and continue instead of finishing.
        if (cfg.enablePeerMessages !== false) {
          const peers = await this.store.mailbox.drain(cfg.sessionId);
          if (peers.length > 0) {
            for (const pm of peers) {
              // A correlated peer message is a cross-repo task request: reply is owed to its
              // private correlationId channel when we finish. Frame it so the model reports back.
              const framed = frameHandoff({ ...pm, text: stripInvisible(pm.text).text });
              if (pm.correlationId) owedReplies.push(pm.correlationId);
              const ue: UserEvent = {
                type: "user",
                message: { role: "user", content: framed },
                author: pm.from,
                ts: now(),
              };
              parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
              yield { ...ue, uuid: parent };
              messages.push({ role: "user", content: framed });
              log.info("peer message injected", { from: pm.from.id ?? pm.from.type, handoff: Boolean(pm.correlationId) });
              metrics.increment("agent.peer_messages", 1);
            }
            continue;
          }
        }

        // Interactive steering that arrived while the agent was wrapping up (produced no tool call
        // this turn): inject and keep going instead of finishing — the "picked up before the next
        // loop" behaviour, at the one boundary the mid-loop fold above can't reach. Prev turn is
        // assistant text here, so a fresh user turn keeps alternation valid.
        if (cfg.drainSteering) {
          const steers = cfg.drainSteering().map((s) => s.trim()).filter(Boolean);
          if (steers.length > 0) {
            for (const steer of steers) {
              const ue: UserEvent = { type: "user", message: { role: "user", content: steer }, author, ts: now() };
              parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
              yield { ...ue, uuid: parent };
              messages.push({ role: "user", content: steer });
            }
            log.info("user steer injected at finish", { count: steers.length });
            metrics.increment("agent.steer", steers.length, { at: "finish" });
            continue;
          }
        }

        // Background-task watcher: surface finished/failed/prompt-stalled tasks the agent started,
        // so it doesn't wrap up while a task it launched is unresolved (or silently hung on input).
        if (cfg.drainBackgroundNotifications) {
          const notes = cfg.drainBackgroundNotifications();
          if (notes.length > 0) {
            for (const text of notes) {
              const ue: UserEvent = { type: "user", message: { role: "user", content: text }, author: SYSTEM, ts: now() };
              parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
              yield { ...ue, uuid: parent };
              messages.push({ role: "user", content: text });
            }
            log.info("background notifications injected at finish", { count: notes.length });
            metrics.increment("agent.bg_notifications", notes.length);
            continue;
          }
        }

        // Async event inbox at the finish point: pending events continue the run; with a wait
        // policy (-p wait-all), park for the next event while work this run started is still
        // live — a run must not end with its own background work unresolved. Parked before the
        // Stop verifier on purpose: a pending result may change what "done" looks like.
        if (cfg.inbox) {
          if (cfg.inbox.size() === 0 && cfg.backgroundWait?.hasLiveWork() && !cfg.signal?.aborted) {
            const maxWaitMs = cfg.backgroundWait.maxWaitMs ?? 300_000;
            log.info("parking for background events", { maxWaitMs });
            metrics.increment("agent.bg_park", 1);
            await waitForEvent(cfg.inbox, maxWaitMs, cfg.signal);
          }
          const events = cfg.inbox.drain();
          if (events.length > 0) {
            const text = renderEvents(events, { incognito: cfg.memory === "incognito" });
            const ue: UserEvent = { type: "user", message: { role: "user", content: text }, author: SYSTEM, ts: now() };
            parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
            yield { ...ue, uuid: parent };
            messages.push({ role: "user", content: text });
            log.info("inbox events injected at finish", {
              count: events.length,
              ids: events.map((e) => e.id),
            });
            metrics.increment("agent.inbox_events", events.length, { at: "finish" });
            continue;
          }
        }

        // Stop hooks (verifier loop): a hook may block "done" and force a correction.
        if (cfg.hooks?.has("Stop") && stopContinuations < maxStopContinuations) {
          // D-49 (N6): the hooks are a step (a command hook runs in the sandbox, the verifier is a child); a stop that
          // began while they ran writes nothing after them.
          if (cfg.stepGate) await cfg.stepGate("hook");
          const results = await cfg.hooks.run({ event: "Stop", numTurns: turns }, this.hookCtx());
          if (cfg.stepGate) await cfg.stepGate("finish");
          // Stamp the agent-verifier verdict for telemetry even when it passes (allows without
          // blocking). The last verdict seen is the finishing one — a FAIL that blocks is later
          // overwritten by the PASS the loop eventually reaches.
          const v = results.find((r) => r.verdict)?.verdict;
          if (v) verifierVerdict = v;
          const blocker = results.find((r) => r.block);
          if (blocker) {
            stopContinuations += 1;
            if (cfg.hooks?.has("StopFailure")) {
              await cfg.hooks.run({ event: "StopFailure", reason: blocker.reason ?? "stop hook blocked", ...(v ? { verdict: v } : {}), continuations: stopContinuations }, this.hookCtx());
            }
            // Climb the difficulty ladder, but only once the current rung has failed the
            // verifier `patience` times — a cheap model often fixes its own mistake from
            // the test feedback, so give it a couple of shots before paying for a stronger one.
            rungBlocks += 1;
            let escNote = "";
            if (rungBlocks >= patience && escalationRung < ladder.length - 1) {
              escalationRung += 1;
              rungBlocks = 0;
              const escalatedFrom = activeModel;
              activeModel = ladder[escalationRung]!;
              escNote = ` Escalating to a stronger model (${activeModel}) after ${patience} failed ${patience === 1 ? "attempt" : "attempts"}.`;
              log.info("escalating model after verifier block", { to: activeModel, rung: escalationRung });
              metrics.increment("agent.escalations", 1, { to: activeModel });
              // The cheaper model wasn't good enough and we climbed — the highest-value feedback datum
              // (a direct comparative outcome). Fire-and-forget so it never affects this run.
              cfg.model_client.postFeedback?.({
                model: escalatedFrom,
                task_type: loop.taskType,
                outcome: "escalated",
                escalated_to: activeModel,
              });
            }
            const note = `[Verification] ${blocker.reason ?? "Not done yet — keep going."}${escNote}`;
            log.info("stop blocked by hook; continuing", { reason: blocker.reason, stopContinuations });
            metrics.increment("agent.stop_continuations", 1, { model: activeModel });
            const ue: UserEvent = {
              type: "user",
              message: { role: "user", content: note },
              author: SYSTEM,
              ts: now(),
            };
            parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
            yield { ...ue, uuid: parent };
            messages.push({ role: "user", content: note });
            continue;
          }
        }
        // Completion self-check (default-on, one-shot): a run that edited real code but never
        // ran a test/build/typecheck gets a single nudge to verify-or-admit before finishing.
        // Edit-gated + one-shot, so trivial and already-verified runs pay nothing.
        if (selfCheckOn && !selfCheckFired && editsMade >= selfCheckMinEdits && !verifyObserved) {
          selfCheckFired = true;
          const note = loop.selfCheckNudge(editsMade, cfg.verifyHint);
          log.info("completion self-check fired", { editsMade });
          metrics.increment("agent.self_check", 1);
          const ue: UserEvent = {
            type: "user",
            message: { role: "user", content: note },
            author: SYSTEM,
            ts: now(),
          };
          parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
          yield { ...ue, uuid: parent };
          messages.push({ role: "user", content: note });
          continue;
        }

        // Cross-repo handoff: answer any task requests received this run on their private
        // correlationId channel, so the calling agent (blocked in HandoffTask) unblocks.
        for (const correlationId of owedReplies) {
          await postHandoffReply(this.store, cfg.agentId, correlationId, lastAssistantText);
          log.info("handoff reply sent", { correlationId });
        }
        owedReplies.length = 0;
        await this.store.registry.patchSession(cfg.sessionId, { head: parent, status: "idle" });
        log.info("run done", {
          turns,
          inputTokens: totalUsage.input_tokens,
          outputTokens: totalUsage.output_tokens,
        });
        outcome = "success";
        parent = yield* this.flushSide(this.side.drain(), parent);
        parent = yield* this.finish("success", turns, totalUsage, parent);
        break;
      }

      // Execute tools — read-only calls run concurrently; if any mutates, serialize
      // to preserve ordering and avoid write races. Results persist/yield in order.
      // A tool may classify per CALL (Agent with read_only children can fan out safely).
      metrics.increment("agent.tool_calls", toolUses.length, { model: cfg.model });
      const allReadOnly = toolUses.every((tu) => {
        const tool = this.tools.get(tu.name);
        if (!tool) return false;
        return tool.isCallReadOnly?.(tu.input) ?? tool.readOnly;
      });
      // D-48 I2: a message that gives two calls one id is refused whole, at ingest: none of its calls runs.
      const duplicated = duplicateIds(toolUses).size > 0;
      if (duplicated) {
        log.warn("model gave duplicate tool_use ids; none of the message's calls runs", { ids: [...duplicateIds(toolUses)] });
        metrics.increment("agent.duplicate_tool_use_ids", 1, { model: cfg.model });
      }
      // Each step's results are persisted as soon as it ends, so a park (D-48) or a stop at the gate (D-49) at the
      // next call keeps what already ran.
      const steps = allReadOnly && toolUses.length > 1 && !duplicated ? [toolUses] : toolUses.map((tu) => [tu]);
      const trEvts: ToolResultEvent[] = [];
      const toolResults: ToolResultBlock[] = [];
      for (const step of steps) {
        if (cfg.stepGate) await cfg.stepGate("tool");
        const work = Promise.all(step.map((tu) => (duplicated ? Promise.resolve(duplicateRefusal(tu)) : this.executeTool(tu, { toolUseId: tu.id, entry: asstEntry, index: content.indexOf(tu) }, author, log))));
        // A sub-agent's lifecycle and its forwarded events arrive while the Agent tool blocks;
        // they go out as they happen, not when the tool returns.
        for await (const side of this.side.until(work)) parent = yield* this.flushSide([side], parent);
        for (const raw of await work) {
          trEvts.push(raw);
          const persisted = await this.appendToolResult(raw, parent);
          const trEvt = persisted.event;
          parent = persisted.uuid;
          yield { ...trEvt, uuid: parent };
          toolResults.push({
            type: "tool_result",
            tool_use_id: trEvt.toolUseId,
            content: trEvt.blocks ?? trEvt.content,
            is_error: trEvt.isError,
          });
        }
      }

      // Verification signals for the completion self-check and the anti-churn breaker: count
      // successful edits (total and per-file) and note whether a real check command ran.
      if (selfCheckOn || antiChurnOn) {
        for (const tu of toolUses) {
          // Capability tags, not tool names: a profile with a different toolset keeps
          // these signals (name matching silently disabled them for renamed tools).
          const tool = this.tools.get(tu.name);
          if (tool?.edits) {
            const r = trEvts.find((e) => e.toolUseId === tu.id);
            if (r && !r.isError) {
              editsMade += 1;
              const path = String((tu.input as { path?: unknown }).path ?? "");
              if (path) editsByFile.set(path, (editsByFile.get(path) ?? 0) + 1);
            }
          } else if (tool?.executes && loop.verifyCommandRe) {
            const cmd = String((tu.input as { command?: unknown }).command ?? "");
            if (loop.verifyCommandRe.test(cmd)) {
              const r = trEvts.find((e) => e.toolUseId === tu.id);
              if (r) verifyRan = true;
              // A check that couldn't actually run (missing deps/interpreter) isn't verification.
              if (r && !(loop.envBrokenRe?.test(r.content) ?? false)) verifyObserved = true;
            }
          }
        }
      }

      // Mid-loop anti-churn breaker: once a single file crosses the edit threshold with no
      // verification in between, inject one nudge to commit-and-stop. Unlike the completion
      // self-check, this fires DURING the loop, so it can interrupt an in-progress doubt spiral.
      let churnNote: string | null = null;
      if (antiChurnOn && !churnFired) {
        for (const [path, n] of editsByFile) {
          if (n >= loop.churnThreshold) {
            churnFired = true;
            churnNote = loop.antiChurnNudge(path, n);
            log.info("anti-churn breaker fired", { path, edits: n });
            metrics.increment("agent.anti_churn", 1);
            break;
          }
        }
      }

      // Condense oversized tool outputs (a cheap side-call) before they enter the model's context.
      // The full result was already persisted + yielded above; only the copy the model sees shrinks,
      // saving cost and keeping the main context (and its cache) small. Errors are left intact.
      if (cfg.condense) {
        for (const tr of toolResults) {
          if (!tr.is_error && typeof tr.content === "string" && tr.content.length > cfg.condense.threshold) {
            tr.content = await this.condenseOutput(tr.content, cfg.condense.model, log);
          }
        }
      }
      const turnContent = toolResults as ContentBlock[];
      if (churnNote) turnContent.push({ type: "text", text: churnNote });
      // Interactive steering typed mid-run: fold it into this same user turn so it reaches the model
      // on the very next step (role alternation stays valid — it rides with the tool results, exactly
      // like churnNote). Each steer is also persisted + yielded so the transcript shows what the user
      // injected and a resume replays it; loadMessages folds a user event that trails tool results
      // back into one turn, so live context and reloaded context match.
      if (cfg.drainSteering) {
        for (const raw of cfg.drainSteering()) {
          const steer = raw.trim();
          if (!steer) continue;
          const ue: UserEvent = { type: "user", message: { role: "user", content: steer }, author, ts: now() };
          parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
          yield { ...ue, uuid: parent };
          turnContent.push({ type: "text", text: steer });
          log.info("user steer injected mid-loop");
          metrics.increment("agent.steer", 1, { at: "midloop" });
        }
      }
      // Peer messages that arrived while tools ran: the same fold as steering — a teammate's
      // message reaches the model between tool rounds, not at the end of the run. Correlated
      // handoffs register their owed reply exactly as the finish-boundary drain does.
      if (cfg.enablePeerMessages !== false) {
        const peers = await this.store.mailbox.drain(cfg.sessionId);
        for (const pm of peers) {
          const framed = frameHandoff(pm);
          if (pm.correlationId) owedReplies.push(pm.correlationId);
          const ue: UserEvent = { type: "user", message: { role: "user", content: framed }, author: pm.from, ts: now() };
          parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
          yield { ...ue, uuid: parent };
          turnContent.push({ type: "text", text: framed });
          log.info("peer message injected mid-loop", { from: pm.from.id ?? pm.from.type });
          metrics.increment("agent.peer_messages", 1);
        }
      }
      // Async events that arrived while tools ran: fold the batch into this same turn (rides
      // with the tool results like steering, so no extra message and the cache prefix holds).
      // The model reacts on the very next step — or ignores it and keeps working.
      if (cfg.inbox && cfg.inbox.size() > 0) {
        const events = cfg.inbox.drain();
        const text = renderEvents(events, { incognito: cfg.memory === "incognito" });
        const ue: UserEvent = { type: "user", message: { role: "user", content: text }, author: SYSTEM, ts: now() };
        parent = (await this.store.conversation.append(cfg.sessionId, ue, parent)).uuid;
        yield { ...ue, uuid: parent };
        turnContent.push({ type: "text", text });
        log.info("inbox events injected mid-loop", {
          count: events.length,
          ids: events.map((e) => e.id),
        });
        metrics.increment("agent.inbox_events", events.length, { at: "midloop" });
      }
      messages.push({ role: "user", content: turnContent });
    }
    } catch (e) {
      if (e instanceof SafetyParkSignal) {
        // §10 safety edge hit headless: END the run as needs_approval and hand the pending action
        // to the host (for the hop-run-result-v1 artifact). The finally emits d11.3 needs_approval.
        outcome = "needs_approval";
        log.info("run parked for approval", { reason: e.reason });
        metrics.increment("agent.needs_approval", 1, { reason: e.reason });
        parent = yield* this.finish("needs_approval", turns, totalUsage, parent, { command: e.command, reason: e.reason, toolUseId: e.call.toolUseId, index: e.call.index, ...e.shown, ...(e.undecided ?? {}), ...(e.why ? { why: e.why } : {}) });
      } else {
        // A call outside the turn's own model call (the compaction summary) met the same gateway refusal: the run ends
        // as the same typed error. The turn's own call never reaches here typed: it ended above.
        const refusal = gatewayRefusal(e, activeModel, cfg.stamp?.hop, log, metrics);
        if (!refusal) throw e;
        outcome = "error";
        parent = yield* this.finish("error", turns, totalUsage, parent, undefined, refusal);
      }
    } finally {
      this.askSpend = null;
      // Finalize on EVERY exit — success, cancel, max-turns, or a thrown model error.
      // Previously only the success branch reset status/head and answered owed handoffs,
      // so a cancelled or errored run left the session advertised "active" forever (a
      // phantom live editor that HandoffTask routing trusts) and left peers blocked in
      // HandoffTask waiting out their full timeout. Idempotent: owedReplies is already
      // empty and the patch already applied on the success path.
      for (const correlationId of owedReplies) {
        await postHandoffReply(this.store, cfg.agentId, correlationId, lastAssistantText).catch(() => {});
      }
      owedReplies.length = 0;
      await this.store.registry.patchSession(cfg.sessionId, { head: parent, status: "idle" }).catch(() => {});
      // Side events raised after the run's last flush (a background child starting while this run
      // finishes) would die in this run's queue: once unsubscribed they go back through the bus,
      // which now finds no running loop, persists the persisted kinds at the head and tells the
      // idle listeners, in the order they arrived.
      unsubscribe?.();
      if (cfg.events) for (const e of this.side.drain()) cfg.events.emit(cfg.sessionId, e);
      // A peer message that arrived after this run's last mailbox read (the window a server's
      // `send` can hit while the loop shuts down) stays in a top-level session's mailbox for its
      // next run or its idle poller. A sub-agent never runs again, so its late mail goes to the
      // session that delegated it, marked as such, instead of waiting forever.
      if (cfg.parent && cfg.enablePeerMessages !== false) {
        const late = await this.store.mailbox.drain(cfg.sessionId).catch(() => []);
        for (const pm of late) {
          await this.store.mailbox
            .post(cfg.parent.sessionId, { ...pm, toSession: cfg.parent.sessionId, text: `[sent to sub-agent ${cfg.sessionId.slice(0, 8)} after it finished] ${pm.text}` })
            .catch(() => undefined);
        }
      }

      // HOP telemetry Capture (D11.2): emit one content-free run-outcome at the finish point.
      // `outcome` is null only when the generator was abandoned before any terminal result — no
      // outcome to report, so skip. Fire-and-forget: never throws, never blocks the caller.
      if (cfg.telemetry && outcome) {
        // A clean finish that parked a question for the person is not a success (F8).
        const recorded: RunResult = outcome === "success" && cfg.telemetry.parked?.() ? "parked" : outcome;
        try {
          cfg.telemetry.emit(
            buildRunOutcome({
              hop: cfg.telemetry.hop,
              repo: cfg.telemetry.repo,
              model: activeModel,
              tier: cfg.telemetry.resolveTier?.(activeModel),
              role: cfg.telemetry.role,
              runId: cfg.sessionId,
              parentRunId: cfg.telemetry.parentRunId,
              memoriesInjected: cfg.telemetry.memoriesInjected?.(),
              memoryProjection: cfg.telemetry.memoryProjection?.(),
              toolCalls,
              labels: providerLabels,
              sandbox: cfg.sandbox,
              taskType: cfg.telemetry.taskType ?? loop.taskType,
              sourceRef: cfg.telemetry.sourceRef,
              runResult: recorded,
              failureClass: classifyFailure(recorded, thrownError),
              tokens: {
                input: totalUsage.input_tokens ?? 0,
                output: totalUsage.output_tokens ?? 0,
                cacheRead: totalUsage.cache_read_input_tokens ?? 0,
                cacheCreation: totalUsage.cache_creation_input_tokens ?? 0,
              },
              wallMs: Date.now() - startMs,
              turns,
              checks: {
                selfCheckFired,
                antiChurnFired: churnFired,
                observeRan: verifyRan,
                observePassed: verifyObserved,
                agentVerdict: verifierVerdict,
              },
              occurredAt: now(),
            }),
          );
        } catch (e) {
          log.warn("telemetry emit failed (ignored)", { error: String(e) });
        }
      }
    }
  }

  /**
   * Persistent-worker loop — the missing piece that lets an idle agent pick up cross-repo work.
   * Stays alive, polls this session's mailbox, and processes each incoming handoff/peer message
   * autonomously (as its own run), then reports back on the handoff's private channel. Marks the
   * session `listening` while waiting — a live-routable status (so HandoffTask routes here instead
   * of dispatching a throwaway) heartbeated to keep the freshness guard satisfied — and `active`
   * while processing. Runs until `signal` aborts. Yields the live event stream for observability.
   */
  async *listen(opts: {
    signal: AbortSignal;
    pollMs?: number;
    /** Process the mail already queued (plus any that arrives while processing), then return
     *  instead of waiting — the auto-wake mode: SendMessage to a dead session spawns this. */
    once?: boolean;
  }): AsyncGenerator<EngineEvent, void, void> {
    await this.init();
    const { cfg } = this;
    const pollMs = opts.pollMs ?? 1500;
    const log = (cfg.logger ?? silentLogger).child({
      sessionId: cfg.sessionId,
      agentId: cfg.agentId,
      mode: "listen",
    });
    await this.store.registry.patchSession(cfg.sessionId, { status: "listening" });
    log.info("listening for handoffs");
    let idleSince: number | null = null;
    try {
      while (!opts.signal.aborted) {
        const peers = await this.store.mailbox.drain(cfg.sessionId);
        if (peers.length === 0) {
          if (opts.once) return; // woke, drained, done — the whole point of once
          // TeammateIdle: once per idle stretch, when the worker first finds nothing to do.
          if (!idleSince) {
            idleSince = Date.now();
            if (cfg.hooks?.has("TeammateIdle")) await cfg.hooks.run({ event: "TeammateIdle", idleMs: 0 }, this.hookCtx());
          }
          // Heartbeat: bump updatedAt so HandoffTask's freshness guard keeps seeing us as live.
          await this.store.registry.patchSession(cfg.sessionId, { status: "listening" });
          await interruptibleSleep(pollMs, opts.signal);
          continue;
        }
        idleSince = null;
        for (const pm of peers) {
          // Process each drained message as its own run, seeded from the (framed) message and
          // authored by the sender. A second message arriving mid-run is caught by run()'s own
          // finish-drain, so nothing is lost and this repo never has two concurrent editors.
          let lastText = "";
          for await (const ev of this.run({ text: frameHandoff(pm), author: pm.from })) {
            if (ev.type === "assistant") {
              const c = ev.message.content;
              const t =
                typeof c === "string"
                  ? c
                  : c.map((b) => (b.type === "text" ? b.text : "")).join("");
              if (t.trim()) lastText = t.trim();
            }
            yield ev;
          }
          if (pm.correlationId) {
            await postHandoffReply(this.store, cfg.agentId, pm.correlationId, lastText);
            log.info("handoff reply sent (listen)", { correlationId: pm.correlationId });
          }
        }
        await this.store.registry.patchSession(cfg.sessionId, { status: "listening" });
      }
    } finally {
      await this.store.registry.patchSession(cfg.sessionId, { status: "idle" });
      log.info("listen loop stopped");
    }
  }

  /**
   * Shrink a large tool output with a cheap side-model. Preserves errors and directly-relevant lines
   * verbatim; drops boilerplate/bulk. Fail-safe: on any error returns a head+tail truncation, so a
   * condense failure never loses the whole output or breaks the run.
   */
  private async condenseOutput(text: string, model: string, log: Logger): Promise<string> {
    try {
      const gen = this.cfg.model_client.stream({
        trace: { stamp: this.stamp(), callId: `summarize:${this.compactions + 1}` },
        model,
        system: (this.cfg.loop ?? CODING_PROFILE.loop).condenserSystem,
        messages: [{ role: "user", content: text }],
        maxTokens: 1024,
        effort: SIDE_CALL_EFFORT,
        signal: this.cfg.signal,
      });
      let r = await gen.next();
      while (!r.done) r = await gen.next();
      const c = r.value.message.content;
      const out = typeof c === "string" ? c : c.map((b) => (b.type === "text" ? b.text : "")).join("");
      if (out.trim()) {
        this.cfg.metrics?.increment("agent.condense", 1);
        return out;
      }
    } catch (e) {
      log.warn("condense failed; truncating", { error: (e as Error).message });
    }
    const half = 4000;
    return `${text.slice(0, half)}\n\n…[${text.length} chars total; middle elided]…\n\n${text.slice(-half)}`;
  }

  /**
   * Summarize older turns for compaction, via the (optionally cheaper) model. Structured
   * sections resume measurably better than freeform prose; the live
   * todo list is appended verbatim afterward — plans are anchor state, never summarized.
   */
  private async summarize(older: Message[], instructions?: string): Promise<string> {
    const { cfg } = this;
    const focus = instructions?.trim()
      ? `\n\nPay special attention to, and preserve in detail: ${instructions.trim()}`
      : "";
    const gen = cfg.model_client.stream({
      model: cfg.compaction?.model ?? cfg.router?.resolve("summarize") ?? cfg.model,
      system: (cfg.loop ?? CODING_PROFILE.loop).summarizerSystem + focus,
      messages: [{ role: "user", content: `Summarize this transcript:\n\n${renderTranscript(older)}` }],
      maxTokens: 1536,
      effort: SIDE_CALL_EFFORT,
      signal: cfg.signal,
    });
    let r = await gen.next();
    while (!r.done) r = await gen.next();
    const content = r.value.message.content;
    const text =
      typeof content === "string"
        ? content
        : content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const plan = this.cfg.planSnapshot?.() ?? null;
    return plan ? `${text}\n\n## Current plan (verbatim, resume from here)\n${plan}` : text;
  }

  /**
   * Manually compact the session now (the `/compact` command). Summarizes the whole
   * current context and appends a boundary, so the next turn reloads from the summary.
   * Returns null when there's nothing to compact (already at/near a boundary).
   */
  async compact(instructions?: string): Promise<{ summary: string; replaced: number } | null> {
    await this.init();
    const { cfg } = this;
    const messages = await loadMessages(this.store, cfg.sessionId);
    if (messages.length < 2) return null;
    // The same host seams as an automatic compaction (memory v13 DESIGN §3): the verbatim window
    // goes to PreCompact before it is summarised away, and the context is rebuilt from memory
    // after, as a system-authored turn behind the boundary so the next run loads it.
    if (cfg.hooks?.has("PreCompact")) {
      this.compactions += 1;
      await cfg.hooks.run(
        { event: "PreCompact", trigger: "manual", messageCount: messages.length, transcript: renderTranscript(messages), window: this.compactions },
        this.hookCtx(),
      );
    }
    let summary: string;
    try {
      summary = await this.summarize(messages, instructions);
    } catch (e) {
      // The same typed refusal a run ends with, for the host to show (`/compact` has no run to end).
      const refusal = gatewayRefusal(e, cfg.model, cfg.stamp?.hop, cfg.logger ?? silentLogger, cfg.metrics ?? noopMetrics);
      throw refusal ? new ModelAccessError(refusal) : e;
    }
    let parent = await this.store.conversation.head(cfg.sessionId);
    const ce = {
      type: "compact" as const,
      summary,
      trigger: "manual" as const,
      replacedMessages: messages.length,
      ts: now(),
    };
    parent = (await this.store.conversation.append(cfg.sessionId, ce, parent)).uuid;
    await this.event("compact", { trigger: "manual", replaced: messages.length, ref: parent });
    if (cfg.hooks?.has("PostCompact")) await cfg.hooks.run({ event: "PostCompact", trigger: "manual", replaced: messages.length, summaryChars: summary.length }, this.hookCtx());
    if (cfg.compaction?.onAfterCompact) {
      const rebuilt = await cfg.compaction.onAfterCompact(summary).catch((e) => {
        (cfg.logger ?? silentLogger).warn("after-compaction memory rebuild failed", { error: String((e as Error)?.message ?? e) });
        return undefined;
      });
      if (rebuilt?.trim()) {
        const ue: UserEvent = { type: "user", message: { role: "user", content: rebuilt }, author: SYSTEM, ts: now() };
        await this.store.conversation.append(cfg.sessionId, ue, parent);
        (cfg.metrics ?? noopMetrics).increment("agent.memory_rebuilds", 1);
      }
    }
    return { summary, replaced: messages.length };
  }

  /** Summary compactions this session (automatic and manual), the PreCompact window ordinal. */
  private compactions = 0;

  private hookCtx(): HookContext {
    return { sessionId: this.cfg.sessionId, agentId: this.cfg.agentId, cwd: this.cfg.cwd, ...(this.currentRun ? { runId: this.currentRun } : {}), ...(this.cfg.signal ? { signal: this.cfg.signal } : {}) };
  }

  /**
   * Tear the session down: fire SessionEnd hooks. The host (CLI/server) calls this when
   * the user exits or clears — the engine can't know when a session is "done" on its own.
   * Idempotent and best-effort; a failing hook never throws to the caller.
   */
  async end(reason: SessionEndInput["reason"] = "exit"): Promise<void> {
    const { cfg } = this;
    if (!cfg.hooks?.has("SessionEnd")) return;
    try {
      await cfg.hooks.run({ event: "SessionEnd", reason }, this.hookCtx());
    } catch {
      // best-effort teardown
    }
  }

  /** The `tool_started` marker, before the tool's effect can happen. `appendEvent` resolves once it is
   *  durable where the backend can resume (the remote store: on its acknowledgement), and a refusal
   *  (a lost lease) throws here, so the tool does not run. */
  private async markStarted(tu: ToolUseBlock, at: CallAt): Promise<void> {
    if (!this.store.appendEvent) return;
    // Stamped like every record of the run (the file backend keeps it in the events channel). The position names the
    // call even when its provider id repeats (D-48 round 1).
    await this.store.appendEvent(this.cfg.sessionId, "tool_started", { ...this.stampFields(), toolUseId: tu.id, name: tu.name, entry: at.entry, index: at.index, ts: now() });
  }

  /**
   * A call's durable records (review R5): `spend`, its gateway charge, as a `tool_spend` event the moment it is
   * reported, at most once per call, and the turn's (a resumed engine adds those of the turn it continues); `journal`,
   * the tool's own notes (`tool_journal`), so a call whose engine died can be reconciled without repeating its effect.
   */
  private callRecords(tu: ToolUseBlock): Pick<ToolContext, "spend" | "journal"> {
    const append = this.store.appendEvent?.bind(this.store);
    const read = this.store.readEvents?.bind(this.store);
    const sessionId = this.cfg.sessionId;
    // the turn's at once (a tool that does not await it still counts), at most once per call; durable when it resolves
    const record = (usage: Usage, once?: string): Promise<void> => {
      this.askSpend?.(usage);
      return append ? append(sessionId, "tool_spend", { ...this.stampFields(), toolUseId: tu.id, name: tu.name, usage, ...(once ? { once } : {}), ts: now() }).then(() => undefined) : Promise.resolve();
    };
    const spend = (usage: Usage, opts?: { once?: string }): Promise<void> => {
      const once = opts?.once;
      if (once === undefined) {
        if (this.spentCalls.has(tu.id)) return Promise.resolve();
        this.spentCalls.add(tu.id);
        return record(usage);
      }
      // keyed across the session: what this engine and any engine before it recorded under the key (review R5b)
      return (async () => {
        if (!this.spentOnce) this.spentOnce = new Set(((await read?.(sessionId, "tool_spend")) ?? []).map((e) => e.once).filter((k): k is string => typeof k === "string"));
        if (this.spentOnce.has(once)) return;
        this.spentOnce.add(once);
        this.spentCalls.add(tu.id);
        await record(usage, once);
      })();
    };
    if (!append || !read) return { spend };
    return {
      spend,
      journal: {
        append: async (data) => {
          await append(sessionId, "tool_journal", { ...this.stampFields(), toolUseId: tu.id, name: tu.name, data, ts: now() });
        },
        read: async () =>
          (await read(sessionId, "tool_journal"))
            .filter((e) => e.name === tu.name && typeof e.toolUseId === "string")
            .map((e) => ({ toolUseId: e.toolUseId as string, data: (e.data ?? {}) as Record<string, unknown> })),
      },
    };
  }

  /** The preflight carry kept for a call (`tool_preflight`), for one approved from its park. */
  private async carriedPreflight(toolUseId: string): Promise<Record<string, unknown> | undefined> {
    const kept = ((await this.store.readEvents?.(this.cfg.sessionId, "tool_preflight")) ?? []).filter((e) => e.toolUseId === toolUseId).at(-1);
    return kept && typeof kept.carry === "object" && kept.carry !== null ? (kept.carry as Record<string, unknown>) : undefined;
  }

  /** The charges of `entries`' tool calls already on record (`tool_spend`), for a resumed turn's usage. */
  private async recordedSpend(entries: ConversationEntry[]): Promise<Usage> {
    const ids = new Set<string>();
    for (const e of entries) if (e.payload.type === "assistant") for (const b of e.payload.message.content as ContentBlock[]) if (b.type === "tool_use") ids.add(b.id);
    const events = (await this.store.readEvents?.(this.cfg.sessionId, "tool_spend")) ?? [];
    return events.filter((e) => typeof e.toolUseId === "string" && ids.has(e.toolUseId)).reduce<Usage>((u, e) => addUsage(u, e.usage as unknown as Usage), emptyUsage());
  }

  /** A started call's reconciliation on resume (`Tool.recover`), as its result. */
  private async recoverTool(tu: ToolUseBlock, tool: Tool, log: Logger): Promise<ToolResultEvent> {
    const { cfg } = this;
    // a charge the dead engine recorded is already the turn's (resumeTurn): it is never recorded or counted again
    for (const e of (await this.store.readEvents?.(cfg.sessionId, "tool_spend")) ?? []) if (typeof e.toolUseId === "string") this.spentCalls.add(e.toolUseId);
    let res: ToolResult;
    try {
      res = await tool.recover!(tu.input, {
        cwd: cfg.cwd,
        roots: cfg.roots ?? [cfg.cwd],
        ...(cfg.signal ? { signal: cfg.signal } : {}),
        sessionId: cfg.sessionId,
        ...(this.currentRun ? { runId: this.currentRun } : {}),
        exec: cfg.exec,
        toolUseId: tu.id,
        ...this.callRecords(tu),
      });
    } catch (e) {
      log.warn("resume: a tool's recovery failed", { tool: tu.name, toolUseId: tu.id, error: (e as Error).message });
      return { type: "tool_result", toolUseId: tu.id, toolName: tu.name, content: `${INTERRUPTED_TOOL_RESULT}\n(its recovery failed: ${(e as Error).message.slice(0, 200)})`, isError: true, ts: now() };
    }
    const display = this.drawable(res.meta?.display, res.meta?.mcpApp, tu.id);
    const raw = res.content;
    const content = res.meta?.displayText ?? (typeof raw === "string" ? raw : summarizeBlocks(raw));
    return { type: "tool_result", toolUseId: tu.id, toolName: tu.name, content, ...(typeof raw === "string" ? {} : { blocks: raw }), ...(display ? { display } : {}), isError: res.isError ?? false, ts: now() };
  }

  /** Persists a tool result. One too large for the session store becomes an error result the model
   *  can act on, persisted in its place; any other failure propagates. */
  private async appendToolResult(trEvt: ToolResultEvent, parent: string | null): Promise<{ event: ToolResultEvent; uuid: string }> {
    try {
      return { event: trEvt, uuid: (await this.store.conversation.append(this.cfg.sessionId, trEvt, parent)).uuid };
    } catch (e) {
      if (!(e instanceof EventTooLargeError)) throw e;
      const mib = (bytes: number) => Number((bytes / 2 ** 20).toFixed(2));
      const event: ToolResultEvent = {
        type: "tool_result",
        toolUseId: trEvt.toolUseId,
        toolName: trEvt.toolName,
        content: `the tool's result of ${mib(e.bytes)} MiB exceeds the session store's event limit of ${mib(e.limit)} MiB; read a smaller range or write it to a file`,
        isError: true,
        ts: now(),
      };
      return { event, uuid: (await this.store.conversation.append(this.cfg.sessionId, event, parent)).uuid };
    }
  }

  /**
   * Continue a turn a dead engine left in flight (plan §5). Nothing in flight (no turn since the last
   * `result` or `error`): returns `{resumed: false}` without a write. Otherwise the head's tool calls
   * without a result are settled first: one with a `tool_started` marker is never run again and gets
   * an `INTERRUPTED_TOOL_RESULT` error result; one without runs now, through the normal path. Then the
   * turn continues from the head (no new user entry) to its result, as `run()` does. A held call whose
   * approved run began (its marker) but whose result was lost with the engine (D-48) is such a turn too.
   */
  resume(): AsyncGenerator<EngineEvent, { resumed: boolean }, void> {
    return this.holdingLive(this.resumeTurn());
  }

  private async *resumeTurn(): AsyncGenerator<EngineEvent, { resumed: boolean }, void> {
    const all = effectiveEntries(await this.store.conversation.read(this.cfg.sessionId));
    const turnEntries = turnToResume(all, await this.startedCalls());
    if (turnEntries.length === 0) return { resumed: false };
    const held = heldCall(all);
    // The turn's model calls so far, so the resumed run's result counts the whole turn; past a park, only those
    // after it (the park's result counted the rest).
    const spent = held && turnEntries[0] === held.turn[0] ? all.slice(held.resultAt + 1) : turnEntries;
    // the turn's model calls, and the gateway charges its tools recorded before the engine died (review R5)
    const usage = addUsage(
      spent.reduce((u, e) => (e.payload.type === "assistant" ? addUsage(u, e.payload.usage) : u), emptyUsage()),
      await this.recordedSpend(spent),
    );
    yield* this.continueTurn(turnEntries, usage);
    return { resumed: true };
  }

  /**
   * D-48: settle the call a `needs_approval` park holds with the person's decision, then continue the turn. The call
   * is read from the log (`heldCall`), so the approval binds to exactly that call (its name, input and id) in any
   * engine process, and the model cannot put another call in its place: `allow` runs it here, through the normal tool
   * path without asking again (hooks, the side-effect marker and the sandbox apply); `deny` records the denial as its
   * result, and it never runs. A call whose run already began (an engine died between its run and its result) is
   * never run again: it gets the interrupted result. The model is called only once the call's result is on record.
   * `parkId` names the park the person answered (`HeldCall.parkId`); another park held by now, or none, is
   * NoHeldCallError and nothing is written.
   */
  approve(d: ApprovalAnswer): AsyncGenerator<EngineEvent, void, void> {
    return this.holdingLive(this.approveTurn(d));
  }

  private async *approveTurn(d: ApprovalAnswer): AsyncGenerator<EngineEvent, void, void> {
    const all = effectiveEntries(await this.store.conversation.read(this.cfg.sessionId));
    const held = heldCall(all);
    if (!held || movesTurn(all.slice(held.resultAt + 1))) throw new NoHeldCallError(this.cfg.sessionId);
    if (d.parkId !== held.parkId) throw new NoHeldCallError(this.cfg.sessionId, d.parkId);
    // U3: a person's answer, recorded on the call's result (who, and the reason they gave)
    const answer = { by: "person" as const, scope: "once" as const, ...(d.principal ? { principal: d.principal } : {}), ...(d.decision === "deny" && d.reason ? { reason: d.reason } : {}) };
    const decision: Decision = d.decision === "allow" ? { behavior: "allow", answer } : { behavior: "deny", reason: d.reason ?? "declined by the user", answer };
    (this.cfg.logger ?? silentLogger).info("approval settles the held call", { sessionId: this.cfg.sessionId, parkId: held.parkId, toolUseId: held.toolUse.id, index: held.at.index, tool: held.toolUse.name, decision: d.decision });
    (this.cfg.metrics ?? noopMetrics).increment("agent.approvals", 1, { decision: d.decision });
    yield* this.continueTurn([...held.turn, ...all.slice(held.resultAt + 1)], emptyUsage(), { index: held.at.index, decision, command: held.command, ...(held.why ? { why: held.why } : {}) });
  }

  /** The turn after a resume or an approval: its unanswered calls settled first (`decided` is the person's answer to
   *  the held one), then on to its result from the head, with no new user entry. */
  private async *continueTurn(turnEntries: ConversationEntry[], usage: Usage, decided?: HeldDecision): AsyncGenerator<EngineEvent, void, void> {
    const { cfg } = this;
    await this.init();
    // The person's turn, not a system-seeded one ahead of it, names the run's author and its task.
    const asked = (turnEntries.find((e) => e.payload.type === "user" && e.payload.author?.type !== "system") ?? turnEntries[0]!).payload as UserEvent;
    const author = asked.author?.type === "system" ? HUMAN : (asked.author ?? HUMAN);
    const content = asked.message.content;
    const task = typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : "")).join("");
    // The head is the last entry that moves the turn on; a sub-agent's lifecycle entry after it does not.
    const head = [...turnEntries].reverse().find((e) => e.payload.type === "user" || e.payload.type === "assistant" || e.payload.type === "tool_result")!.payload;
    const answered =
      head.type === "assistant" && !(head.message.content as ContentBlock[]).some((b) => b.type === "tool_use")
        ? { model: head.model, message: head.message, usage: head.usage, stopReason: head.stopReason }
        : undefined;
    const unsubscribe = cfg.events?.subscribe(cfg.sessionId, (e) => this.side.push(e));
    const parent = await this.store.conversation.head(cfg.sessionId);
    const runId = crypto.randomUUID();
    this.currentRun = runId;
    const pending = unansweredToolUses(turnEntries);
    const asst = lastAssistantContent(turnEntries);
    const duplicated = asst !== undefined && duplicateIds(asst.content.filter((b): b is ToolUseBlock => b.type === "tool_use")).size > 0;
    yield* this.turn({
      author,
      task,
      parent,
      runId,
      ref: parent,
      unsubscribe,
      resumed: true,
      usage,
      ...(answered ? { answered } : {}),
      ...(pending.length ? { prelude: (log: Logger, at: string | null) => this.settlePending(pending, { duplicated, ...(decided ? { decided } : {}) }, author, log, at) } : {}),
    });
  }

  /** Whether a call's run began (its `tool_started` marker). */
  private async startedCalls(): Promise<(call: CallAt) => boolean> {
    return startedFrom((await this.store.readEvents?.(this.cfg.sessionId, "tool_started")) ?? []);
  }

  /** The prelude of a continued turn: a result for each unanswered tool call, persisted in the call order (one user
   *  turn, as after a batch). A started call gets the interrupted result; the held one, the person's decision; any
   *  other runs now, through the normal path. */
  private async *settlePending(
    pending: PendingCall[],
    o: { duplicated: boolean; decided?: HeldDecision },
    author: Author,
    log: Logger,
    parent: string | null,
  ): AsyncGenerator<EngineEvent, string | null, void> {
    const started = await this.startedCalls();
    for (const { tu, at } of pending) {
      let result: ToolResultEvent;
      const recoverable = started(at) ? await this.tools.resolve(tu.name) : undefined;
      if (started(at) && recoverable?.recover) {
        log.warn("resume: a started tool reconciles from its journal", { tool: tu.name, toolUseId: tu.id });
        result = await this.recoverTool(tu, recoverable, log);
      } else if (started(at)) {
        log.warn("resume: a started tool is not run again", { tool: tu.name, toolUseId: tu.id });
        result = { type: "tool_result", toolUseId: tu.id, toolName: tu.name, content: INTERRUPTED_TOOL_RESULT, isError: true, ts: now() };
      } else if (o.duplicated) {
        result = duplicateRefusal(tu);
      } else {
        if (this.cfg.stepGate) await this.cfg.stepGate("tool");
        result = await this.executeTool(tu, at, author, log, at.index === o.decided?.index ? o.decided : undefined);
      }
      const persisted = await this.appendToolResult(result, parent);
      parent = persisted.uuid;
      yield { ...persisted.event, uuid: parent };
    }
    return parent;
  }

  /** Runs one tool call, `at` its position. `approved` is the person's answer to this exact call (an
   *  approval, D-48): it answers the call's ask, so nobody is asked again, unless a hook has since made the call
   *  something other than what the park showed; a policy denial still wins. */
  private async executeTool(
    tu: ToolUseBlock,
    at: CallAt,
    principal: Author,
    log: Logger,
    approved?: HeldDecision,
  ): Promise<ToolResultEvent> {
    const { cfg } = this;
    const make = (
      content: string,
      isError: boolean,
      blocks?: ToolResultBlocks,
      diff?: string,
      decided?: Decision,
      refused?: ModelRefusal,
      sandboxRefused?: SandboxRefusal,
      display?: DisplayEnvelope[],
    ): ToolResultEvent => ({
      type: "tool_result",
      toolUseId: tu.id,
      toolName: tu.name,
      content,
      blocks,
      ...(diff ? { diff } : {}),
      ...(refused ? { refusal: refused } : {}),
      ...(sandboxRefused ? { sandboxRefusal: sandboxRefused } : {}),
      ...(display ? { display } : {}),
      ...(decided?.behavior !== "ask" && decided?.judge ? { judged: { verdict: decided.behavior, reason: decided.judge.reason } } : {}),
      isError,
      ts: now(),
    });

    let input = tu.input;
    let undecided: UndecidedCheck | undefined;

    // PreToolUse hooks: may block or rewrite the tool input.
    if (cfg.hooks?.has("PreToolUse")) {
      const results = await cfg.hooks.run(
        { event: "PreToolUse", toolName: tu.name, input },
        this.hookCtx(),
      );
      const blocker = results.find((r) => r.block);
      if (blocker) {
        log.info("tool blocked by hook", { tool: tu.name, reason: blocker.reason });
        await this.store.logs.write(cfg.sessionId, "exec", {
          ...this.stampFields(),
          tool: tu.name,
          decision: "hook_block",
          isError: true,
        });
        return make(`Blocked by hook: ${blocker.reason ?? "denied"}`, true);
      }
      for (const r of results) if (r.updatedInput) input = r.updatedInput;
      undecided = undecidedOf(results);
    }

    // D-48 (M4): the person approved the call the park showed; one a PreToolUse hook now rewrites is asked again.
    if (approved && parkCommand(input) !== approved.command) {
      log.warn("approval: a hook changed the held call since its park; it is asked again", { tool: tu.name, toolUseId: tu.id });
      approved = undefined;
    }

    // resolve() lets tools that register asynchronously (MCP servers still connecting)
    // satisfy the call — the permission check below needs the real readOnly/edits flags.
    const tool = await this.tools.resolve(tu.name);
    const undeclared = undeclaredArgs(tool, input);
    // a tool whose ask depends on something it must look up (GenerateImage: what the gateway will charge) decides it
    // once, before the permission check; never for a call the person already approved. A preflight that fails falls
    // back to the tool's synchronous answer, which asks whenever the cost is not known.
    const pre = !approved && tool?.preflight ? await tool.preflight(input, cfg.signal).catch(() => null) : null;
    // the preflight's carry (GenerateImage: the model it decided on) is kept with the call, so a call approved later, from
    // its park, renders what was decided rather than looking it up again (review 6 L1)
    if (pre?.carry && this.store.appendEvent) await this.store.appendEvent(cfg.sessionId, "tool_preflight", { ...this.stampFields(), toolUseId: tu.id, carry: pre.carry, ts: now() });
    const carried = pre?.carry ?? (approved ? await this.carriedPreflight(tu.id) : undefined);
    const alwaysAsk = pre ? pre.alwaysAsk : (tool?.alwaysAsk?.(input) ?? null);
    const askDetail = pre ? (pre.askDetail ?? null) : (tool?.askDetail?.(input) ?? null);
    const permReq: PermissionRequest = {
      toolName: tu.name,
      input,
      readOnly: tool?.readOnly ?? false,
      isEdit: tool?.edits ?? false,
      isMemory: tool?.memory ?? false,
      isGlobalMemory: tool?.isCallGlobalMemory?.(input) ?? false,
      ...(undeclared.length ? { undeclaredArgs: undeclared } : {}),
      ...(alwaysAsk ? { alwaysAsk } : {}),
      ...(askDetail ? { askDetail } : {}),
      principal,
      cwd: cfg.cwd,
      roots: cfg.roots ?? [cfg.cwd],
    };
    // A policy hook with no verdict puts a call that may change something before the person; a read stays the
    // policy's to decide, so a harmless read never starts asking because a check could not decide.
    const callReadOnly =
      tool !== undefined && ((tool.isCallReadOnly?.(input) ?? tool.readOnly) || (tu.name === "Bash" && typeof input.command === "string" && isReadOnlyShell(input.command)));
    // the card's detail refined (GenerateImage asks the gateway what it will make) only when the host shows it to a person;
    // a preflight that already asked the gateway is reused, so the card makes no second request
    const preflighted = pre?.refined && askDetail ? askDetail : undefined;
    const refine = preflighted ? async () => preflighted : tool?.resolveAskDetail ? (d: ToolAskDetail) => tool.resolveAskDetail!(input, d, cfg.signal) : undefined;
    const { decision, via, shown: shownDetail, answered } = approved ? await this.resolveDecided(permReq, approved.decision, approved.why) : await this.resolve(permReq, at, callReadOnly ? undefined : undecided, refine);
    const toolStartMs = Date.now();

    let raw: string | ToolResultBlocks;
    let isError: boolean;
    let diff: string | undefined;
    let refusal: ModelRefusal | undefined;
    let sandboxRefusal: SandboxRefusal | undefined;
    let display: DisplayEnvelope[] | undefined;
    let displayText: string | undefined;
    let criteria: ToolResultEvent["criteria"];
    if (decision.behavior === "deny") {
      raw = `Permission denied: ${decision.reason ?? "not allowed"}`;
      isError = true;
    } else {
      // The side-effect key (plan §5): a call that may change something is on record, durably,
      // before it runs, so an engine resuming this session never runs it twice.
      if (tool && !(tool.isCallReadOnly?.(input) ?? tool.readOnly)) await this.markStarted(tu, at);
      // Race the tool against the abort signal: a stuck tool (e.g. a filesystem scan
      // that ignores the signal) must never trap Ctrl-C — control returns immediately
      // and the orphaned promise is dropped.
      const res = await raceAbort(
        runTool(this.tools, tu.name, input, {
          cwd: cfg.cwd,
          roots: cfg.roots ?? [cfg.cwd],
          signal: cfg.signal,
          sessionId: cfg.sessionId,
          ...(this.currentRun ? { runId: this.currentRun } : {}),
          exec: cfg.exec,
          toolUseId: tu.id,
          emit: (e) => this.emitSide(e),
          ...this.callRecords(tu),
          ...(shownDetail ? { askDetail: shownDetail } : {}),
          ...(carried ? { preflight: carried } : {}),
        }),
        cfg.signal,
      );
      raw = res.content;
      isError = res.isError ?? false;
      diff = res.meta?.diff;
      refusal = res.meta?.refusal;
      sandboxRefusal = res.meta?.sandboxRefusal;
      display = this.drawable(res.meta?.display, res.meta?.mcpApp, tu.id);
      displayText = res.meta?.displayText;
      criteria = res.meta?.criteria;
      // An ALLOWED call is observed only now: a tool's own boundary (roots) can still refuse it,
      // and the trace must record the effective outcome, not the cascade's permission.
      this.observed(
        permReq,
        res.meta?.refused
          ? { behavior: "deny", reason: typeof res.content === "string" ? res.content.split("\n")[0]! : "refused by the tool", source: "tool_boundary" }
          : decision,
        res.meta?.refused ? "tool" : via,
      );
    }

    let shown = displayText ?? (typeof raw === "string" ? raw : summarizeBlocks(raw));
    const blocks = typeof raw === "string" ? undefined : raw;

    // PostToolUse hooks: observations are appended so the model sees them.
    if (cfg.hooks?.has("PostToolUse")) {
      const results = await cfg.hooks.run(
        { event: "PostToolUse", toolName: tu.name, input, result: shown, isError },
        this.hookCtx(),
      );
      const notes = results.map((r) => r.injectContext).filter((n): n is string => Boolean(n));
      if (notes.length) shown += `\n\n[hook] ${notes.join("\n")}`;
    }

    log.info("tool", { tool: tu.name, decision: decision.behavior, isError });
    await this.store.logs.write(cfg.sessionId, "exec", {
      ...this.stampFields(),
      tool: tu.name,
      decision: decision.behavior,
      isError,
      // Wall time of the tool itself (absent on a denial: nothing ran); the OTLP tool span reads it.
      ...(decision.behavior === "deny" ? {} : { ms: Date.now() - toolStartMs }),
      ...(diff ? { diff: diffStat(diff) } : {}),
    });

    const result = make(shown, isError, blocks, diff, decision, refusal, sandboxRefusal, display);
    // W2-K: made from the memory tool's own answer (`raw`, before any hook note), never from the model's text.
    const memory = tool?.memory && decision.behavior !== "deny" && typeof raw === "string" ? memoryTrace(tu.name, input, raw, isError) : undefined;
    return { ...result, ...(answered ? { answered } : {}), ...(memory ? { memory } : {}), ...(criteria ? { criteria } : {}) };
  }

  /** D-48: the person's answer to this exact call stands in for its ask, never for a policy denial: a rule that denies
   *  the call now (tightened since the park) still wins. */
  private async resolveDecided(req: PermissionRequest, decided: Decision, why?: AskWhy): Promise<Resolved> {
    const d = await this.cfg.canUseTool(req);
    if (d.behavior === "deny") return { decision: this.observed(req, d, "policy"), via: "policy" };
    // the park's own reason is why the person was asked; the policy's ask now is the same layer, re-read
    const record = answeredRecord(decided, why ?? (d.behavior === "ask" ? d.why : undefined));
    return { decision: decided.behavior === "deny" ? this.observed(req, decided, "interactive") : decided, via: "interactive", ...(record ? { answered: record } : {}) };
  }

  /** Resolve the permission decision. Denials and parks are observed here; an ALLOW is observed by
   *  the caller after the tool ran, so a tool-boundary refusal can turn it into the effective deny. */
  private async resolve(req: PermissionRequest, call: CallAt, undecided?: UndecidedCheck, refine?: (d: ToolAskDetail) => Promise<ToolAskDetail>): Promise<Resolved> {
    const d = withUndecided(await this.cfg.canUseTool(req), undecided);
    if (d.behavior !== "ask") return { decision: d.behavior === "allow" ? d : this.observed(req, d, "policy"), via: "policy" };
    // The turn was cancelled while the check ran (it stops with the session): nobody is asked about a cancelled turn.
    if (undecided && this.cfg.signal?.aborted) {
      return { decision: this.observed(req, { behavior: "deny", reason: `the turn was cancelled: ${undecided.text}`, source: "mode" }, "policy"), via: "policy" };
    }
    // PermissionRequest: a hook may answer in the person's place (the first answer wins);
    // no answer means the ask proceeds exactly as before. It is told when the call's policy check reached no verdict.
    if (this.cfg.hooks?.has("PermissionRequest")) {
      const results = await this.cfg.hooks.run({ event: "PermissionRequest", toolName: req.toolName, input: req.input, ...(d.reason ? { reason: d.reason } : {}), ...(d.safetyReason ? { safetyReason: d.safetyReason } : {}), ...(undecided ? { noVerdict: undecided.noVerdict } : {}) }, this.hookCtx());
      // a hook may refuse a call that is always the person's, never approve it
      const answer = results.find((r) => r.decision && !(req.alwaysAsk && r.decision === "allow"));
      if (answer?.decision) {
        const decided: Decision = answer.decision === "allow" ? { behavior: "allow" } : { behavior: "deny", reason: answer.reason ?? "denied by hook" };
        return { decision: decided.behavior === "allow" ? decided : this.observed(req, decided, "policy"), via: "policy" };
      }
    }
    if (this.cfg.onAsk) {
      // null = "no answer from this answerer" (a policy file with no matching rule): fall through
      // to the headless handling below, exactly as if no answerer were installed.
      const spend = this.askSpend;
      // the host pulls the refined detail when it shows a person the card; a judge never does, so it costs nothing and
      // no result speaks of a card nobody saw (a failed refinement shows the detail as it was)
      const base = req.askDetail;
      // one refinement per ask, shared by every caller (one card on two surfaces): the promise is cached, not the value
      let shown: ToolAskDetail | undefined;
      let pending: Promise<ToolAskDetail> | undefined;
      const pull = base && refine ? (): Promise<ToolAskDetail> => (pending ??= refine(base).catch(() => base).then((d) => (shown = d))) : undefined;
      const criterion = await this.criteriaTool?.serving().catch(() => undefined);
      const answered = await this.cfg.onAsk(req, {
        reason: d.reason,
        safetyReason: d.safetyReason,
        ...(d.why ? { why: d.why } : {}),
        toolUseId: call.toolUseId,
        sessionId: this.cfg.sessionId,
        stamp: this.stamp(),
        ...(spend ? { spend } : {}),
        ...(undecided ? { noVerdict: undecided.noVerdict } : {}),
        ...(req.alwaysAsk ? { alwaysAsk: req.alwaysAsk } : {}),
        ...(base ? { askDetail: base } : {}),
        ...(pull ? { resolveAskDetail: pull } : {}),
        ...(criterion ? { criterion } : {}),
      });
      if (answered) {
        const record = answeredRecord(answered, d.why);
        return { decision: answered.behavior === "allow" ? answered : this.observed(req, answered, "interactive"), via: "interactive", ...(shown ? { shown } : {}), ...(record ? { answered: record } : {}) };
      }
    }
    // A §10 safety edge with no interactive answerer (with `every_ask`, any ask): park the whole run
    // (stop-and-wait) instead of denying just this action and continuing — the infra HOP must not
    // proceed past the edge.
    if (((d.safetyReason || req.alwaysAsk) && this.cfg.parkHeadless) || this.cfg.parkHeadless === "every_ask") {
      this.observed(req, d, "headless_park");
      throw new SafetyParkSignal(parkCommand(req.input), d.safetyReason ?? "approval_required", call, parkedCall(req), undecided ? { noVerdict: undecided.noVerdict, detail: undecided.text } : undefined, d.why);
    }
    // The refusal says why the call needed a person, in the words the person would have been asked with.
    const why = undecided?.text ?? d.reason;
    return {
      decision: this.observed(req, { behavior: "deny", reason: `approval required but running non-interactively${why ? `: ${why}` : ""}`, source: "mode" }, "headless_refused"),
      via: "headless_refused",
    };
  }

  private observed(req: PermissionRequest, decision: Decision, via: DecisionVia): Decision {
    try {
      this.cfg.onDecision?.(req, decision, via);
    } catch {
      // the trace is for grading; a failing observer must never affect the gate
    }
    return decision;
  }

  /** End the run: the result is persisted at the conversation head (a replay then carries run
   *  boundaries and usage), the session's head moves to it, and it is yielded with its uuid. */
  private async *finish(
    subtype: "success" | "error" | "max_turns" | "cancelled" | "needs_approval" | "budget_paused",
    numTurns: number,
    usage: Usage,
    parent: string | null,
    pendingApproval?: PendingApprovalRecord,
    refusal?: ModelRefusal,
    sandboxRefusal?: SandboxRefusal,
    reason?: string,
  ): AsyncGenerator<EngineEvent, string | null, void> {
    const base = this.result(subtype, numTurns, usage, pendingApproval);
    if (base.type !== "result") return parent;
    const settled = this.showTool?.settle() ?? [];
    const withDisplay: ResultEvent = settled.length ? { ...base, display: settled } : base;
    const ev: ResultEvent = refusal
      ? { ...withDisplay, reason: refusal.message, refusal }
      : sandboxRefusal
        ? { ...withDisplay, reason: sandboxRefusal.message, sandboxRefusal }
        : reason
          ? { ...withDisplay, reason }
          : withDisplay;
    const entry = await this.store.conversation.append(this.cfg.sessionId, ev, parent);
    await this.store.registry.patchSession(this.cfg.sessionId, { head: entry.uuid }).catch(() => undefined);
    yield { ...ev, uuid: entry.uuid };
    return entry.uuid;
  }

  private result(
    subtype: "success" | "error" | "max_turns" | "cancelled" | "needs_approval" | "budget_paused",
    numTurns: number,
    usage: Usage,
    pendingApproval?: PendingApprovalRecord,
  ): EngineEvent {
    void this.event("run.end", { subtype, turns: numTurns, usage, ...(pendingApproval ? { pending: pendingApproval.reason } : {}) });
    if (subtype !== "success" && this.cfg.hooks?.has("Notification")) {
      const kind = subtype === "needs_approval" ? "needs_approval" : subtype === "max_turns" || subtype === "budget_paused" ? "max_turns" : subtype === "cancelled" ? "cancelled" : "error";
      const message = pendingApproval ? `${pendingApproval.reason}: ${pendingApproval.args ? `${pendingApproval.toolName} ${pendingApproval.args}` : pendingApproval.command}` : `run ended: ${subtype}`;
      void this.cfg.hooks.run({ event: "Notification", kind, message }, this.hookCtx()).catch(() => undefined);
    }
    const abuse = this.abuseReason;
    this.abuseReason = null;
    return { type: "result", subtype, numTurns, usage, ts: now(), ...(pendingApproval ? { pendingApproval } : {}), ...(abuse ? { abuse: { reason: abuse } } : {}) };
  }

  // ---- telemetry v1: the stamp and the event log ----
  private currentRun: string | null = null;
  /** The running turn's usage sink for an ask's answerer (E-12); null between turns. */
  private askSpend: ((usage: Usage) => void) | null = null;
  /** The tool calls whose gateway charge this engine has recorded (`ToolContext.spend`): once per call. */
  private readonly spentCalls = new Set<string>();
  /** The `once` keys of the charges on the session's record (`ToolContext.spend`), read on first use. */
  private spentOnce: Set<string> | null = null;
  /** C1 §7.4: the reason of the abuse marker this run's model ended a reply with; reported on its result. */
  private abuseReason: string | null = null;
  private currentPrompt: string | null = null;
  private seq = 0;

  /** The run (turn) in progress, for a host that spawns subagents or writes its own records. */
  runId(): string | null {
    return this.currentRun;
  }

  private stamp(): RunStamp {
    const { cfg } = this;
    return {
      session: cfg.sessionId,
      run: this.currentRun ?? "none",
      ...(this.currentPrompt ? { prompt: this.currentPrompt } : {}),
      ...(cfg.parentRunId ? { parent_run: cfg.parentRunId } : {}),
      ...(cfg.stamp ?? {}),
    };
  }

  /** The stamp plus `seq`, the record's order within its run (per run, so a continued session in
   *  a new process never repeats a number; readers order by (run, seq), runs by their start). */
  private stampFields(): Record<string, string | number> {
    return { ...stampFields(this.stamp()), seq: ++this.seq };
  }

  /** The fallback answering for `asked` as the session last recorded it, or undefined when `asked` itself answers. */
  private async servingFor(asked: string, log: Logger): Promise<string | undefined> {
    if (!this.serving) {
      try {
        this.serving = servingFromHistory(effectiveEntries(await this.store.conversation.read(this.cfg.sessionId)));
      } catch (e) {
        // the call itself succeeded: an unreadable transcript only costs the once-per-switch memory (said, not hidden)
        log.warn("model switch state not read back from the transcript; recording switches afresh", { error: String(e) });
        this.serving = new Map();
      }
    }
    for (const [model, fallback] of this.serving) if (sameModel(model, asked)) return fallback;
    return undefined;
  }

  /**
   * D-53 + 0.38.0: a call that asked for `asked` is answered by `to`. Counted on every call; recorded only when it
   * changes which model answers for `asked` (the first call a fallback serves, or another fallback), so an outage is one
   * record, not one per call.
   */
  private async switchTo(asked: string, to: string, code: string, reason: string, log: Logger): Promise<ModelFallbackEvent | undefined> {
    const before = await this.servingFor(asked, log);
    const fb = fallbackEvent(asked, to, code, reason, before ?? asked);
    (this.cfg.metrics ?? noopMetrics).increment("agent.model_fallbacks", 1, { from: asked, to, code: fb.code, family: fb.family! });
    if (before !== undefined && sameModel(before, to)) return undefined;
    this.serving!.set(asked, to);
    return fb;
  }

  /** 0.38.0: `asked` answered its own call; when a fallback had been answering for it, that is recorded once. */
  private async restoredTo(asked: string, log: Logger): Promise<ModelFallbackEvent | undefined> {
    const before = await this.servingFor(asked, log);
    if (before === undefined) return undefined;
    for (const model of [...this.serving!.keys()]) if (sameModel(model, asked)) this.serving!.delete(model);
    (this.cfg.metrics ?? noopMetrics).increment("agent.model_restored", 1, { model: asked });
    return { type: "model_fallback", from: before, to: asked, reason: "", code: "restored", family: familyChange(asked, before, asked), restored: true, ts: now() };
  }

  /** D-53: a switch of the answering model (or the main model's return), in the run log and the events channel, with
   *  stable fields. */
  private async noteSwitch(fb: ModelFallbackEvent, callId: string, log: { warn: (m: string, f?: Record<string, unknown>) => void }): Promise<void> {
    const fields = { direction: fb.restored ? "back" : "away", from: fb.from, to: fb.to, code: fb.code, family: fb.family };
    log.warn(fb.restored ? "model switch: the main model answers again" : "model switch: another model answers for the main model", { ...fields, reason: fb.reason });
    await this.event("model.fallback", { callId, ...fields, reason: fb.reason });
  }

  /** One record in the session's events channel: what the harness did, stamped. Never content. */
  private event(kind: string, fields: Record<string, unknown>): Promise<void> {
    return this.store.logs.write(this.cfg.sessionId, "events", { ...this.stampFields(), kind, ...fields });
  }
}

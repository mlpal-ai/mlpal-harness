import type { AskAnswered, AskWhy } from "./approval.js";
import type { CriteriaSpec, CriterionInput, CriterionWaiver } from "./criteria.js";
import type { Author } from "./author.js";
import type { ToolResultBlocks } from "./content.js";
import type { DisplayEnvelope } from "./display/envelope.js";
import type { MemoryTrace } from "./memory.js";
import type { Message, StopReason } from "./message.js";
import type { Usage } from "./usage.js";

/**
 * The engine↔frontend seam. The agentic loop yields a stream of EngineEvents;
 * every frontend (TUI, web, VS Code) and every observing peer agent consumes the
 * same stream. Semantic events (SDKMessage) are persisted to the conversation
 * store; StreamDeltas are ephemeral (live rendering only). See docs/05 §8.
 */

/** Persisted events carry the conversation entry's uuid (yodex/2): a frontend keys a turn by it,
 *  session_history replays it, and a rewind names it. Absent on a stream from an older engine. */
export interface SystemInitEvent {
  type: "system";
  subtype: "init";
  uuid?: string;
  sessionId: string;
  agentId: string;
  model: string;
  cwd: string;
  ts: string;
  /** 0.26.7 (E-17): what confines the commands this session runs, as the host started it. Absent from an older engine
   *  and from a host that does not say. */
  sandbox?: SandboxRecord;
}

/** 0.26.7 (E-17): which sandbox confines a session's commands, machine-readable (before, only a stderr line said). */
export interface SandboxRecord {
  /** `seatbelt` (macOS) or `bwrap` (Linux): the local OS sandbox; `remote`: a remote sandbox runs them (a microVM);
   *  `none`: nothing confines them. */
  platform: "seatbelt" | "bwrap" | "remote" | "none";
  /** The local OS sandbox's filesystem and network modes; null unless `platform` is `seatbelt` or `bwrap`. */
  filesystem: "workspace" | "readOnly" | null;
  network: "all" | "none" | "allowlist" | null;
  /** The HOP requires an OS sandbox (a safety block): a host that cannot confine refuses the run instead. */
  required: boolean;
  /** `remote`: the sandbox template the commands run in. */
  template?: string;
  /** `none`: why, as a code (the record is content-free). */
  reason?: SandboxNoneReason;
}

/** 0.26.7: why no sandbox confines a session's commands. `off`: none was asked for (settings, `--no-sandbox`);
 *  `missing`: the platform's mechanism is not installed (bwrap, sandbox-exec); `cannot_confine`: it is installed and
 *  failed its probe (Ubuntu 24.04's user-namespace restriction); `unsupported`: no mechanism for this platform. */
export type SandboxNoneReason = "off" | "missing" | "cannot_confine" | "unsupported";

export interface UserEvent {
  type: "user";
  uuid?: string;
  message: Message;
  author: Author;
  ts: string;
  /** P3 2.6 / P2 1.1: the request this turn opened for (the message's `requestId`, an inbox item's `request_id`), on a
   *  person's turn the host names one for: a message's turn is the one whose `user` and `done` carry its id. */
  requestId?: string;
  /** 0.37.0: the acceptance criteria the person set on this turn (`run.criteria`, checked); empty: cleared. The model
   *  reads them after the person's words. */
  criteria?: CriterionInput[];
  /** 0.37.0: the criteria the person waived on this turn (`run.waive`, each naming a criterion of the session). */
  waived?: CriterionWaiver[];
}

export interface AssistantEvent {
  type: "assistant";
  uuid?: string;
  message: Message; // complete assistant message (text + tool_use blocks)
  usage: Usage;
  stopReason: StopReason | null;
  model: string;
  /** Reasoning effort the gateway ran this call at ("requested->applied"; applied may be
   *  "unsupported" for a model with no lever). Present only when the run set an effort. */
  effort?: { requested: string; applied: string };
  ts: string;
}

export interface ToolResultEvent {
  type: "tool_result";
  uuid?: string;
  toolUseId: string;
  toolName: string;
  /** Display/summary string (always present). */
  content: string;
  /** Rich tool_result content (images/documents) sent to the model, if any. */
  blocks?: ToolResultBlocks;
  /** Unified-diff patch for edit tools (Write/Edit), for rich rendering in frontends.
   *  Render-only — never shipped into the model's context. */
  diff?: string;
  /** (0.20.4) The host's permission judge decided this call (cruise): its verdict and reason.
   *  Absent when a rule, the mode or a person decided. Render-only, like `diff`. */
  judged?: { verdict: "allow" | "deny"; reason: string };
  /** U3: a person (or a session grant they gave) answered this call's ask: who, when, how far, and why it was asked.
   *  Absent when a rule, the mode, a hook or the judge decided. Render-only, like `diff`. */
  answered?: AskAnswered;
  /** 0.20.5: a step (a sub-agent, a consult) refused before its call because of the model it named. */
  refusal?: ModelRefusal;
  /** 0.22.4: the step's remote sandbox refused for lack of capacity. */
  sandboxRefusal?: SandboxRefusal;
  /** 0.26.8 (capability "display"): what the step showed the person, on a run whose client declared `run.display`.
   *  Render-only, like `diff`: the model reads a short line, and `content` carries the line and the fallback, which is
   *  what a client that draws no display shows. Absent on every other run. */
  display?: DisplayEnvelope[];
  /** W2-K (capability "memory_trace", memory.ts): what a memory tool's call read, kept or forgot, made by the engine
   *  from the call and its answer. Render-only, like `diff`. */
  memory?: MemoryTrace;
  /** 0.37.0 (criteria.ts): the session's acceptance criteria after a Criteria call changed them, made by the engine.
   *  Render-only, like `diff`; kept whatever the run's client draws, so the state never depends on a display. */
  criteria?: CriteriaSpec;
  isError: boolean;
  ts: string;
}

export interface ResultEvent {
  type: "result";
  /** Persisted since 0.16.0: the entry's uuid on the stream and in session_history. */
  uuid?: string;
  /** `needs_approval` (HOP §10): the run parked at the safety approval edge and stopped, waiting
   *  for a human — distinct from a user-initiated `cancelled`. */
  subtype: "success" | "error" | "max_turns" | "cancelled" | "needs_approval" | "interrupted" | "budget_paused";
  /** On `error`: a human-readable cause when the loop knows one (a hook rejected the prompt).
   *  On `interrupted` (0.21.0, written by the host at startup for a run a restart killed): why.
   *  On `budget_paused` (0.37.0, briefs.ts): the limits reached, "Budget reached: $10.20 of $10.00". */
  reason?: string;
  /** 0.20.5: on `error`, the typed refusal when the gateway or a chooser refused the model. */
  refusal?: ModelRefusal;
  /** 0.22.4: on `error`, the typed refusal when the remote sandbox had no capacity for the run. */
  sandboxRefusal?: SandboxRefusal;
  numTurns: number;
  usage: Usage;
  ts: string;
  /** Present on subtype `needs_approval`: the pending action + its safety reason code, for the
   *  host's hop-run-result-v1 artifact. D-48: the held call an approval settles, by its id and its `index` in its
   *  assistant message's content (a provider id alone may not be unique). */
  pendingApproval?: {
    command: string;
    reason: string;
    toolUseId?: string;
    index?: number;
    /** 0.26.1: the held call's tool. */
    toolName?: string;
    /** Its canonical input, for a tool other than Bash and the file tools, whose `command` is only what the call's
     *  `command` or `path` key said. Show this instead. A long input ends with a note of what was cut. */
    args?: string;
    /** 0.26.6: the call was held because a policy check reached no verdict on it (its rule was never checked). */
    noVerdict?: PolicyNoVerdict;
    /** 0.26.6: why it was held, in words for the person, when `reason` (a code) does not say. */
    detail?: string;
    /** U3: why the call was put to a person, as its ask said (`AskWhy`). */
    why?: AskWhy;
  };
  /** 0.26.0 (C1 §7.4): the HOP ended a reply with `[[mlpal:abuse reason=…]]` (stripped from the message); recorded on
   *  the turn as data. The host tells its front with an `abuse_flag` frame. */
  abuse?: { reason: string };
  /** Display protocol (E3): blocks this run left `repairing` (the model never retried), settled `fallback_only` at
   *  its end. Render-only; absent on every other run. settleDisplays does the same for a session written before. */
  display?: DisplayEnvelope[];
}

/** 0.26.6: a model-judged policy check (a configured `prompt` hook) that reached no verdict on a call: no answer, the
 *  output budget ran out first, an answer that is not a verdict, a model that could not tell, or a failed call. The ask
 *  it raises is the person's alone: no session rule, grant or judge may answer it, one action at a time. */
export interface PolicyNoVerdict {
  /** The hook's id (`cfg:PreToolUse#1`). */
  hook: string;
  reason: "empty" | "cut_off" | "unparsable" | "unsure" | "error";
}

/**
 * A model call refused (protocol 0.20.5, spec HOP-MODEL-POLICY): one code for every chooser's
 * refusal before a call and for the gateway's policy 403 mid-run, another for the gateway's
 * budget 403 (0.22.1), so a frontend names the model and the HOP from fields, never from prose. `reason`: `hop_policy` (the HOP's own
 * model_policy), `key_policy` (the key's policy narrowed it), `not_served` (the gateway does not
 * serve it), `gateway` (the gateway refused the call).
 */
export interface ModelRefusal {
  /** `model_access_denied`: the HOP's, the key's or the gateway's policy refused the model.
   *  `budget_exceeded` (0.22.1): the gateway refused the call for a spent budget cap; mid-run
   *  (reason `gateway`).
   *  0.26.2, the account's spend codes, all mid-run with reason `gateway`, none failed over to another model:
   *  `wallet_empty`, the wallet has no balance left; `budget_unavailable`, the spend cap could not be checked;
   *  `billing_unavailable`, billing could not be reached. The last two were retried first. */
  code: "model_access_denied" | SpendCode;
  model: string;
  /** The HOP's name. */
  hop: string;
  reason?: "hop_policy" | "key_policy" | "not_served" | "gateway";
  /** The sentence to show: "HOP reviewer does not allow gpt-6-sol here". On `budget_exceeded` (0.26.2), the gateway's
   *  own sentence, which names the amounts and the reset time. */
  message: string;
  /** The budget window the cap belongs to, e.g. `daily`, `monthly` — `budget_exceeded` only
   *  (0.22.2), present when the gateway names it. */
  window?: string;
  /** ISO-8601 UTC instant the window resets — `budget_exceeded` only (0.22.2), present when the
   *  gateway names it. */
  resetsAt?: string;
  /** 0.26.0 (C1 §7.5, C6): whose cap is spent, when the gateway names it. A shared pool's (`anonymous_pool`,
   *  `signed_in_pool`) is "busy" to the person; their own (`end_user`), the key's or a key tag's (`tag`, 0.26.2) is a
   *  cap. 0.26.2: a subject this protocol does not name is passed through as the gateway sent it. */
  subject?: BudgetSubject | (string & {});
}

/** 0.26.2: the gateway's spend codes. They concern the account, not the model. */
export type SpendCode = "budget_exceeded" | "wallet_empty" | "budget_unavailable" | "billing_unavailable";

/** C6: the subjects a budget cap counts spend for. 0.26.2: `tag`, the keys that share a tag's value (a workspace's). */
export type BudgetSubject = "key" | "anonymous_pool" | "signed_in_pool" | "end_user" | "tag";

/** 0.22.4: the remote sandbox refused for lack of capacity — a transient "not now", never a lost session. */
export interface SandboxRefusal {
  code: "sandbox_capacity";
  reason: "quota_global" | "quota_tenant" | "host_full" | "no_hosts";
  /** The router's Retry-After in seconds, when it gave one. */
  retryAfterS?: number;
  /** The sandbox session the refusal concerns, when known. */
  sandboxId?: string;
  /** "remote sandbox at capacity (quota_global): retry after 5 s" */
  message: string;
}
export interface ErrorEvent {
  type: "error";
  uuid?: string;
  message: string;
  /** 0.20.5: present when the error is a model refusal (a run that could not start). */
  refusal?: ModelRefusal;
  /** 0.22.4: present when the remote sandbox had no capacity (a run that could not start). */
  sandboxRefusal?: SandboxRefusal;
  ts: string;
}
/**
 * A sub-agent's lifecycle on its PARENT's stream (yodex/2, capability "subagents"). `start` and
 * `end` are persisted in the parent's conversation so a replay can find the child by
 * `childSessionId` and load its own session; `progress` is ephemeral. `toolUseId` is the parent's
 * `Agent` tool_use that spawned the child, so a frontend can nest the child under that step.
 */
export interface SubagentEvent {
  type: "subagent";
  uuid?: string;
  kind: "start" | "progress" | "end";
  toolUseId: string;
  childSessionId: string;
  /** The Agent call's 3-5 word label. */
  description: string;
  /** The model the child was routed to, once known. */
  model?: string;
  /** Detached (`run_in_background`): `end` may arrive after the parent's run, at the start of
   *  its next run or, on a server, as an idle event. */
  background: boolean;
  /** `progress`: one line of what the child is doing right now. */
  status?: string;
  /** `end`: how the child finished. */
  outcome?: "success" | "error" | "cancelled";
  ts: string;
}
/**
 * One of a child's own events, carried on the parent's stream while the child runs. Ephemeral:
 * the child persists it in its own session; the parent's transcript keeps only `subagent`.
 */
export interface SubagentStreamEvent {
  type: "subagent_event";
  childSessionId: string;
  event: EngineEvent;
}

/**
 * A persisted compaction boundary. Everything in the session up to this entry's parent
 * is replaced, on reload, by `summary` (a single synthetic user turn); entries after it
 * replay verbatim. This bounds the context a resumed/long session reloads instead of
 * replaying the whole DAG. `auto` = threshold-triggered in the loop; `manual` = /compact.
 */
/** A rewind boundary: replay drops every entry after `toUuid` (null = everything) that was
 *  persisted before this record, so a session continues from an earlier turn while the store
 *  keeps the full history. Written by the host's /rewind together with the file restore. */
export interface RewindEvent {
  type: "rewind";
  /** The entry's uuid, as on every persisted event (replayed and on the watcher frame). */
  uuid?: string;
  toUuid: string | null;
  /** The checkpoint turn number rewound to (1-based), for display. */
  turn: number;
  ts: string;
}

export interface CompactEvent {
  type: "compact";
  uuid?: string;
  summary: string;
  trigger: "auto" | "manual";
  /** Messages the summary stands in for, at compaction time (for reporting only). */
  replacedMessages: number;
  ts: string;
}

/** D-53: the call is served by another model than the one it named: a client failover to the next fallback, or the
 *  gateway answering with another model. Persisted and emitted when it happens, before that model's first delta, so
 *  the transcript, the status and telemetry name the model actually used even if the answer is cancelled. Since
 *  0.38.0 once per switch (and once when the main model answers again, `restored`), not once per call: each
 *  `assistant` event names the model that answered it. */
export interface ModelFallbackEvent {
  type: "model_fallback";
  uuid?: string;
  /** The model the call asked for. */
  from: string;
  /** The model that answered. */
  to: string;
  /** Why `from` was left, from machine fields only (status, error type and code; never provider text), bounded. */
  reason: string;
  /** Low-cardinality: `http_5xx`, `http_<status>`, `timeout`, `network`, `stream`, `model_refused` (a fallback rung
   *  the policy refused), `gateway_swap` (the gateway answered with another model), `restored` (0.38.0). */
  code: string;
  /** 0.38.0: whether `to` is of another model family (Anthropic, OpenAI, Google, ...) than the model that was answering
   *  before it: the main model, or on a restore the fallback. A switch to another family happens only on a hard
   *  provider failure of the main model, never because it was slow, and a client shows it to the person; a same-family
   *  switch may stay a detail. Absent on events written before 0.38.0. */
  family?: ModelFamilyChange;
  /** 0.38.0: the main model answered again after a fallback: `from` is the fallback that had been answering, `to` the
   *  main model, `code` `restored`. Since 0.38.0 a switch is recorded once, when it happens, not on every call it
   *  serves; this closes it. */
  restored?: true;
  /** 0.38.0: a sub-agent's switch to another family (or its return), recorded in the parent's transcript too, so the
   *  parent's view still says it after a reload: the child's session id. `from` and `to` are the child's models. Once
   *  per switch across the parent's children. The child's own event is still forwarded (`subagent_event`) for the
   *  child's view; a client says the parent's record in the parent, not the forwarded copy. */
  childSessionId?: string;
  ts: string;
}

/** 0.38.0: see `ModelFallbackEvent.family`. */
export type ModelFamilyChange = "same" | "cross";

/** Persisted + rendered. */
export type SDKMessage =
  | SystemInitEvent
  | UserEvent
  | AssistantEvent
  | RewindEvent
  | ToolResultEvent
  | ResultEvent
  | ErrorEvent
  | CompactEvent
  | SubagentEvent
  | ModelFallbackEvent;

export interface TextDelta {
  type: "text_delta";
  text: string;
}
export interface ThinkingDelta {
  type: "thinking_delta";
  text: string;
}
/** `id` is the tool_use id: the same value the later `tool_result.toolUseId` carries, so a
 *  frontend can time a step from this delta to its result. */
export interface ToolUseStart {
  type: "tool_use_start";
  id: string;
  name: string;
}
/**
 * The in-flight turn was interrupted by a transient connection drop (e.g. the laptop slept) and is
 * being re-streamed from scratch. Any partial text/thinking rendered for this turn is now stale and
 * must be discarded before the fresh deltas arrive. Conversation state is untouched (the turn hadn't
 * committed), so this only concerns live rendering. Emitted at most once per resume.
 */
export interface ResetDelta {
  type: "reset";
}

/** Ephemeral streaming — rendered live, never persisted. */
export type StreamDelta = TextDelta | ThinkingDelta | ToolUseStart | ResetDelta;

export type EngineEvent = SDKMessage | StreamDelta | SubagentStreamEvent;

const PERSISTED_TYPES = new Set<EngineEvent["type"]>([
  "system",
  "user",
  "assistant",
  "tool_result",
  "compact",
  "rewind",
  "subagent",
  "result",
  "error",
  "model_fallback",
]);

/** Runtime category: should this event be written to the conversation store? Since protocol
 *  0.16.0 a run's `result` and a host-reported `error` are persisted too, so a replay carries
 *  run boundaries and usage; a `subagent` progress line is not. */
export function isPersisted(e: EngineEvent): boolean {
  if (e.type === "subagent") return e.kind !== "progress";
  return PERSISTED_TYPES.has(e.type);
}

/** A node in the conversation DAG (parentUuid chain). */
export interface ConversationEntry {
  uuid: string;
  parentUuid: string | null;
  ts: string;
  payload: SDKMessage;
}

import type { AnswerScope, AskWhy, ProjectAllowOffer, StandingAllow, StandingAllowRef, StandingAllowRefusal } from "./approval.js";
import type { Author } from "./author.js";
import type { ContentBlock } from "./content.js";
import type { PeerMessage } from "./control.js";
import type { DisplayCaps } from "./display/caps.js";
import type { HomeBlock, HomeView, HopUiView } from "./home.js";
import type { PageContextV1 } from "./page-context.js";
import type { AskOutcome, AskQuestion } from "./questions.js";
import type { EngineEvent, ModelRefusal, PolicyNoVerdict, SDKMessage } from "./sdk.js";
import type { ToolsAdminClientMessage, ToolsAdminErrorCode, ToolsAdminServerMessage } from "./tools-admin.js";
import type { MemoryClientMessage, MemoryErrorCode, MemoryServerMessage } from "./memory.js";
import type { UiStateClientMessage, UiStateErrorCode, UiStateServerMessage } from "./ui-state.js";
import type { Usage } from "./usage.js";
import type { AppCallMessage, AppCallResultMessage } from "./apps.js";
import type { CriteriaCounts, CriteriaRefusal, CriterionInput, CriterionServed, CriterionWaiver } from "./criteria.js";
import type { BriefErrorCode, BudgetFrame, BudgetResponseMessage, BudgetView, RunBrief } from "./briefs.js";
import type { CatchUpErrorCode, CatchUpFrame, CatchUpRequest } from "./catch-up.js";
import type { HopAvailability, HopTrustedFrame, HopTrustErrorCode, TrustHopMessage } from "./hop-install.js";
import type { HopInstalledFrame, HopOrigin, InstallMineHopMessage, ListMineHopsMessage, MineHopsErrorCode, MineHopsFrame } from "./hops-mine.js";
import type { LiveClientMessage, LiveRefusal, LiveServerMessage } from "./live-blocks.js";

/**
 * The wire protocol between a yodex frontend (web, VS Code, the workspace UI, a remote CLI) and
 * a running engine over a transport (WebSocket). Every frontend speaks this; the engine streams
 * EngineEvents and round-trips permission, question and approval decisions. See docs/05 §8.
 *
 * yodex/2 is additive over yodex/1: every yodex/1 message keeps its shape, new fields are
 * optional, and `ready.capabilities` says which of the additions a server actually serves, so a
 * frontend gates on capabilities, never on the version string.
 */

export interface SessionSummary {
  sessionId: string;
  agentId: string;
  status: string;
  model: string;
  updatedAt: string;
  /** First user message, trimmed — the human-readable title for a session picker. */
  title: string;
  /** yodex/2 (capability "sessions_v2"): the person's /rename'd name. */
  name?: string;
  /** yodex/2: the HOP the session runs under (`name@version`). */
  hop?: string;
  /** yodex/2: absolute working directory, and the same relative to the server's workspace root
   *  ("." at the root). */
  cwd?: string;
  relCwd?: string;
  /** yodex/2: first segment of relCwd, or the workspace name at the root — for grouping. */
  projectName?: string;
  /** yodex/2: the last assistant reply, trimmed. */
  lastMessagePreview?: string;
  /** yodex/2: a question is parked for this session (`yodex questions` or the UI can answer). */
  pendingQuestion?: boolean;
  /** yodex/2: a run is streaming on this session right now. */
  live?: boolean;
  /** yodex/2 (capability "subagents"): this session is a sub-agent spawned by `sessionId`'s
   *  `Agent` call `toolUseId`. Listed only when `list_sessions.includeChildren` is set.
   *  0.20.3: a verifier session (the HOP's completion gate, not a tool call) names the session
   *  it verified, with `toolUseId` `verifier:<runId>` (that session's run it gated). */
  parent?: { sessionId: string; toolUseId: string };
  /** 0.20.0: when the session was created (ISO 8601). */
  createdAt?: string;
  /** 0.21.0 (capability "principal"): the principal that opened the session; absent on a local person's session. */
  owner?: string;
  /** 0.21.0: present when a hosted serve started the session (`run.origin`, default "ui"). */
  origin?: SessionOrigin;
  /** 0.26.4 (capability "session_archive"): when the person archived the session, or the parent it is a sub-agent of
   *  (ISO 8601); absent when neither is archived. Listed only when `list_sessions.archived` is `include` or `only`. */
  archivedAt?: string;
  /** 0.26.5 (capability "incognito"): the session runs with memory off; absent = memory on. */
  memory?: "incognito";
  /** 0.31.0: when the server last relayed an event of this session's live run, a sub-agent's counting for its parent
   *  (ISO 8601). Present on live sessions only; it tells a quiet run from a working one to a client not attached to it. */
  lastEventAt?: string;
  /** 0.37.0 (capability "criteria"): the session's acceptance criteria as counts (an inbox row's "1 not met"); absent
   *  when it has none. */
  criteria?: CriteriaCounts;
  /** 0.37.0 (capability "briefs", briefs.ts): the session's budget, when a run gave it a brief. */
  budget?: BudgetView;
}

/** 0.26.5 (capability "incognito"): a session's memory, fixed when the session is created. `on`: the engine reads and
 *  writes memory as configured. `incognito`: nothing from memory reaches the session's prompt, it is offered no memory
 *  tool, and nothing it does is written to memory (no checkpoint, no deviation, no consent item). Its own history is
 *  kept as any session's is. */
export type SessionMemoryMode = "on" | "incognito";

/** 0.26.4 (capability "session_archive"): which sessions `list_sessions` returns by their archive state. `exclude`
 *  (the default, also on a server without the capability) lists the sessions not archived; `only` the archived ones. */
export type SessionArchiveFilter = "exclude" | "include" | "only";

/** 0.32.0 (capability "viewer"): who the connection's principal is to the HOP, when the front says so with a signed
 *  claim. Only the publication's author is named; everyone else is a user and gets no `viewer`. */
export type ReadyViewer = "author";

/** 0.40.0 (capability "machine"): where the engine runs, as the person sees it. `local` is a serve on the person's own
 *  computer, and `name` is that computer's name (its host name or the name the person gave it), for display only;
 *  `cloud` is a hosted workspace. */
export interface ReadyMachine {
  where: "local" | "cloud";
  name?: string;
}

/** 0.40.0 (capability "web_search_state"): whether WebSearch and Research are offered to this serve's runs. When off,
 *  `reason` is one line for the person (e.g. "not signed in"); a client says it and keeps the tools out of its hints. */
export interface ReadyWebSearch {
  on: boolean;
  reason?: string;
}

/** What a server can do beyond yodex/1. Absent from `ready` on a yodex/1 server. */
export type ServerCapability =
  | "questions" // question_request / question_response round-trips, parked questions on load_session
  | "approval" // done.pendingApproval + approval_response resumes a run parked at the safety edge
  | "attachments" // run.blocks (image/document content blocks) alongside the prompt
  | "sessions_v2" // the optional SessionSummary fields; list_sessions covers the whole workspace
  | "hop_per_run" // run.hop may name a HOP other than the server's own
  | "commands" // list_commands
  | "files" // list_files
  | "subagents" // `subagent` events, child frames tagged `childSessionId`, stop_subagent, list_sessions.includeChildren
  | "mail" // `mail` frames for an idle session's peer messages; `send` answers with send_result
  | "checkpoints" // `checkpoints` listing and `rewind` to before a message (files + conversation)
  | "usage" // `compute_units` on usage, `session_usage` totals per session and model
  | "effort" // run.effort, set_session_defaults / session_defaults
  | "describe_hop" // describe_hop → hop: the serialisable view of a HOP
  | "daemon" // the pod daemon's UI routes are reachable at `daemon/` beside the page, behind the same cookie
  | "terminal" // a shell is reachable as a WebSocket at `terminal/ws` beside the page (ttyd's protocol, subprotocol `tty`)
  | "workspace_stats" // workspace_stats: the workspace's usage, runs, tools and outcomes aggregated by the engine (0.20.0)
  | "model_policy" // refusals carry ModelRefusal on error/result/tool_result; list_models.hop (0.20.5)
  | "principal" // 0.21.0: the signed X-Harness-Principal is verified on /ws; sessions carry `owner`; listings and session-addressed messages are filtered by it
  | "schedules" // 0.22.0: list/add/update/remove/run_schedule_now/schedule_runs and the schedule_fired side frame (SCHEDULES-WIRE.md)
  | "queue" // P2 1.1: a run on a session another holder leases is queued (`queued`, typed refusals) and followed (`inbox_rejected`)
  | "delegated_credentials" // 0.26.0 (C8): `delegated` on run and the answer messages, from a principal-verified front only
  | "page_context" // 0.26.0 (C2): run.context, checked by shape and injected as data when it changed
  | "secret_reveal" // 0.26.0 (C1 §7.2): secret_reveal frames, session_history.secretReveals, the secret_revealed client frame
  | "abuse_flag" // 0.26.0 (C1 §7.4): a HOP's trailing abuse marker is stripped and sent as abuse_flag
  | "live_attach" // 0.26.0: load_session / watch from any socket of the session's owner streams its live run; interrupt {sessionId} stops it
  | "concurrent_runs" // 0.26.3: one connection runs several sessions at once; each run's frames carry its sessionId, interrupt {sessionId} stops only it
  | "session_archive" // 0.26.4: archive_sessions / delete_session, list_sessions.archived, SessionSummary.archivedAt
  | "incognito" // 0.26.5: run.memory "incognito" starts a session with memory off; SessionSummary.memory
  | "display" // 0.26.8: run.display is honoured: the Show tool is offered and tool_result.display carries what it showed
  | "hop_home" // W3-1: get_home → home, then home_update per block: the HOP's declared starters and home blocks (home.ts)
  | "home_retry" // 0.42.0 (home.ts HomeRetry): get_home.retry, a person's Try again on one block, answered in home.retry
  | "tools_admin" // tools-admin (T-1, T-3): the owner's MCP servers and plugins (tools-admin.ts); a workspace's own serve only
  | "memory_trace" // W2-K (memory.ts): a memory tool's tool_result carries `memory`, what the call read, kept or forgot
  | "memory_correct" // W2-K (memory.ts): memory_correct / memory_corrections; the serve corrects with its own memory credential
  | "viewer" // 0.32.0: under "principal", the front's signed X-Harness-Viewer claim is verified and `ready.viewer` names the publication's author
  | "apps" // (W3-A) the sealed app frame is served at `app-frame` beside the page, and app_call runs an author widget's own server tools (apps.ts)
  | "session_search" // 0.33.0: GET session-search beside the page, behind the same cookie: the sessions' words, a bounded page at a time (session-search.ts)
  | "voice_input" // 0.34.0: POST voice-input beside the page, behind the same cookie: one short recording in, its words out, with the serve's own credential (voice-input.ts)
  | "session_canvas" // 0.34.0 (ui-state.ts): get_canvas / set_canvas, what a person chose about a session's canvas, kept beside it
  | "home_overlay" // 0.34.0 (ui-state.ts): get_home_overlay / set_home_overlay, the person's own layer over a HOP's home
  | "home_sizes" // 0.37.0 (home-authoring.ts): set_home_overlay keeps overlay.sizes, the person's size for each home block
  | "standing_allows" // 0.36.0 (approval.ts): list_allows / revoke_allow, the allows a person gave that still answer asks; a workspace's own serve only
  | "project_allow" // 0.37.0 (approval.ts ProjectAllowOffer): "Always allow in this project" on a mode's ask; a workspace's own serve only
  | "criteria" // 0.37.0 (criteria.ts): run.criteria and run.waive, the engine's Criteria tool, permission_request.criterion, SessionSummary.criteria
  | "briefs" // 0.37.0 (briefs.ts): run.brief, `budget` frames, budget_response, SessionSummary.budget; the engine pauses a run at its limits
  | "hop_trust" // 0.37.0 (hop-install.ts): hops rows carry `unavailable`, a home `trustable`; trust_hop → hop_trusted; a workspace's own serve only
  | "machine" // 0.40.0: ready.machine says where the engine runs (this computer, or a cloud workspace) and the computer's name
  | "web_search_state" // 0.40.0: ready.webSearch says whether WebSearch and Research are on for this serve's runs, and why not
  | "hops_mine" // 0.42.0 (hops-mine.ts): list_mine_hops → mine_hops, install_mine_hop → hop_installed; hops rows carry `origin`; a person's own computer only
  | "home_needs" // 0.41.0 (home-needs.ts): home blocks declare `needs` and `source`; a block not run for an unmet need carries HomeBlock.needs, a trust offer HomeView.sources
  | "home_live" // 0.39.0 (live-blocks.ts): make_live → live_made, trust_live → live_trusted; kept[].live; HomeView.live; a workspace's own serve only
  | "catch_up" // 0.37.0 (catch-up.ts): catch_up → the "Since you left" summary of a session since the person's last look
  | "spoken_catchup" // 0.37.0: POST voice-catchup beside the page, behind the same cookie: a session's or the inbox's catch-up as words, then GET voice-catchup/<id> their audio, made with the serve's own credential (spoken-catchup.ts)
  | "attachment_files"; // 0.29.0: run.blocks' inline images and PDFs are kept in the workspace's uploads/ and the history carries an upload reference (content.ts uploadSourceSchema); the bytes are at attachments/<sha256> beside the page, behind the same cookie

/** 0.22.0: a schedule as a client writes it (SCHEDULES-WIRE.md §1). `cadence`: `every <dur>` | `daily@HH:MM` | a
 *  5-field cron; `timezone`: IANA, required; `delivery`: the store is always a sink; `mode`: a new conversation per
 *  firing, or continue one (hosted: the control plane's conversation id; desktop: the engine session id). */
export interface ScheduleSpec {
  name: string;
  cadence: string;
  timezone: string;
  prompt: string;
  /** Default: the revision's model (hosted) or the HOP's (desktop); must pass the HOP's model_policy. */
  model?: string;
  /** Desktop only: hosted, the publication pins the HOP (422 hop_not_settable). */
  hop?: string;
  /** On `update_schedule`, a `delivery` is the WHOLE delivery: the control plane replaces it, so a key left out
   *  removes that sink (dropping `webhook` drops its stored secret too). To rotate a secret, send `webhook` (and
   *  `mail`) with it. Only `webhookSecret` is the exception: absent keeps the stored one. */
  delivery?: {
    mail?: string;
    webhook?: string;
    /** 0.22.3, WRITE-ONLY: the secret the control plane HMAC-signs each webhook delivery with (the S8 shape:
     *  `X-Harness-Signature: sha256=<hmac hex over the raw body>`). Taken on `add_schedule` and `update_schedule`;
     *  never on a ScheduleView. On an update, absent keeps the stored secret and `null` clears it (the webhook then
     *  goes unsigned and is not sent: delivery status `no_secret`). The control plane validates the length. */
    webhookSecret?: string | null;
  };
  mode?: "new" | `continue:${string}`;
  enabled?: boolean;
}

/** 0.22.0: a schedule as the service holds it. `owner` is the publication's owner subject; `publication` its slug.
 *  Its delivery never carries the write-only `webhookSecret` (0.22.3). */
export type ScheduleView = Omit<ScheduleSpec, "delivery"> & {
  delivery?: Omit<NonNullable<ScheduleSpec["delivery"]>, "webhookSecret">;
  id: string;
  owner?: string;
  publication?: string;
  enabled: boolean;
  nextFireAt?: string;
  lastConversationId?: string;
  consecutiveFailures: number;
  pausedReason?: string;
  createdAt: string;
};

/** 0.22.0: one firing of a schedule. `slot` is the scheduled fire time, UTC ISO 8601 to the second. `firing` is
 *  transient: the row and the advanced next_fire_at commit before the run starts and it stays `firing` until the
 *  outcome is known (older than 15 min → `failed`, reason `interrupted`); `skipped` (grant_missing, cap_exhausted)
 *  does not count toward auto-pause, `failed` does. */
export interface FiringView {
  scheduleId: string;
  slot: string;
  conversationId?: string;
  sessionId?: string;
  status: "firing" | "fired" | "skipped" | "failed";
  reason?: string;
  at: string;
}

/** 0.21.0: how a session came to exist under a hosted serve: the UI, an API call, or a schedule firing. */
export type SessionOrigin = "ui" | "api" | `schedule:${string}`;

/** The gateway's reasoning-effort ladder; a rung a model lacks is clamped and reported on the
 *  assistant event's `effort.applied`. */
export type EffortLevel = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** What a client may set once per session instead of on every run (capability "effort"). */
export interface SessionDefaults {
  model?: string;
  effort?: EffortLevel;
  mode?: string;
}

/**
 * The serialisable view of a composed HOP (capability "describe_hop"): the profile minus what
 * cannot cross a wire (nudge functions, regexes shown as source). Policy blocks are the HOP's
 * own data, as hop.yaml declares them; see the harness `Profile` type for their shapes.
 */
export interface HopView {
  name: string;
  version: string;
  description: string;
  source: "builtin" | "user" | "project" | "path";
  dir: string | null;
  /** Parent chain, root first. */
  extendsChain: string[];
  prompts: { system: string; verifierAgent: string };
  loop: { taskType: string; verifyCommand: string | null; envBroken: string | null; churnThreshold: number; summarizerSystem: string; condenserSystem: string; checkpointNudge: boolean };
  verification: Record<string, unknown>;
  catalog: { profile: string };
  routing: Record<string, unknown>;
  permissions: { defaultMode: string; allow: string[]; deny: string[] };
  /** `include` absent = every registered tool, `[]` = none, a list = that allowlist (optional
   *  since 0.22.1; the harness has left an absent include out since f7551ef). */
  tools: { include?: string[] };
  budgets: { maxTurns: number };
  telemetry: { taskType: string };
  evals: Array<Record<string, unknown>>;
  tuning?: Record<string, unknown>;
  model?: Record<string, unknown>;
  requires?: Record<string, unknown>;
  safety?: Record<string, unknown>;
  memory?: Record<string, unknown>;
  /** 0.20.5: the HOP's model policy, the gateway's allow/deny globs; absent = all models. */
  modelPolicy?: { allow: string[]; deny: string[] };
  /** Setting paths a user or the tuner may not touch. */
  locked: string[];
  /** The declared optimization surface. */
  tunable: Array<{ path: string; range: [number, number] | string[] }>;
  modules: Record<string, { prompt: string; tools?: string[]; enabled: boolean; description?: string }>;
  warnings?: string[];
  /** W3-1: the HOP's declared starters and home blocks; absent when hop.yaml has no `ui`. */
  ui?: HopUiView;
}

/** One HOP a serve can run (capability "hop_per_run"). `current` is the serve's own, in-process;
 *  `warm` means a host for it is already up, so a run on it starts without the spawn delay. */
export interface HopInfo extends HopAvailability {
  name: string;
  version: string;
  description?: string;
  /** builtin, or the directory it was installed in (project/user). */
  source: "builtin" | "project" | "user";
  /** 0.42.0 (capability "hops_mine"): `mine` when this version was installed from the person's own MLPal account. */
  origin?: HopOrigin;
  current: boolean;
  warm: boolean;
}

/** The engine that answers on this socket (0.20.0, on `ready`). `harnessProtocol` is this
 *  package's version the engine was built with; gate features on capabilities, not on it. */
export interface EngineInfo {
  name: string;
  version: string;
  /** The engine's build commit, when the build recorded one. */
  sha?: string;
  harnessProtocol: string;
}

/** The window a workspace_stats request covers, in the client's time zone: `24h` is the current
 *  local hour and the 23 before it; `7d`/`30d` are today and the 6/29 local days before it;
 *  `all` is everything recorded. */
export type StatsRange = "24h" | "7d" | "30d" | "all";

/** Token counts for a bucket: input excludes cache reads and writes, as on `Usage`. */
export type StatsUsage = Required<Omit<Usage, "compute_units" | "compute_units_unconfirmed" | "unpriced_charges">>;

export interface StatsModelSlice {
  /** Input (incl. cache reads and writes) plus output tokens. */
  tokens: number;
  cu: number;
}

export interface StatsDay {
  /** The local date in the request's `tz`, `YYYY-MM-DD`. */
  day: string;
  usage: StatsUsage;
  computeUnits: number;
  /** Top-level sessions with any record that day; sub-agent sessions are `subagents`. */
  sessions: number;
  subagents: number;
  /** Runs that started that day. */
  runs: number;
  calls: number;
  /** 0.20.1: keyed by the models in `modelSlots`; every other model is summed under `(other)`. */
  byModel: Record<string, StatsModelSlice>;
}

export interface StatsHour extends Omit<StatsDay, "day"> {
  /** The hour's first instant, ISO 8601 UTC; it is a whole local hour in the request's `tz`. */
  hour: string;
}

export interface StatsRollup {
  /** Sessions with any record in the window, sub-agents included. */
  sessions: number;
  /** (0.20.4) Of `sessions`, the sub-agents: an `Agent` child, a verifier pass. `sessions -
   *  subagents` is the rollup's share of `totals.sessions`. Absent from an older serve. */
  subagents?: number;
  /** Runs that started in the window. */
  runs: number;
  computeUnits: number;
  /** The newest record in the window, ISO 8601. */
  lastAt: string | null;
}

export interface StatsTopSession {
  sessionId: string;
  /** First user message, trimmed (as SessionSummary.title). */
  title: string;
  name?: string;
  hop?: string;
  model: string;
  status: string;
  /** Present on a sub-agent session, as on SessionSummary.parent: an `Agent` child, or (0.20.3)
   *  a verifier session with `toolUseId` `verifier:<runId>`. Roll a child up by `sessionId`. */
  parent?: { sessionId: string; toolUseId: string };
  computeUnits: number;
  /** Input (incl. cache) plus output tokens in the window. */
  tokens: number;
  runs: number;
  updatedAt: string;
}

/** workspace_stats's answer (capability "workspace_stats"). Every figure comes from records the
 *  engine stamped with a run (telemetry v1); `coverage` says how many sessions had none. All
 *  totals, per-* rollups and `days`/`hours` cover the window; `history`, `modelSlots` and
 *  `streak` do not (see each). Cost: `usd = computeUnits * USD_PER_CU` at the protocol's fixed
 *  rate; the gateway's rate is configurable, so cross-check compute units, not dollars. */
export interface WorkspaceStats {
  generatedAt: string;
  range: StatsRange;
  tz: string;
  /** The window's first and last instant, ISO 8601 (`since` is null for `all`). */
  window: { since: string | null; until: string };
  scope: { hop?: string; project?: string };
  /** `sessions`: in-scope sessions updated in the window or with records in it; `counted`: those
   *  with stamped records in the window; `unstamped`: those with model calls but no stamped
   *  record anywhere (an older engine); `partial` (0.20.1): counted sessions that also have
   *  unstamped calls, which the totals leave out (the figures may undercount them). */
  coverage: { sessions: number; counted: number; unstamped: number; partial?: number };
  totals: {
    usage: StatsUsage;
    computeUnits: number;
    usd: number;
    /** Top-level sessions with any record in the window. */
    sessions: number;
    subagents: number;
    /** Runs that started in the window. */
    runs: number;
    calls: number;
    /** Every tool request, refused ones included. */
    toolRuns: number;
    /** Tool runs that ran and failed. */
    toolErrors: number;
    /** Tool requests refused (policy, a person, a hook). */
    denied: number;
    compactions: number;
    checkpoints: number;
    parked: number;
    /** cache reads / (input + cache reads + cache writes); 0 without prompt tokens. */
    cacheHitRatio: number;
    code: { added: number; removed: number };
  };
  /** One row per local day of the window, oldest first, zero days included (`all`: from the
   *  first active day). */
  days: StatsDay[];
  /** `range: "24h"` only: 24 local hours, oldest first. */
  hours?: StatsHour[];
  /** The last 182 local days ending today, oldest first, whatever the range (the heatmap). */
  history: Array<{ day: string; usage: StatsUsage; computeUnits: number }>;
  /** Per model. `share` is of all tokens in the window.
   *  - `ms`: the sum of each call's wall time, the time a run waited from issuing the call to its
   *    result, with every gateway retry, failover and host suspension included ("Model time").
   *    Calls without a recorded time add nothing. Never divide it by `calls`.
   *  - `avgCallMs` (0.20.2): the mean of those wall times when every call in the window was one
   *    request with a recorded time, i.e. the average latency. Absent otherwise: a call that
   *    retried, failed over, or came from an engine that does not count requests.
   *  - `untimedCalls` and `retriedCalls` (0.20.4): the calls that keep `avgCallMs` away, by why.
   *    `retriedCalls` took more than one gateway request (a retry or a failover); `untimedCalls`
   *    have no usable time or no request count (written by an engine from before per-call
   *    timing). `avgCallMs` is present exactly when both are 0. Absent from an older serve. */
  perModel: Record<string, { calls: number; usage: StatsUsage; computeUnits: number; ms: number; avgCallMs?: number; untimedCalls?: number; retriedCalls?: number; share: number }>;
  /** The workspace's top three models by tokens, all time and unscoped: stable colour slots. */
  modelSlots: string[];
  /** By the run's HOP label (`name@version`; `(none)` when a run had none). */
  perHop: Record<string, StatsRollup>;
  /** By project: relCwd's first segment, or the workspace name at the root. */
  perProject: Record<string, StatsRollup>;
  /** `runs` counts requests. `ms` sums the wall time of the ones that ran, each from the
   *  permission decision to the result with PostToolUse hooks included; a refused one has no
   *  duration, so an average divides by `runs - denied`. */
  perTool: Record<string, { runs: number; errors: number; denied: number; ms: number }>;
  /** Runs that started in the window, by how they ended. `totals.runs` minus these five is "No
   *  result recorded": a run still going, one that crashed before its end, or an end with another
   *  subtype. */
  outcomes: { success: number; error: number; max_turns: number; cancelled: number; needs_approval: number };
  /** Consecutive local days with a model call, all time in scope: `current` ends today, or
   *  yesterday when today has none yet. */
  streak: { current: number; longest: number };
  /** Sessions with records in the window by compute units, then tokens (a page of them). */
  topSessions: StatsTopSession[];
  /** How many sessions the ranking holds, for paging `topSessions`. */
  sessionsTotal: number;
}

/**
 * 0.28.0: what a tool's ask will do, stated by the tool for the approval card, so a client need not read it out of
 * the input. One variant per tool that states one; a client that does not know a `kind` shows the input as before.
 */
export type ToolAskDetail = ImageAskDetail;

/** GenerateImage's ask: exactly what will be submitted, and why the person is asked. */
export interface ImageAskDetail {
  kind: "generate_image";
  /** Images the request makes (1-4). */
  count: number;
  /** As submitted: "1024x1024", "landscape", "16:9", ... */
  size: string;
  quality: "standard" | "hd";
  /** The model tag submitted. `"mlpal"` means the gateway's router picks the image model at render time, so the
   *  tag is not known before then (`routed`). */
  model: string;
  routed: boolean;
  /** The workspace folder the images are written to, "media/<date>". */
  destination: string;
  /** The reference images' workspace paths, as the call names them. */
  references: string[];
  /** The estimated charge in compute units (1 CU = US$10). Absent when there is none: never zero for unknown. */
  estimateCu?: number;
  /** Why the person is asked, whatever the mode; empty when only the mode asks. */
  reasons: Array<"several_images" | "hd" | "over_threshold" | "no_estimate">;
  /** What the gateway says this request will make (its resolve, asked just before the card), when it answered in time.
   *  Absent from an older gateway, after a timeout or an error: word the card from the fields above, as before. */
  resolved?: ImageAskResolution;
}

/** A request resolved without rendering (the gateway's `POST /v1/images/resolve`). The render right after agrees unless a
 *  model is paused or the catalog changes in between; the result then says what differed. */
export interface ImageAskResolution {
  /** The model that will make it: for `"mlpal"`, the one the router picks now. */
  model: string;
  /** The size the model will be given, in its own terms: "816x816", or "3:2 1K" for a Gemini tier. */
  appliedSize: string;
  /** The asked size (`size`) was changed to fit the model: 512x512 becomes 816x816, gpt-image-2's smallest square. */
  sizeAdjusted: boolean;
  /** The pixels it will produce, when known before rendering (absent for "auto" and Gemini's 512 px tier). */
  width?: number;
  height?: number;
  /** How many images will come back: 1 for Gemini, dall-e-3 and any edit, whatever `count` asked. */
  images: number;
}

export interface PendingApproval {
  command: string;
  reason: string;
  /** 0.26.1: the held call's tool. */
  toolName?: string;
  /** Its canonical input, for a tool other than Bash and the file tools, whose `command` is only what the call's
   *  `command` or `path` key said. Show this instead. A long input ends with a note of what was cut. */
  args?: string;
  /** D-48: the held call's id (informational: a provider id may repeat across messages). */
  toolUseId?: string;
  /** D-48: the park (its needs_approval result entry's uuid; the store's approval park id). An approval_response
   *  echoes it: it binds the answer to the ask the client was shown. */
  parkId?: string;
  /** 0.26.6: held because a policy check reached no verdict on the call. */
  noVerdict?: PolicyNoVerdict;
  /** 0.26.6: why it was held, in words for the person, when `reason` (a code) does not say. */
  detail?: string;
  /** U3: why the call was put to a person (`AskWhy`): the card's "Why am I being asked?". */
  why?: AskWhy;
}

/** 0.22.5: the session store credential for this message's session (phase 1 token delivery, seam P2); never
 *  logged or persisted. A file-mode engine ignores it. */
export interface SessionStoreGrant {
  /** The P1 lease the engine writes under. */
  leaseId?: string;
  /** The engine-role JWT (role engine, sid, lease_id); held in memory for the turn. */
  token: string;
  /** The store's base url when the engine has no `sessionStore.url`; otherwise ignored. */
  url?: string;
}

/** 0.26.0 (C8, managed-v1 contracts): the signed-in user's credential for one named tool's exec environment. Held in
 *  engine memory only, never logged, persisted, relayed into P1 or shown to the model; refused unless the connection's
 *  principal was verified, `subject` equals it, and the session's HOP declares `delegated: [mlpal]`. */
export interface DelegatedCredential {
  /** v1: the only kind. Its token reaches `mlpal` commands as MLPAL_ACCESS_TOKEN (through the sandbox's stand-in). */
  kind: "mlpal_user";
  /** The user's access token (a JWT) as the front verified it; at most 8 KiB. Never a refresh or ID token. */
  token: string;
  /** When the token stops being valid, in ms since the epoch (its `exp` × 1000). */
  expiresAt: number;
  /** The principal the front put on this connection (`X-Harness-Principal`). */
  subject: string;
}

/** 0.26.0 (C1 §2.3): a show-once key card. Never a plaintext key: `handle` (C4) is single use and owner-bound, and is
 *  present only while `pending`. */
export interface SecretRevealCard {
  /** The tool call whose result carried the CLI's reveal line. */
  toolUseId: string;
  kind: string;
  key_id: string;
  key_prefix: string;
  /** The key's name as the user gave it: untrusted text. */
  label: string;
  expires_at: string;
  state: "pending" | "revealed" | "expired";
  handle?: string;
}

/** 0.26.0 (capability "secret_reveal"): sent when a tool result carries the CLI's reveal line. */
export interface SecretRevealFrame extends Omit<SecretRevealCard, "state" | "handle"> {
  type: "secret_reveal";
  sessionId: string;
  handle: string;
}

/** 0.26.0 (capability "abuse_flag"): the HOP marked the turn abusive; for the front, never the browser. */
export interface AbuseFlagFrame {
  type: "abuse_flag";
  sessionId: string;
  requestId?: string;
  reason: string;
}

export type ClientMessage =
  | {
      type: "run";
      requestId: string;
      sessionId?: string;
      prompt: string;
      model?: string;
      mode?: string;
      /** yodex/2: attachments sent with the prompt (capability "attachments"). 0.29.0 (capability "attachment_files"):
       *  an inline image or PDF is written once to the workspace's uploads/ and the session keeps an upload reference;
       *  an upload reference sent back (a message put back in the draft) must name a file that is there. */
      blocks?: ContentBlock[];
      /** yodex/2: the HOP for this run, bare (`coding`: the newest installed version) or as
       *  `name@version` (`ready.hop`, `SessionSummary.hop`); both reach the same serve. Without
       *  "hop_per_run" it must be the server's own, or the server answers with an error naming
       *  its HOP. */
      hop?: string;
      /** yodex/2: working directory for this run, under the server's workspace root. */
      cwd?: string;
      /** yodex/2 (capability "effort"): reasoning effort for this run; else the session's
       *  default, else the server's. */
      effort?: EffortLevel;
      /** 0.21.0: run headless. No ask reaches this connection: a permission ask takes the person's
       *  parked decision, then the cruise judge, else is denied with a fixed reason and recorded on
       *  `done.denied`; a §10 safety-edge ask ends the run `needs_approval`; a question parks at once.
       *  The run continues when the connection closes. */
      detach?: boolean;
      /** 0.21.0: stamped as the new session's origin; default "ui". */
      origin?: SessionOrigin;
      /** 0.22.5: the session store grant for this turn (a remote-store engine refuses a run without one). */
      store?: SessionStoreGrant;
      /** 0.26.0 (capability "delegated_credentials", C8). */
      delegated?: DelegatedCredential;
      /** 0.26.0 (capability "page_context", C2): the page the person is on, as data. An invalid one is dropped, never
       *  the run. (Not the RunContext: the scheduler carries that beside the message, never in it.) */
      context?: PageContextV1;
      /** 0.26.5 (capability "incognito"): on a new session, its memory mode (absent: "on"). On an existing session it
       *  may only repeat the session's own mode: any other is refused `memory_mode_fixed`. An engine that cannot keep
       *  memory off refuses "incognito" with `incognito_unavailable`; nothing runs and no session is created. A client
       *  sends "incognito" only to a server that lists the capability. */
      memory?: SessionMemoryMode;
      /** 0.26.8 (capability "display"): what this client draws, sent with every run. Absent: the run is served exactly
       *  as before. An invalid one (parseDisplayCaps) is dropped, never the run. */
      display?: DisplayCaps;
      /** 0.29.0 (capability "attachment_files"), also on load_session and watch: this client draws upload references.
       *  Once a connection has said so on any of the three, serve sends it references as stored; to a connection that
       *  never has (a page from before 0.29.0), each reference is a text block naming the file, so its turn still
       *  shows the person's words. */
      attachmentFiles?: true;
      /** 0.37.0 (capability "criteria"): what "done" means for this session from this turn on, as the person states it
       *  (`parseRunCriteria`: at most 12 plain sentences of at most 200 characters, ids unique). Absent: the session's
       *  criteria stand; empty: cleared. An invalid list is refused `criteria_invalid`; nothing runs. */
      criteria?: CriterionInput[];
      /** 0.37.0 (capability "criteria"): criteria the person waives on this turn (only a person waives). An id that names
       *  no criterion of the session is dropped. An invalid list is refused `criteria_invalid`. */
      waive?: CriterionWaiver[];
      /** 0.37.0 (capability "briefs", briefs.ts): the goal and limits the engine holds the session to from this run on;
       *  replaces the session's brief. One that is not well formed is refused `brief_invalid`; nothing runs. */
      brief?: RunBrief;
    }
  /** Steer a session. yodex/2 (capability "mail"): `requestId` is echoed on the send_result. */
  | { type: "send"; requestId?: string; sessionId: string; text: string }
  /** Abort the run(s) on this connection; with `sessionId` (yodex/2) only that session's. */
  | { type: "interrupt"; sessionId?: string }
  /** yodex/2: sub-agent sessions are hidden unless `includeChildren` (capability "subagents").
   *  0.20.0: newest first by `updatedAt` (ties by id); `limit` (1–500, default 200) rows after
   *  `before`, the last row of the previous page; `sessions.hasMore` says whether more exist.
   *  `before` as that row's `{updatedAt, sessionId}` (0.20.1) seeks by position and survives the
   *  row being updated in between; as a bare id it is looked up, so an updated row restarts the
   *  order (refetch from the top on a repeat). */
  /** 0.26.4 (capability "session_archive"): `archived` filters by archive state (default `exclude`). */
  | { type: "list_sessions"; requestId?: string; includeChildren?: boolean; before?: string | { updatedAt: string; sessionId: string }; limit?: number; archived?: SessionArchiveFilter }
  /** 0.26.4 (capability "session_archive"): archive (`archived: true`) or restore sessions, 1–100 at once,
   *  all or none: an id that is not this principal's session in this workspace refuses the whole message
   *  (`session_not_found`, `session_id_invalid`), nothing changed. Archiving keeps everything, and a run on an archived
   *  session leaves it archived (a client that sends one restores it first). Answered with `sessions_archived`. */
  | { type: "archive_sessions"; requestId?: string; sessionIds: string[]; archived: boolean }
  /** 0.26.4 (capability "session_archive"): delete a session for good: its record, transcript, logs, mail, parked
   *  question and plan, and those of its sub-agents. Refused `session_running` while it or a sub-agent runs (stop it
   *  first), `session_not_found` / `session_id_invalid` as for archive_sessions. The id stays dead: no message can
   *  address it again. Answered with `session_deleted`. */
  | { type: "delete_session"; requestId?: string; sessionId: string }
  /** 0.20.5: under hop_per_run, `hop` lists the models that HOP's key may use. */
  | { type: "list_models"; requestId?: string; hop?: string }
  /** 0.36.0 (capability "standing_allows"): the person's standing allows, answered with `allows`. */
  | { type: "list_allows"; requestId: string }
  /** 0.36.0 (capability "standing_allows"): take one back; answered with `allows` (the list after it), or `error` with a
   *  `StandingAllowRefusal` code. The next call it covered is asked again. */
  | { type: "revoke_allow"; requestId: string; allow: StandingAllowRef }
  | { type: "list_skills"; requestId?: string }
  /** yodex/2: `limit` returns the newest `limit` entries (before `before`, an entry uuid, when
   *  given); `session_history.hasMore` says whether older entries exist. */
  | { type: "load_session"; requestId?: string; sessionId: string; before?: string; limit?: number; /** 0.29.0 */ attachmentFiles?: true }
  | { type: "permission_response"; id: string; decision: "allow" | "deny"; reason?: string; /** U3: how far an allow reaches; one of the request's `offers`. Absent: "once". */ scope?: AnswerScope; store?: SessionStoreGrant; /** P3 2.6: the session the answered ask belongs to (the scheduler sets it). */ sessionId?: string; /** 0.26.0 (C8) */ delegated?: DelegatedCredential }
  /** yodex/2: the answer to a question_request, or to a parked question named by load_session. */
  | { type: "question_response"; id: string; outcome: AskOutcome; store?: SessionStoreGrant; /** P3 2.6: the session the answered park or ask belongs to; with it, `id` may be the projection's park id. */ sessionId?: string; /** 0.26.0 (C8) */ delegated?: DelegatedCredential }
  /** yodex/2: resume a session whose last run ended `needs_approval`, with the decision. */
  | { type: "approval_response"; sessionId: string; decision: "allow" | "deny"; reason?: string; store?: SessionStoreGrant; /** D-48: the park this answers (`pendingApproval.parkId`). Without it an answer is refused
   *  `approval_id_required` unless this engine showed that park and nothing has run since; another park held by now is
   *  refused `approval_stale`. Either refusal writes nothing. */ parkId?: string; /** P3 2.6: the park id as P1's inbox names the ask (`answers`); equal to `parkId`. */ id?: string; /** 0.26.0 (C8) */ delegated?: DelegatedCredential }
  /** yodex/2 (capability "subagents"): stop one running sub-agent; its `subagent end` event
   *  reports `cancelled`. The parent run continues. */
  | { type: "stop_subagent"; childSessionId: string }
  /** yodex/2 (capability "checkpoints"): the session's turns a rewind can go back to. */
  | { type: "checkpoints"; requestId?: string; sessionId: string }
  /** yodex/2 (capability "checkpoints"): restore files to before the human turn `beforeUuid`
   *  (a `user` event's uuid from the stream or session_history) and drop it and everything
   *  after from the conversation; the store keeps the history. Refused while a run is live. */
  | { type: "rewind"; requestId?: string; sessionId: string; beforeUuid: string }
  /** yodex/2 (capability "hop_per_run"): the HOPs this serve can run, for a HOP picker. */
  | { type: "list_hops"; requestId?: string }
  /** yodex/2 (capability "usage"): a session's spend so far, from the per-call ledger. */
  | { type: "session_usage"; requestId?: string; sessionId: string }
  /** yodex/2 (capability "effort"): defaults for later runs of the session; a field given as
   *  null clears it. Answered with session_defaults; a mode the HOP forbids is an error. */
  | { type: "set_session_defaults"; requestId?: string; sessionId: string; model?: string | null; effort?: EffortLevel | null; mode?: string | null }
  /** yodex/2 (capability "describe_hop"): the view of a HOP, the server's own when unnamed;
   *  `hop` bare or as `name@version` (a version that is not installed is an error). */
  | { type: "describe_hop"; requestId?: string; hop?: string }
  /** W3-1 (capability "hop_home"): the home of a HOP, the server's own when unnamed (`hop` as on describe_hop).
   *  `retry` (capability "home_retry"): the id of the block the person pressed Try again on (home.ts HomeRetry). */
  | { type: "get_home"; requestId: string; hop?: string; retry?: string }
  /** 0.22.0 (capability "schedules"): the schedules this principal may see; replies `schedules`. */
  | { type: "list_schedules"; requestId: string }
  | { type: "add_schedule"; requestId: string; schedule: ScheduleSpec }
  | { type: "update_schedule"; requestId: string; id: string; patch: Partial<ScheduleSpec> }
  | { type: "remove_schedule"; requestId: string; id: string }
  | { type: "run_schedule_now"; requestId: string; id: string }
  /** `before` is a slot; newest first. */
  | { type: "schedule_runs"; requestId: string; id: string; before?: string; limit?: number }
  /** 0.20.0 (capability "workspace_stats"): the aggregate over the server's workspace, days
   *  bucketed in `tz` (an IANA zone). `hop` (a name or `name@version`) or `project` narrows the
   *  scope; `sessions` pages `topSessions` (offset ≥ 0, limit 1–50, default 0/20). */
  | { type: "workspace_stats"; requestId?: string; range: StatsRange; tz: string; hop?: string; project?: string; sessions?: { offset: number; limit: number } }
  /** yodex/2: receive a session's idle events (a background child's end, a rewind) on this
   *  connection without loading its history. A run or load_session watches implicitly. */
  /** `noticesAfter` (capability "queue"): replay the session's `inbox_rejected` notices after this store seq (a
   *  reconnecting client's last seen `seq`) before anything else for it. */
  | { type: "watch"; sessionId: string; noticesAfter?: number; /** 0.29.0 */ attachmentFiles?: true }
  | WithdrawMessage
  /** 0.26.0 (capability "secret_reveal"): the card was redeemed; the engine records it, so history says `revealed`. */
  | { type: "secret_revealed"; sessionId: string; toolUseId: string }
  /** Internal to a front serve and its per-HOP children: a peer message for an idle session,
   *  delivered by the process that owns the session's inbox. Not for clients. */
  | { type: "deliver_mail"; sessionId: string; message: PeerMessage }
  /** tools-admin (capability "tools_admin"): tools-admin.ts. */
  | ToolsAdminClientMessage
  | MemoryClientMessage
  /** W3-C (capabilities "session_canvas", "home_overlay"): ui-state.ts. */
  | UiStateClientMessage
  /** (capability "apps") apps.ts. */
  | AppCallMessage
  /** 0.37.0 (capability "briefs") briefs.ts. */
  | BudgetResponseMessage
  /** 0.37.0 (capability "catch_up") catch-up.ts. */
  | CatchUpRequest
  /** 0.37.0 (capability "hop_trust") hop-install.ts. */
  | TrustHopMessage
  /** 0.42.0 (capability "hops_mine") hops-mine.ts. */
  | ListMineHopsMessage
  | InstallMineHopMessage
  /** 0.39.0 (capability "home_live") live-blocks.ts. */
  | LiveClientMessage;

export type ServerMessage =
  | {
      type: "ready";
      protocol: string;
      capabilities?: ServerCapability[];
      hop?: string;
      cwd?: string;
      /** 0.20.0 */
      engine?: EngineInfo;
      /** 0.32.0 (capability "viewer"): this connection's verified principal is the publication's author, on their own
       *  hosted instance. Absent for anyone else, and from a server without the capability (a client reads it as a user). */
      viewer?: ReadyViewer;
      /** 0.40.0 (capability "machine"). Absent from an older server: a client keeps its own default. */
      machine?: ReadyMachine;
      /** 0.40.0 (capability "web_search_state"). Absent from an older server: a client assumes nothing about web search. */
      webSearch?: ReadyWebSearch;
      /** 0.42.0: the model a run that names none runs on, sent when the person started this serve on one
       *  (`yodex serve --model`). A client names it as the default ahead of the HOP's declared model, when the HOP's
       *  list carries it, so a run started from the page is not put on another model than the one they chose.
       *  Absent: the client keeps its own rule. */
      defaultModel?: string;
      /** 0.42.0: the modes in which this serve's quick review (the permission judge) runs a command the mode would
       *  otherwise ask about, asking the person only when it objects or is unsure: cruise wherever a judge is on, and
       *  autopilot too where nothing confines the run (no sandbox). A client says so in its mode words. Absent: no
       *  review, or an older serve; the modes ask as their own words say. */
      reviewedModes?: Array<"recon" | "manual" | "cruise" | "autopilot">;
    }
  /** `childSessionId` (capability "subagents"): `event` belongs to that sub-agent of `sessionId`
   *  and rides the parent's connection while the child runs. */
  | { type: "event"; sessionId: string; childSessionId?: string; event: EngineEvent }
  | {
      type: "permission_request";
      id: string;
      sessionId: string;
      toolName: string;
      input: Record<string, unknown>;
      /** yodex/2: why the policy asked (a mode rule, or a HOP safety reason code). */
      reason?: string;
      safetyReason?: string;
      /** 0.26.6: a policy check reached no verdict on this call. Answer it per action: no session rule may. */
      noVerdict?: PolicyNoVerdict;
      /** 0.28.0: the tool's own statement of what the call will do (GenerateImage), for the card. */
      askDetail?: ToolAskDetail;
      /** U3: why the person is asked, from the engine (and the host's judge): the card's "Why am I being asked?". */
      why?: AskWhy;
      /** 0.37.0 (capability "criteria"): the acceptance criterion the agent said it is working toward when it made this
       *  call (`CriteriaSpec.working_on`), for the card's evidence. Absent when it said none. */
      criterion?: CriterionServed;
      /** U3: the allows this ask takes, as `permission_response.scope`. Absent: only "once" (an older serve). A
       *  person-only ask (a safety edge, an unchecked policy, a paid call) offers "once" alone. */
      offers?: AnswerScope[];
      /** 0.37.0 (capability "project_allow"): the rule a "project" answer writes. Present exactly when `offers` has it. */
      projectAllow?: ProjectAllowOffer;
      /** U3: what a "session" answer covers, in words ("git commands"; a tool's name). Present when `offers` has it. */
      grantCovers?: string;
    }
  /** yodex/2: the engine asks the person structured questions mid-run. */
  | { type: "question_request"; id: string; sessionId: string; questions: AskQuestion[] }
  /** 0.20.0: `hasMore` when rows exist past this page. */
  | { type: "sessions"; requestId?: string; sessions: SessionSummary[]; hasMore?: boolean }
  /** 0.26.4 (capability "session_archive"): the sessions now archived (`archivedAt` set) or restored. */
  | { type: "sessions_archived"; requestId?: string; sessionIds: string[]; archived: boolean; archivedAt?: string }
  /** 0.26.4 (capability "session_archive"): `deleted` is the session and every sub-agent session deleted with it. */
  | { type: "session_deleted"; requestId?: string; sessionId: string; deleted: string[] }
  | {
      type: "session_history";
      requestId?: string;
      sessionId: string;
      messages: SDKMessage[];
      /** yodex/2: a question parked for this session, answerable with question_response. */
      pendingQuestion?: { id: string; questions: AskQuestion[] };
      /** yodex/2: the last run ended at the safety edge; approval_response resumes it. */
      pendingApproval?: PendingApproval;
      /** yodex/2: a run is streaming on this session on another connection. */
      live?: boolean;
      /** yodex/2: older entries exist before the first one returned (paged load). */
      hasMore?: boolean;
      /** 0.25.0 (capability "queue", D-63): this person's runs a UI connection queued on the session, still waiting,
       *  in queue order. Sent on the newest page only (no `before`), and only to the session's owner. Each listed run
       *  is then followed as a `queued` one: its position updates, then its `done` or `inbox_rejected`. Runs queued
       *  through the API or a schedule are never listed. */
      pendingQueue?: PendingQueuedRun[];
      /** 0.26.0 (capability "secret_reveal"): the reveal cards of this page of history, with their state. */
      secretReveals?: SecretRevealCard[];
      /** 0.37.0 (capability "briefs", briefs.ts): the session's budget, on the newest page (no `before`). */
      budget?: BudgetView;
    }
  | { type: "models"; requestId?: string; models: Array<{ tag: string; displayName: string }> }
  /** yodex/2 (capability "mail"): how a `send` was delivered. `sent` = a run is live on the
   *  session and folds the text in at its next boundary; `queued` = the session is idle and the
   *  text waits in its event inbox for the next run. */
  | { type: "send_result"; requestId?: string; sessionId: string; status: "sent" | "queued" }
  /** yodex/2 (capability "checkpoints"): one row per human turn that opened a checkpoint.
   *  `userUuid` is the turn's `user` event, what `rewind.beforeUuid` names; `files` counts the
   *  pre-images kept for Write/Edit in that turn (shell edits are not tracked). */
  | { type: "checkpoints"; requestId?: string; sessionId: string; turns: Array<{ turn: number; ts: string; prompt: string; userUuid: string | null; files: number }> }
  /** yodex/2 (capability "checkpoints"): a rewind happened. Watchers of the session also get
   *  the persisted `rewind` event frame; the conversation now ends at `toUuid`. */
  | { type: "rewound"; requestId?: string; sessionId: string; turn: number; toUuid: string | null; restored: string[]; deleted: string[]; failed: Array<{ path: string; error: string }> }
  /** yodex/2 (capability "hop_per_run"): the HOPs this serve can run. */
  | { type: "hops"; requestId?: string; hops: HopInfo[] }
  /** yodex/2 (capability "effort"): the session's defaults after a set_session_defaults. */
  | { type: "session_defaults"; requestId?: string; sessionId: string; defaults: SessionDefaults }
  /** yodex/2 (capability "describe_hop"). */
  | { type: "hop"; requestId?: string; hop: HopView }
  /** 0.36.0 (capability "standing_allows"): every allow that still answers without asking, newest first. */
  | { type: "allows"; requestId: string; allows: StandingAllow[] }
  /** W3-1 (capability "hop_home"): the cached view, at once. */
  | ({ type: "home"; requestId: string } & HomeView)
  /** W3-1 (capability "hop_home"): one block after its refresh, on the connection that asked; replaces that block. */
  | { type: "home_update"; hop: string; block: HomeBlock }
  /** 0.22.0 (capability "schedules"). */
  | { type: "schedules"; requestId: string; schedules: ScheduleView[] }
  | { type: "schedule"; requestId: string; schedule: ScheduleView }
  | { type: "schedule_removed"; requestId: string; id: string }
  | { type: "schedule_firing"; requestId: string; firing: FiringView }
  | { type: "schedule_runs"; requestId: string; id: string; firings: FiringView[]; hasMore?: true }
  /** 0.22.0: a schedule's run started on this serve (hosted: the relay's run with `origin: schedule:<id>`; desktop:
   *  run_schedule_now); sent to the owner's open connections. No slot: `schedule_runs` has it. */
  | { type: "schedule_fired"; scheduleId: string; sessionId?: string; conversationId?: string; status: FiringView["status"]; reason?: string }
  /** yodex/2 (capability "usage"): totals over every model call of the session. `usd` is
   *  `compute_units * USD_PER_CU`, present when the gateway metered any call. */
  | {
      type: "session_usage";
      requestId?: string;
      sessionId: string;
      calls: number;
      usage: Usage;
      usd?: number;
      /** 0.20.0: per model, `ms` sums call durations and `computeUnits` the gateway's meter. */
      models: Record<string, { calls: number; usage: Usage; ms?: number; computeUnits?: number }>;
      /** 0.20.0: summed model-call time, and the session's created-to-updated span. */
      apiMs?: number;
      wallMs?: number;
      /** 0.20.0: tool requests by name. */
      tools?: Record<string, number>;
      /** 0.20.0: lines added and removed by edits, and the edit count. */
      code?: { added: number; removed: number; edits: number };
      /** 0.20.0: cache reads / prompt tokens over the session. */
      cache?: { hitRatio: number };
    }
  /** yodex/2 (capability "mail"): a peer message that reached an idle session the client is
   *  watching. The model sees it at the session's next run; a run in progress sees its mail
   *  itself, as a `user` event authored by the peer. */
  | { type: "mail"; sessionId: string; from: Author; text: string; correlationId?: string; ts: string }
  | { type: "skills"; requestId?: string; skills: Array<{ name: string; description: string }> }
  | {
      type: "done";
      requestId: string;
      sessionId: string;
      subtype: string;
      /** yodex/2: the run's usage, and the parked action when subtype is needs_approval. */
      usage?: Usage;
      pendingApproval?: PendingApproval;
      /** 0.21.0: the asks a detached run denied because no one could answer them. */
      denied?: Array<{ toolName: string; command: string; reason: string }>;
      /** 0.21.0: a question parked during this run (`load_session` carries it). */
      pendingQuestion?: true;
    }
  /** 0.20.0 (capability "workspace_stats"). */
  | ({ type: "workspace_stats"; requestId?: string } & WorkspaceStats)
  /** 0.20.5: `refusal` when the message is a model refusal (typed; see ModelRefusal). */
  | QueuedFrame
  | SecretRevealFrame
  | AbuseFlagFrame
  | InboxRejectedFrame
  | WithdrawnFrame
  /** tools-admin (capability "tools_admin"): tools-admin.ts. */
  | ToolsAdminServerMessage
  | MemoryServerMessage
  /** W3-C (capabilities "session_canvas", "home_overlay"): ui-state.ts. */
  | UiStateServerMessage
  /** (capability "apps") apps.ts. */
  | AppCallResultMessage
  /** 0.37.0 (capability "briefs") briefs.ts. */
  | BudgetFrame
  /** 0.37.0 (capability "catch_up") catch-up.ts. */
  | CatchUpFrame
  /** 0.37.0 (capability "hop_trust") hop-install.ts. */
  | HopTrustedFrame
  /** 0.42.0 (capability "hops_mine") hops-mine.ts. */
  | MineHopsFrame
  | HopInstalledFrame
  /** 0.39.0 (capability "home_live") live-blocks.ts. */
  | LiveServerMessage
  | {
      type: "error";
      message: string;
      requestId?: string;
      refusal?: ModelRefusal;
      /** D-48: a typed approval refusal; nothing was written, re-read the pending ask. P2 1.1 (capability "queue"): a
       *  run that could not be queued; nothing was queued. */
      code?: ErrorCode;
      /** With `code`, the session the refusal is about. */
      sessionId?: string;
      /** `withdraw_refused`: the item's state in P1 (`consumed`: it is running or ran; `rejected`). */
      state?: string;
      /** `inbox_full`: the session's pending items and its limit; retry after `retryAfterS` when given. */
      pending?: number;
      limit?: number;
      retryAfterS?: number;
    };

/** The typed `error.code`s. `withdraw_refused` carries P1's `state` of the item. */
export type ErrorCode =
  | "approval_id_required"
  | "approval_stale"
  | "inbox_full"
  | "request_id_conflict"
  | "queue_unavailable"
  | "withdraw_refused"
  /** 0.26.0 (C8 §3.2): a `delegated` credential was refused; nothing ran or was written. */
  | "delegated_not_accepted"
  | "delegated_not_declared"
  | "delegated_subject_mismatch"
  | "delegated_invalid"
  | "delegated_expired"
  /** 0.26.4 (capability "session_archive"): nothing was changed. `session_running`: the session or a sub-agent of it
   *  runs (stop it, then delete); `session_not_found`: no such session for this principal in this workspace, or one
   *  already deleted; `session_id_invalid`: an id that cannot name a session (path characters, too long, empty). */
  | "session_running"
  | "session_not_found"
  | "session_id_invalid"
  /** 0.26.5 (capability "incognito"): `incognito_unavailable`: the engine cannot keep memory off for this run (a hosted
   *  memory grant, a remote session store, a child serve without the capability, a session whose mode cannot be read);
   *  `memory_mode_fixed`: the run named a memory mode other than the session's. Nothing ran or was created. */
  | "incognito_unavailable"
  | "memory_mode_fixed"
  /** W3-2: a message's `hop` (on run, get_home, describe_hop, list_models, workspace_stats, a schedule) is a HOP name
   *  with an optional `@x.y.z`, never a path; `hop_not_installed`: get_home names a HOP this serve does not have.
   *  Nothing ran and no child serve was started. */
  | "hop_ref_invalid"
  | "hop_not_installed"
  /** tools-admin (capability "tools_admin"): tools-admin.ts. */
  | ToolsAdminErrorCode
  /** W2-K (capability "memory_correct"): a memory message the serve could not read; the message names the field. */
  | MemoryErrorCode
  /** W3-C (capabilities "session_canvas", "home_overlay"): ui-state.ts. */
  | UiStateErrorCode
  /** 0.36.0 (capability "standing_allows"): approval.ts. */
  | StandingAllowRefusal
  /** 0.37.0 (capability "criteria"): criteria.ts. */
  | CriteriaRefusal
  /** 0.37.0 (capability "briefs"): briefs.ts. */
  | BriefErrorCode
  /** 0.37.0 (capability "catch_up"): catch-up.ts. */
  | CatchUpErrorCode
  /** 0.37.0 (capability "hop_trust"): hop-install.ts. */
  | HopTrustErrorCode
  /** 0.42.0 (capability "hops_mine"): hops-mine.ts. */
  | MineHopsErrorCode
  /** 0.39.0 (capability "home_live"): live-blocks.ts. */
  | LiveRefusal;

/** P2 1.1 (capability "queue"): the run was queued on the session's inbox behind another holder's turn. `position` is
 *  the store's (1 = next to run; answers to open asks go first), null when the item no longer waits (a replay of one
 *  already run or rejected). Re-sent, without `replayed`, whenever the position changes. The client now watches the
 *  session: the turn's frames follow, ending in a `done` carrying this `requestId`, or an `inbox_rejected` for it. */
export interface QueuedFrame {
  type: "queued";
  requestId: string;
  sessionId: string;
  position: number | null;
  inboxSeq: number;
  replayed?: true;
}

/** 0.25.0 (capability "queue", D-63): a run waiting in the session's inbox that a UI connection queued, with its own
 *  words, so a reloaded client can show it queued again and withdraw it (`withdraw` needs only its `requestId`).
 *  `position` is the store's, as on `queued`. */
export interface PendingQueuedRun {
  requestId: string;
  position: number;
  inboxSeq: number;
  prompt: string;
  blocks?: ContentBlock[];
}

/** P2 1.1 (capability "queue"): the store rejected a queued item (P1's rejection `code`: session_stopped, withdrawn,
 *  delivery_timeout, engine_config, ...), sent to every client watching the session. `seq` is the notice's store seq
 *  (`watch.noticesAfter` on reconnect). Unknown codes render generically. */
export interface InboxRejectedFrame {
  type: "inbox_rejected";
  sessionId: string;
  requestId: string;
  code: string;
  seq?: number;
}

/** P2 1.1 (capability "queue"): stop while queued. The client's queued run is withdrawn through P1 (`withdrawn`); one
 *  no longer pending is `error {code: "withdraw_refused", state}`. */
export interface WithdrawMessage {
  type: "withdraw";
  requestId: string;
  sessionId: string;
}

/** The answer to `withdraw`: the item is rejected `withdrawn` and will not run. */
export interface WithdrawnFrame {
  type: "withdrawn";
  requestId: string;
  sessionId: string;
}

export const PROTOCOL_VERSION = "yodex/2";

/**
 * 0.20.3: the close a serve sends on a WebSocket (`/ws`, and `terminal/ws` with the capability
 * "terminal") whose upgrade carried a credential that is not this serve's token: the
 * `yodex_token` cookie, `?token=` or a Bearer header, wrong or missing. A rebind mints a new
 * token, so a page opened before it is refused this way. The same credential can never succeed:
 * the client stops retrying and asks the person to reopen the workspace link. Every other close
 * is the transport's (1006 a dropped connection, 1001 a serve going away) and may be retried;
 * the terminal's own codes are 1000 / 4001 a shell that exited zero / non-zero, 4002 the
 * terminal unavailable, 4003 too many terminals, 1009 an input frame over 64 KiB.
 * A request from another origin is refused over HTTP before any socket exists.
 */
export const CLOSE_CREDENTIAL_REFUSED = { code: 4401, reason: "credential refused" } as const;
/** 0.21.0: the upgrade carried no principal headers, or a signature the secret does not verify. */
export const CLOSE_PRINCIPAL_REFUSED = { code: 4403, reason: "principal refused" } as const;

/** This package's version, sent as `ready.engine.harnessProtocol`. Kept equal to package.json
 *  (a test checks). */
export const HARNESS_PROTOCOL_VERSION = "0.42.0";

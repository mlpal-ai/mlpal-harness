import { gatewayImages, type ImageGateway } from "./images";
import type {
  BudgetSubject,
  ContentBlock,
  Message,
  SpendCode,
  StopReason,
  StreamDelta,
  Usage,
} from "@mlpal/harness-protocol";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerSecret } from "../obs/redact";
import { type Logger, silentLogger } from "../obs/logger";
import { type RunStamp, traceHeaders } from "../telemetry/stamp";
import { type Metrics, noopMetrics } from "../obs/metrics";
import { MALFORMED_INPUT_KEY, parseJsonLenient } from "../tools/json";
import { parseSSE } from "./sse";
import { resolveUploads } from "./uploads";
import type { UploadReader } from "../store/uploads";

/** A static key or a function returning the current key (rotating credentials). */
export type KeyProvider = string | (() => string);
export function resolveApiKey(k: KeyProvider): string {
  return typeof k === "function" ? k() : k;
}

/** The platform's gateway credential (contract P6 §"Scoped gateway tokens"): the scoped per-session token, a file
 *  (P3b `/run/session/gateway.token`) the scheduler rewrites in place, read on every request. A `401
 *  invalid_api_key` re-reads it once and retries once before the run ends as the typed refusal. */
export interface SessionTokenFile {
  tokenFile: string;
}

export type GatewayCredential = KeyProvider | SessionTokenFile;

const isSessionToken = (c: GatewayCredential): c is SessionTokenFile => typeof c === "object";

/** The session token file's content now. The path is named in an error, the value never. */
export function readSessionToken(file: string): string {
  let token: string;
  try {
    token = readFileSync(file, "utf8").trim();
  } catch (e) {
    throw new GatewayError(`gateway token file ${file} is unreadable (${(e as NodeJS.ErrnoException).code ?? "error"})`, 0, "http");
  }
  if (!token) throw new GatewayError(`gateway token file ${file} is empty`, 0, "http");
  registerSecret("gateway session token", token); // masked wherever a tool result would echo it
  return token;
}

export interface GatewayConfig {
  baseUrl: string;
  /** The key, or a provider read at every request — a rotating credential (a HOP keyring whose
   *  bundle is re-minted on a TTL) must never be captured at construction — or, on the platform, the
   *  session token file. */
  apiKey: GatewayCredential;
  /** Anthropic API version header. The gateway forwards it. */
  anthropicVersion?: string;
  maxRetries?: number;
  /** Whole-turn resume attempts across a mid-stream connection drop (laptop sleep). Default 8. */
  maxResume?: number;
  /** Per-call total timeout (connect + stream). Default 300s. */
  timeoutMs?: number;
  /** External cancellation — aborting it stops the request and stream. */
  signal?: AbortSignal;
  logger?: Logger;
  metrics?: Metrics;
  /** C6: the end user an owner-paid run stands for (RunContext `gateway.on_behalf_of`), sent on every call as
   *  `X-MLPal-On-Behalf-Of` so the gateway's per-end-user caps apply. 1–64 printable ASCII characters, no spaces. */
  onBehalfOf?: string;
  /** Time for the retry waits, injectable so tests run on a manual clock. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** 0.29.0: where upload references are read back to bytes at each call (gateway/uploads.ts). Absent: a reference
   *  reaches the model as a line saying its file is not here. */
  uploads?: UploadReader;
}

/** C6's value shape for `X-MLPal-On-Behalf-Of`. */
export const ON_BEHALF_OF = /^[\x21-\x7e]{1,64}$/;

export interface ToolSchema {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/** The gateway's universal reasoning-effort ladder (one ordinal scale on both wires; per-model
 *  supported rungs are in the catalog as `effortLevels`). A rung a model lacks is clamped toward
 *  intent by the gateway and reported back — see `ModelResult.effort`. */
export type Effort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORT_LADDER: readonly Effort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The effort every small side call sends: a prompt hook, a summary or condensation, the classifier, a suggestion, an
 *  aside, the watcher (the permission judge alone reasons: `JUDGE_EFFORT`). Each answers in a few hundred tokens; with
 *  no effort a reasoning model runs at its default and can spend the whole budget thinking and answer nothing
 *  (gpt-6-luna at max_tokens 200: 57 of 98 calls in a day). Unset effort means the model's default at the gateway,
 *  never `none`, so the caller says it. The gateway maps `none` per model: OpenAI `reasoning.effort: none`, Anthropic
 *  thinking off, the lowest rung where a model has no `none` (Gemini `minimal`, Opus `low`), dropped where a model has
 *  no lever; the X-MLPal-Reasoning-Effort header reports what ran. */
export const SIDE_CALL_EFFORT: Effort = "none";

export interface ModelRequest {
  model: string;
  system?: string;
  messages: Message[];
  tools?: ToolSchema[];
  toolChoice?: { type: "auto" | "any" } | { type: "tool"; name: string };
  maxTokens: number;
  temperature?: number;
  /**
   * Reasoning effort — the current Anthropic control (adaptive thinking + a discrete effort level),
   * sent as `output_config.effort`. A behavioural signal over *all* tokens (text, tool calls, and
   * thinking), not a token cap: lower effort takes fewer steps and tool calls, higher effort thinks
   * and explores more. This replaced the old `thinking.budget_tokens` knob, which the latest models
   * reject (400) — hence there is no request-side `thinking` field here. Adaptive thinking is on by
   * default; the model still emits thinking blocks in the response, which the stream parser handles.
   * Anthropic-only: it's a vendor control, so the client sends it solely for `claude-*` models and
   * leaves GPT/Gemini on their own defaults (they'd ignore it anyway).
   */
  effort?: Effort;
  /** Per-call cancellation, combined with the client-level signal + timeout. */
  signal?: AbortSignal;
  /** telemetry v1: the stamp and a per-call id; the request carries W3C `traceparent`/`baggage`
   *  derived from them, so the gateway's own span and usage row join the harness's run trace. */
  trace?: { stamp: RunStamp; callId: string };
  /**
   * Ordered same-tier fallback models. If the primary `model` fails transiently *before* emitting
   * any content, the stream fails over to the next one instead of erroring — same-tier resilience
   * from the catalog. Never used once content has been emitted (that would duplicate output). A model of another
   * family than `model` is tried only after a hard failure of `model` (`isHardFailure`), never because it was slow.
   */
  fallbackModels?: string[];
  /** D-53 `model.fallback: deny`: an answer from another model than the one named fails the call (with no
   *  `fallbackModels` the client never fails over itself). */
  noFallback?: boolean;
}

/** What a model call cost, as a run counts it: the token usage with the gateway's compute units (header or trailer). */
export function chargedUsage(r: Pick<ModelResult, "usage" | "computeUnits">): Usage {
  return { ...r.usage, ...(r.computeUnits !== undefined ? { compute_units: r.computeUnits } : {}) };
}

export interface ModelResult {
  model: string;
  message: Message; // assistant message (text + tool_use + thinking blocks)
  usage: Usage;
  stopReason: StopReason | null;
  /** D-53: set when another model than the one requested answered (`model` is it); every switch was also announced
   *  as a `model_switch` delta when it happened. */
  fallback?: { from: string; reason: string; code: string };
  /** Pass-through cost from the X-MLPal-Compute-Units response header (1 CU = $10, no markup).
   *  Non-streaming responses only — streaming carries no cost header by design (headers precede
   *  the body), so on yodex's streamed turns this is absent; derive from `usage` if a per-turn
   *  figure is needed. Absent ≠ 0: missing/unparseable means "unknown", never "free". */
  computeUnits?: number;
  /** From the gateway's opt-in usage trailer (`event: mlpal_usage`, requested with
   *  X-MLPal-Usage-Event: 1): where the call was served and its trace id, for attribution. */
  servingBackend?: string;
  traceId?: string;
  reasoningTokens?: number;
  /** Requests sent to produce this result: 1 when the first one answered. More means handshake
   *  retries, pre-content stream retries, mid-stream resumes or a model failover, and the caller's
   *  wall time for the call includes their waits (a hung attempt is up to `timeoutMs` of silence). */
  attempts?: number;
  /** From the X-MLPal-Reasoning-Effort header ("requested->applied"): what the gateway actually ran
   *  after clamping to the model's supported rungs; `applied` is "unsupported" for a model with no
   *  effort lever. Present only when effort was sent. */
  effort?: { requested: string; applied: string };
}

/** X-MLPal-Reasoning-Effort: "requested->applied" (applied = a ladder rung, or the literal
 *  `unsupported` for a model with no effort lever) → structured, or undefined when absent. */
export function parseEffortHeader(headers: Headers): { requested: string; applied: string } | undefined {
  const raw = headers.get("x-mlpal-reasoning-effort");
  const m = raw?.match(/^\s*([a-z]+)\s*->\s*([a-z]+)\s*$/i);
  return m ? { requested: m[1]!.toLowerCase(), applied: m[2]!.toLowerCase() } : undefined;
}

/** The callModel seam. GatewayClient is the production implementation; tests inject fakes. */
/** A delegation outcome reported to the gateway (POST /v1/feedback) to turn static benchmark seeds
 *  into measured, usage-driven rankings. Fire-and-forget — never on a request's hot path. */
export interface Feedback {
  model: string;
  /** One of the catalog's quality_dimensions, e.g. "coding". */
  task_type: string;
  /** accepted = output used as-is; retried = worked after a retry; escalated = wasn't good enough,
   *  redone on a stronger model (the most valuable signal); failed = hard fail. */
  outcome: "accepted" | "retried" | "escalated" | "failed";
  /** The model that succeeded instead — set only when outcome = "escalated". */
  escalated_to?: string;
  trace_id?: string;
}

export interface ModelClient {
  stream(req: ModelRequest): AsyncGenerator<StreamDelta | ModelSwitch, ModelResult, void>;
  /** Report a delegation outcome; fire-and-forget, must never throw or block the caller. */
  postFeedback?(fb: Feedback): void;
  /** The gateway's images API on this client's credential (GenerateImage), when it has one. */
  images?(): ImageGateway;
}

/** X-MLPal-Compute-Units → number, or undefined when missing/unparseable. Headers.get is
 *  case-insensitive per spec. Never coerce absence to 0 — "unknown cost" and "free" are
 *  different facts, and billing displays must be able to tell them apart. */
export function parseComputeUnits(headers: Headers): number | undefined {
  const raw = headers.get("x-mlpal-compute-units");
  if (raw === null) return undefined;
  const v = Number.parseFloat(raw);
  return Number.isFinite(v) ? v : undefined;
}

export type GatewayErrorType = "http" | "timeout" | "cancelled" | "stream" | "network";

/** The gateway's spend codes. They concern the account, not the model, so another model gets the same answer: a call
 *  that meets one is never failed over. The two `_unavailable` codes are transient and retried within
 *  SPEND_RETRY_ATTEMPTS requests or SPEND_RETRY_BUDGET_MS from the first, whichever ends first. */
const SPEND_CODES: ReadonlySet<string> = new Set<SpendCode>(["budget_exceeded", "wallet_empty", "budget_unavailable", "billing_unavailable"]);
const SPEND_RETRIED: ReadonlySet<string> = new Set<SpendCode>(["budget_unavailable", "billing_unavailable"]);
export const SPEND_RETRY_ATTEMPTS = 3;
export const SPEND_RETRY_BUDGET_MS = 20_000;

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** A gateway machine field (error type, code, cap subject) that is safe to carry and show. */
const MACHINE_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;

/** A cap's `subject` as the body names it, kept as sent so a subject newer than this build still reaches the
 *  refusal: a machine token of 1–64 characters, else absent. */
export type CapSubject = BudgetSubject | (string & {});

/** The `error` object of a non-2xx body (the Anthropic-wire envelope), string fields only: a
 *  machine field of another type (or `reset_at: null`) is absent, never coerced or read from prose. */
function errorFields(body: unknown): { message?: string; type?: string; code?: string; model?: string; window?: string; resetAt?: string; subject?: CapSubject } {
  const e = (body as { error?: unknown } | null)?.error;
  if (typeof e !== "object" || e === null) return {};
  const f = e as Record<string, unknown>;
  const subject = str(f.subject);
  return { message: str(f.message), type: str(f.type), code: str(f.code), model: str(f.model), window: str(f.window), resetAt: str(f.reset_at), ...(subject && MACHINE_TOKEN.test(subject) ? { subject } : {}) };
}

/** Why a call left a model, as a low-cardinality code and a reason built only from the gateway's machine fields
 *  (status, error type, error code), never from provider text (D-53 review I3: a provider message can echo a key or
 *  an account id). */
export function switchReason(err: GatewayError): { reason: string; code: string } {
  if (err.kind !== "http") return { reason: err.kind, code: err.kind };
  const code = err.status >= 500 ? "http_5xx" : `http_${err.status}`;
  const machine = [err.errorType, err.code].filter((x): x is string => typeof x === "string" && MACHINE_TOKEN.test(x));
  return { reason: `gateway ${err.status}${machine.length ? ` ${machine.join(" ")}` : ""}`, code };
}

/** A model the request names that the gateway resolves itself: the `mlpal` meta-models, and a person's own
 *  connection (`user/…`, BYOM), whose served id is the provider's. A different model in the answer is the routing it
 *  asked for, not a substitution. */
const resolvedByGateway = (model: string) => /^mlpal(-|$)/.test(model) || model.startsWith("user/");

/** The model id behind a serving backend's spelling (D-53 re-review R1-1), ported from the gateway's own
 *  `canonical_model_id` (mlpal-assistants-service `adapters/anthropic.py` and `adapters/openai.py` at 4157a56):
 *  Bedrock inference profiles `global.anthropic.claude-opus-5`, `us.anthropic.claude-…-v1:0`, `global.openai.<id>`,
 *  Vertex `claude-opus-5@20260801`. Only Bedrock's `-vN:N` version form is stripped (R2-1: `deepseek-v3` and
 *  `deepseek-v4` stay distinct); a date is not stripped here (see `sameModel`). */
export function canonicalModelId(model: string): string {
  let m = model.toLowerCase();
  if (m.includes(".anthropic.")) m = m.split(".anthropic.")[1]!;
  else if (m.startsWith("anthropic.")) m = m.slice("anthropic.".length);
  for (const prefix of ["global.openai.", "us.openai.", "eu.openai.", "openai."]) if (m.startsWith(prefix)) m = m.slice(prefix.length);
  return m.replace(/@.*$/, "").replace(/-v\d+:\d+$/, "");
}

const DATED = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;

/** Whether `served` is the model `requested` named. A dated release (`-20260801`, `-2026-09-01`) of an undated name is
 *  the same model; when the request named a dated snapshot, only that snapshot is (R2-1). */
export function sameModel(requested: string, served: string): boolean {
  const r = canonicalModelId(requested);
  const s = canonicalModelId(served);
  return r === s || (!DATED.test(r) && s.replace(DATED, "") === r);
}

/** Model families (0.38.0): who makes a model, read from its id. A switch within a family keeps the HOP's prompt and
 *  tool conventions; a switch across families is what the person must see (the fallback rule, 6 Dec 2026). */
const FAMILY_PREFIXES: ReadonlyArray<[RegExp, string]> = [
  [/^(?:claude|opus|sonnet|haiku|fable)(?:-|$)/, "anthropic"],
  [/^(?:gpt|chatgpt|codex|o\d)(?:-|$|\.)/, "openai"],
  [/^(?:gemini|gemma)(?:-|$)/, "google"],
  [/^llama/, "meta"],
  [/^(?:mistral|mixtral|codestral|ministral|pixtral)/, "mistral"],
  [/^(?:nova|titan)(?:-|$)/, "amazon"],
  [/^command(?:-|$)/, "cohere"],
];

/** A backend's spelling `<region>.<vendor>.<model>` (Bedrock: `us.meta.llama…`, `us.deepseek.r1-v1:0`,
 *  `global.moonshotai.kimi-k2…`): the vendor is the family, named or not. */
const REGION_VENDOR = /^(?:us|eu|apac|ap|ca|sa|global|us-gov)\.([a-z][a-z0-9-]*)\.[a-z0-9]/;
/** `<vendor>.<model>` without a region (`amazon.nova-pro-v1:0`): a known vendor only, so a dotted version such as
 *  `qwen3.5-max` is not read as a vendor. */
const BARE_VENDOR = /^([a-z][a-z0-9]*)\.[a-z]/;
const VENDOR_FAMILY: Readonly<Record<string, string | undefined>> = { anthropic: "anthropic", openai: "openai", google: "google", meta: "meta", mistral: "mistral", amazon: "amazon", cohere: "cohere", deepseek: "deepseek", qwen: "qwen", ai21: "ai21", writer: "writer" };

/** The family of `model` (`anthropic`, `openai`, `google`, `meta`, ..., else the id's leading word: `deepseek`, `qwen`),
 *  or undefined for a model the gateway resolves itself (`mlpal*`, a person's own `user/…`): which family answers is
 *  then unknown, so it never counts as the same family. */
export function modelFamily(model: string): string | undefined {
  if (resolvedByGateway(model)) return undefined;
  const id = canonicalModelId(model);
  const regional = id.match(REGION_VENDOR)?.[1];
  if (regional) return VENDOR_FAMILY[regional] ?? regional;
  const vendor = VENDOR_FAMILY[id.match(BARE_VENDOR)?.[1] ?? ""];
  if (vendor) return vendor;
  for (const [prefix, family] of FAMILY_PREFIXES) if (prefix.test(id)) return family;
  return id.match(/^[a-z]+/)?.[0];
}

/** Both models are of one known family. */
export function sameFamily(a: string, b: string): boolean {
  const fa = modelFamily(a);
  return fa !== undefined && fa === modelFamily(b);
}

/**
 * Why a call failed, as the failover reads it (the fallback rule, 6 Dec 2026: a switch to another model family happens
 * only on a clear, hard failure of the main model, never because it is slow). Only `outage` and `unavailable` let a call
 * leave the main model's family; a same-family alternate is still tried on any retryable failure.
 *
 * - `outage`: a 5xx answer to the request other than 504 (500, 502, 503, 529), after the retries, or a stream error
 *   event `overloaded_error`. The provider is failing this model.
 * - `unavailable`: the gateway does not serve the model (404 `model_not_found`, `model_unavailable`). Not retried.
 * - `upstream`: any other error event in the stream (a generic `api_error`). The gateway opens the stream before the
 *   provider answers, so a provider that times out or stalls arrives as one of these; it may be slowness, so it never
 *   switches families. It fails visibly once the same family is exhausted (the trade-off: a real outage that only shows
 *   mid-stream ends the call instead of switching).
 * - `slow`: the client's timeout, 408, 504, a stream `timeout_error`. Waiting longer is the remedy, not another family.
 * - `throttled`: 429 or a stream `rate_limit_error`. Capacity with a retry-after, the commonest path to silent drift.
 * - `network`: the link between this client and the gateway; another model would cross the same link.
 * - `request`: any other 4xx (400, 409, 413 too long, an unknown path): another model gets the same request. Only a
 *   retryable one (409) is retried, and fails over within the family.
 * - `policy`, `spend`, `cancelled`: typed refusals and a cancel; never failed over (unchanged).
 */
export type GatewayFailureClass = "outage" | "unavailable" | "upstream" | "slow" | "throttled" | "network" | "request" | "policy" | "spend" | "cancelled";

/** The gateway's codes for a model it does not serve here. */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set(["model_not_found", "model_unavailable"]);

export function gatewayFailureClass(err: GatewayError): GatewayFailureClass {
  if (err.kind === "cancelled") return "cancelled";
  if (err.spendCode) return "spend";
  if (err.modelAccessDenied || err.code === "fallback_denied") return "policy";
  if (err.code !== undefined && UNAVAILABLE_CODES.has(err.code)) return "unavailable";
  if (err.kind === "timeout") return "slow";
  if (err.kind === "network") return "network";
  if (err.kind === "stream") {
    if (err.errorType === "overloaded_error") return "outage";
    if (err.errorType === "timeout_error") return "slow";
    if (err.errorType === "rate_limit_error") return "throttled";
    if (err.errorType === "invalid_request_error" || err.errorType === "request_too_large") return "request";
    return "upstream";
  }
  if (err.status === 408 || err.status === 504) return "slow";
  if (err.status === 429) return "throttled";
  if (err.status >= 500 && err.status < 600) return "outage";
  return "request";
}

/** A failure that lets the call leave the main model's family. */
export function isHardFailure(err: GatewayError): boolean {
  const c = gatewayFailureClass(err);
  return c === "outage" || c === "unavailable";
}

/** D-53: the call is about to be served by a model other than the one it named — announced when it happens, before
 *  that model's first delta: a client failover to the next rung (`code` from the error that ended the rung, or
 *  `model_refused` for a rung the policy refused), or the gateway answering with another model (`gateway_swap`). */
export interface ModelSwitch {
  type: "model_switch";
  from: string;
  to: string;
  code: string;
  reason: string;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly kind: GatewayErrorType = "http",
    readonly errorType?: string,
    /** The gateway's machine code (`error.code` of a non-2xx body: `model_access_denied` 0.20.5,
     *  `budget_exceeded` 0.22.1) and the model it refused, when the body names one. */
    readonly code?: string,
    readonly model?: string,
    /** `budget_exceeded` (0.22.2): the budget window the spent cap belongs to and the ISO-8601
     *  instant it resets, when the body names them (`error.window`, `error.reset_at`). */
    readonly window?: string,
    readonly resetAt?: string,
    /** What the request authenticated with: a key, or the platform's session token file (P6). */
    readonly credential: "key" | "session_token" = "key",
    /** `budget_exceeded` (0.26.0, C6): whose cap is spent (`error.subject`), when the body names one. */
    readonly subject?: CapSubject,
    /** The body's `error.message` as the gateway wrote it, without the status prefix `message` carries. */
    readonly gatewayMessage?: string,
  ) {
    super(message);
    this.name = "GatewayError";
  }

  /** The HOP's model policy (or the key's) refused the model, or the session token's `models_allow` did
   *  (`model_not_allowed`, P6 1.1): never retried, reported typed. */
  get modelAccessDenied(): boolean {
    return this.code === "model_access_denied" || this.code === "model_not_allowed";
  }

  /** The gateway refused the session token itself (revoked key, bad signature, expired) after its re-read: the
   *  run ends as the typed refusal, never as an untyped failure. A key's 401 stays untyped. */
  get sessionTokenRejected(): boolean {
    return this.credential === "session_token" && this.status === 401 && this.code === "invalid_api_key";
  }

  /** A budget cap of the key is spent (the gateway's typed 403, or 402 on the OpenAI wire): never retried, reported typed. */
  get budgetExceeded(): boolean {
    return this.code === "budget_exceeded";
  }

  /** One of the gateway's spend codes (read from `error.code`, whatever the status): never failed over, reported typed. */
  get spendCode(): SpendCode | undefined {
    return this.code !== undefined && SPEND_CODES.has(this.code) ? (this.code as SpendCode) : undefined;
  }

  /** Transient failures worth retrying. Cancellation never is. */
  get retryable(): boolean {
    if (this.kind === "cancelled") return false;
    if (this.spendCode) return SPEND_RETRIED.has(this.spendCode);
    if (this.code === "fallback_denied") return false; // model.fallback: deny refused an answer from another model
    if (this.kind === "timeout") return true;
    if (this.kind === "network") return true;
    return (
      this.status === 408 ||
      this.status === 409 ||
      this.status === 429 ||
      this.status === 529 ||
      (this.status >= 500 && this.status < 600)
    );
  }
}

type AccBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature?: string }
  | { type: "tool_use"; id: string; name: string; json: string };

function isAbort(e: unknown): boolean {
  return e instanceof DOMException && (e.name === "AbortError" || e.name === "TimeoutError");
}

// Connection-level failure signatures (socket reset, DNS/route loss, undici stream teardown). These
// are what a suspend/resume (laptop lid) throws when the frozen socket is torn down on wake. fetch
// wraps the OS error in a TypeError whose `cause` carries the real code, so we recurse into `cause`.
const NETWORK_RE =
  /econnreset|econnrefused|econnaborted|enetdown|enetunreach|ehostunreach|etimedout|eai_again|enotfound|epipe|fetch failed|network|socket|connection (?:closed|reset|refused|error|terminated|aborted)|terminated|other side closed|premature close|stream (?:closed|ended)/i;

function isNetworkError(e: unknown): boolean {
  if (e instanceof GatewayError) return e.kind === "network";
  if (e instanceof Error && NETWORK_RE.test(`${e.name}: ${e.message}`)) return true;
  if (e && typeof e === "object" && "cause" in e) return isNetworkError((e as { cause: unknown }).cause);
  return false;
}

function anySignal(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const present = signals.filter((s): s is AbortSignal => s !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  return AbortSignal.any(present);
}

/**
 * Anthropic prompt caching for the growing conversation. buildBody already caches the static
 * prefix (tools + system) behind one breakpoint; without a second, moving breakpoint the whole
 * conversation history is re-sent as fresh input every turn (~45% cache-hit measured). We mark the
 * last two messages' final block as ephemeral breakpoints — Anthropic's sliding-window pattern:
 * each turn reads the prefix cached last turn and writes the newly-extended prefix, lifting the
 * cache-hit rate toward ~90%. Non-Anthropic backends: the gateway strips these markers and relies
 * on prefix stability (which yodex already provides) so they auto-cache the same prefix. Returns
 * raw JSON (not typed Message) so cache_control can sit on any block type, not just text.
 */
export function withConversationCache(messages: Message[]): unknown[] {
  const n = messages.length;
  const mark = new Set<number>();
  if (n >= 1) mark.add(n - 1);
  if (n >= 2) mark.add(n - 2);
  return messages.map((m, i) => {
    if (!mark.has(i)) return m;
    const blocks =
      typeof m.content === "string"
        ? [{ type: "text", text: m.content }]
        : m.content.map((b) => ({ ...b }) as Record<string, unknown>);
    if (blocks.length > 0) {
      blocks[blocks.length - 1] = {
        ...blocks[blocks.length - 1],
        cache_control: { type: "ephemeral" },
      };
    }
    return { role: m.role, content: blocks };
  });
}

export class GatewayClient implements ModelClient {
  private readonly baseUrl: string;
  private readonly apiKey: GatewayCredential;
  private readonly anthropicVersion: string;
  private readonly maxRetries: number;
  private readonly maxResume: number;
  private readonly timeoutMs: number;
  private readonly externalSignal?: AbortSignal;
  private readonly logger: Logger;
  private readonly metrics: Metrics;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly uploads: UploadReader | undefined;

  constructor(cfg: GatewayConfig) {
    this.baseUrl = cfg.baseUrl.replace(/\/$/, "");
    this.apiKey = cfg.apiKey;
    this.anthropicVersion = cfg.anthropicVersion ?? "2023-06-01";
    this.maxRetries = cfg.maxRetries ?? 3;
    this.maxResume = cfg.maxResume ?? 8;
    this.timeoutMs = cfg.timeoutMs ?? 300_000;
    this.externalSignal = cfg.signal;
    this.logger = cfg.logger ?? silentLogger;
    this.metrics = cfg.metrics ?? noopMetrics;
    this.sleep = cfg.sleep ?? sleep;
    this.now = cfg.now ?? Date.now;
    this.uploads = cfg.uploads;
    if (cfg.onBehalfOf !== undefined && !ON_BEHALF_OF.test(cfg.onBehalfOf)) throw new Error("gateway on-behalf-of must be 1-64 printable ASCII characters with no spaces (C6)");
    this.onBehalf = cfg.onBehalfOf !== undefined ? { "x-mlpal-on-behalf-of": cfg.onBehalfOf } : {};
  }

  /** C6: the header every call carries on an owner-paid run; empty otherwise. */
  private readonly onBehalf: Record<string, string>;

  /** Report a delegation outcome to the gateway (POST /v1/feedback). Fire-and-forget: it starts the
   *  request and returns immediately, and any failure (network, timeout, non-2xx) is swallowed — this
   *  is best-effort telemetry that must never affect the delegation it describes. */
  postFeedback(fb: Feedback): void {
    this.metrics.increment("gateway.feedback", 1, { outcome: fb.outcome });
    let authorization: string;
    try {
      authorization = `Bearer ${this.bearer()}`;
    } catch (e) {
      // No credential now (an unreadable token file): a dropped feedback event is fine, a silent one is not.
      this.logger.warn("feedback dropped: no gateway credential", { error: (e as Error).message });
      return;
    }
    void fetch(`${this.baseUrl}/v1/feedback`, {
      method: "POST",
      headers: {
        ...this.onBehalf,
        authorization,
        "content-type": "application/json",
        "anthropic-version": this.anthropicVersion,
      },
      body: JSON.stringify(fb),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {
      // best-effort — a dropped feedback event is fine
    });
  }

  async *stream(req: ModelRequest): AsyncGenerator<StreamDelta | ModelSwitch, ModelResult, void> {
    const started = Date.now();
    const spendStarted = this.now();
    const userSignal = anySignal(this.externalSignal, req.signal);
    this.metrics.increment("gateway.calls", 1, { model: req.model });
    // Once per call, before any attempt: a retry or a failover sends the same bytes.
    const messages = await resolveUploads(req.messages, this.uploads, (s, why) => {
      this.logger.warn("gateway.upload_unresolved", { sha256: s.sha256.slice(0, 12), media_type: s.media_type, reason: why });
      this.metrics.increment("gateway.upload_unresolved", 1, { reason: why });
    });
    // Model failover ladder: primary first, then same-tier alternates from the catalog. We advance
    // to the next model only after exhausting same-model retries, and only pre-content.
    const models = [req.model, ...(req.fallbackModels ?? []).filter((m) => m && m !== req.model)];
    // Pre-content stream retry: a stream that dies before emitting ANY delta (a transient drop
    // after a 200, an early 5xx/stream error) is safe to retry — nothing was surfaced, so a
    // retry can't duplicate output. connect() already retries the handshake; this covers the gap
    // where the connection succeeds but the SSE stream then fails immediately. Once a delta has
    // been yielded we must not retry (that would double the output) — the error is surfaced.
    // Bounded independently of connect's budget so worst-case attempts stay small.
    const maxStreamRetry = 2;
    /** The primary's last error, surfaced when every failover rung is refused by policy. */
    let primaryError: GatewayError | undefined;
    // Whole-turn resume budget for mid-stream connectivity drops (laptop sleep, WiFi loss). The
    // suspended process freezes on the socket read and only throws on wake, so this budget is about
    // riding out reconnection flakiness after resume, not waiting out the sleep itself.
    const maxResume = this.maxResume;
    // A mid-stream *upstream* error (the gateway's provider errored after we'd already shown content)
    // is usually a transient hiccup — re-streaming the byte-identical turn (partial discarded via
    // `reset`) is as safe as a connectivity resume. Budgeted tighter than connectivity drops, though:
    // a persistent upstream error should surface after a couple of tries, not eight full re-runs.
    const maxStreamResume = 2;
    const sent = { requests: 0 };
    let modelIdx = 0;
    /** The next rung after `from` this call may use. A rung of another family than the main model's is used only when
     *  the main model's last failure was hard (`isHardFailure`, the fallback rule of 6 Dec 2026); a rung passed over is
     *  said, never silent.
     *  Each rung is weighed at most once: the ladder only moves forward. */
    const nextRung = (from: number): number | undefined => {
      const hard = primaryError !== undefined && isHardFailure(primaryError);
      for (let j = from + 1; j < models.length; j++) {
        const to = models[j]!;
        if (hard || sameFamily(req.model, to)) return j;
        const why = primaryError ? gatewayFailureClass(primaryError) : "unknown";
        this.metrics.increment("gateway.failover_withheld", 1, { from: req.model, to, class: why });
        this.logger.warn("cross-family fallback withheld: the main model is not down", { from: req.model, to, class: why });
      }
      return undefined;
    };
    let lastSwitch: ModelSwitch | undefined;
    const announced = new Set<string>();
    let attempt = 0;
    let resume = 0;
    let streamResume = 0;
    for (;;) {
      const model = models[modelIdx]!;
      let emitted = false;
      const idle = this.idleTimeout(userSignal);
      try {
        const res = await this.connect(
          this.buildBody({ ...req, messages, model }),
          model,
          userSignal,
          idle,
          sent,
          req.trace ? traceHeaders(req.trace.stamp, req.trace.callId, (t) => createHash("sha256").update(t).digest("hex")) : {},
        );
        if (!res.body) throw new GatewayError("no response body", 502, "http");
        // A 200 whose body is a plain JSON error (the gateway rejects a request field AFTER
        // opening the stream, e.g. an effort rung the wire's schema lacks) is not an SSE stream:
        // surface its message instead of "stream closed before completion".
        const ctype = res.headers.get("content-type") ?? "";
        if (ctype.includes("application/json")) {
          const text = await res.text();
          let message = text.slice(0, 300);
          let f: ReturnType<typeof errorFields> = {};
          try {
            const j = JSON.parse(text) as { message?: unknown };
            f = errorFields(j);
            message = f.message ?? str(j?.message) ?? message;
          } catch {
            // not JSON after all — keep the raw excerpt
          }
          throw new GatewayError(message, res.status === 200 ? 400 : res.status, "http", f.type, f.code, f.model, f.window, f.resetAt, undefined, f.subject, f.message);
        }
        const computeUnits = parseComputeUnits(res.headers);
        const effortApplied = parseEffortHeader(res.headers);
        const gen = this.consume(res.body, model, idle.reset, req.noFallback === true);
        let step = await gen.next();
        while (!step.done) {
          if (step.value.type === "model_switch") {
            // one record per switch per call: a retry, a reset or a resume re-streams the same swap (re-review R1-3)
            const key = `${step.value.from}\u0000${step.value.to}`;
            if (announced.has(key)) {
              step = await gen.next();
              continue;
            }
            announced.add(key);
            lastSwitch = step.value;
          } else emitted = true;
          yield step.value;
          step = await gen.next();
        }
        this.metrics.histogram("gateway.stream_ms", Date.now() - started, { model });
        return {
          ...(computeUnits === undefined ? {} : { computeUnits }),
          ...step.value, // the trailer's compute units win over a header (streams carry none)
          ...(effortApplied ? { effort: effortApplied } : {}),
          attempts: sent.requests,
          // D-53: served by another model; each switch was announced as it happened (never a silent model switch)
          ...(lastSwitch ? { fallback: { from: req.model, reason: lastSwitch.reason, code: lastSwitch.code } } : {}),
        };
      } catch (e) {
        const err = this.normalizeError(e, userSignal);
        // A spend code concerns the account: another model gets the same answer, and a re-streamed turn would too. On
        // the handshake connect() already spent the retries a transient one gets; one that arrives in the stream before
        // any content gets the same bound here, counted in requests and time from the call's first. After content it
        // ends the call: re-streaming would not clear it, and the shown text would have to be discarded.
        if (err instanceof GatewayError && err.spendCode) {
          const delay = backoffMs(sent.requests);
          if (err.kind === "stream" && !emitted && err.retryable && sent.requests < SPEND_RETRY_ATTEMPTS && this.now() - spendStarted + delay <= SPEND_RETRY_BUDGET_MS) {
            this.logger.warn("gateway retry", { model, code: err.spendCode, attempt: sent.requests, delay, in: "stream" });
            await this.sleep(delay);
            continue;
          }
          this.metrics.increment("gateway.spend_refusal", 1, { code: err.spendCode });
          this.logger.warn("gateway spend refusal: not failed over", { model, code: err.spendCode, status: err.status, attempts: sent.requests });
          throw err;
        }
        // Resume across a transient connection drop *after* content was emitted (the laptop-sleep
        // signature). Re-streaming the whole turn is safe: the request is byte-identical and the
        // caller commits nothing until stream() returns, so history can't duplicate. The half-
        // rendered turn is the only casualty — `reset` tells the consumer to discard it before the
        // fresh deltas arrive. Bounded; a truly dead network still surfaces (the session is
        // separately resumable from disk). Pre-content drops fall through to retry+failover below.
        if (
          emitted &&
          err instanceof GatewayError &&
          (err.kind === "network" || err.kind === "timeout") &&
          !userSignal?.aborted &&
          resume < maxResume
        ) {
          resume++;
          this.metrics.increment("gateway.resume", 1, { model, kind: err.kind });
          this.logger.warn("connection lost mid-stream — resuming turn", {
            model,
            kind: err.kind,
            attempt: resume,
          });
          yield { type: "reset" };
          attempt = 0; // the resumed turn gets a fresh handshake-retry budget
          await this.sleep(backoffMs(Math.min(resume, 4)));
          continue;
        }
        // Mid-stream upstream error after content — re-stream the turn, tightly bounded (see above).
        if (
          emitted &&
          err instanceof GatewayError &&
          err.kind === "stream" &&
          !userSignal?.aborted &&
          streamResume < maxStreamResume
        ) {
          streamResume++;
          this.metrics.increment("gateway.resume", 1, { model, kind: err.kind });
          this.logger.warn("upstream stream error mid-turn — re-streaming", {
            model,
            errorType: err.errorType,
            attempt: streamResume,
          });
          yield { type: "reset" };
          attempt = 0;
          await this.sleep(backoffMs(streamResume));
          continue;
        }
        // A failover rung the HOP may not use (the key's policy narrowed between the listing and
        // the call): skip it, never report it as the refusal that ended the run; the primary's own
        // error stands when no rung is left. The primary refused is the typed refusal itself.
        if (!emitted && err instanceof GatewayError && err.modelAccessDenied && modelIdx > 0) {
          this.metrics.increment("gateway.failover_refused", 1, { model });
          this.logger.warn("failover model refused by policy — skipped", { model });
          const next = nextRung(modelIdx);
          if (next !== undefined) {
            modelIdx = next;
            attempt = 0;
            lastSwitch = { type: "model_switch", from: model, to: models[modelIdx]!, code: "model_refused", reason: "the model was refused by policy" };
            announced.add(`${model}\u0000${models[modelIdx]}`);
            yield lastSwitch;
            continue;
          }
          throw primaryError ?? err;
        }
        // A model the gateway does not serve is not retried, but it may fail over like an outage (the fallback rule).
        const unavailable = !emitted && err instanceof GatewayError && gatewayFailureClass(err) === "unavailable";
        if (!emitted && err instanceof GatewayError && (err.retryable || unavailable)) {
          if (!unavailable && attempt < maxStreamRetry) {
            attempt++;
            this.logger.warn("gateway stream retry (pre-content)", { model, attempt });
            await this.sleep(backoffMs(attempt));
            continue;
          }
          if (modelIdx === 0) primaryError = err;
          const next = nextRung(modelIdx);
          if (next !== undefined) {
            modelIdx = next;
            attempt = 0;
            this.metrics.increment("gateway.failover", 1, { from: model, to: models[modelIdx]! });
            this.logger.warn("gateway model failover", { from: model, to: models[modelIdx], class: gatewayFailureClass(err) });
            // announced now, before the next model's first delta (D-53 review I1)
            lastSwitch = { type: "model_switch", from: model, to: models[modelIdx]!, ...switchReason(err) };
            announced.add(`${model}\u0000${models[modelIdx]}`);
            yield lastSwitch;
            continue;
          }
        }
        this.metrics.increment("gateway.errors", 1, {
          model,
          kind: err instanceof GatewayError ? err.kind : "unknown",
        });
        throw err;
      } finally {
        idle.clear(); // never leak the idle timer past an attempt (success, resume, or throw)
      }
    }
  }

  private buildBody(req: ModelRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: withConversationCache(req.messages),
      max_tokens: req.maxTokens,
      stream: true,
    };
    if (req.system !== undefined) {
      body.system = [
        { type: "text", text: req.system, cache_control: { type: "ephemeral" } },
      ];
    }
    if (req.tools?.length) body.tools = req.tools;
    if (req.toolChoice) body.tool_choice = req.toolChoice;
    if (req.temperature !== undefined) body.temperature = req.temperature;
    // Effort is the gateway's UNIVERSAL lever (git-687b79b): `output_config.effort` takes the full
    // ladder on every model; the edge clamps toward intent (or drops it for a model with no lever)
    // and reports what ran in X-MLPal-Reasoning-Effort, on streams too. Unset => the model's own
    // default. Sent verbatim: the gateway's answer, not a client guess, is the record.
    if (req.effort) body.output_config = { effort: req.effort };
    return body;
  }

  /** Connect with retries (retryable status / timeout / network). Streaming does not retry. */
  private async connect(
    body: Record<string, unknown>,
    model: string,
    userSignal: AbortSignal | undefined,
    idle: { signal: AbortSignal; reset: () => void },
    sent: { requests: number },
    traceHdrs: Record<string, string> = {},
  ): Promise<Response> {
    let attempt = 0;
    let reread = false;
    const started = this.now();
    for (;;) {
      if (userSignal?.aborted) {
        throw new GatewayError("request cancelled", 0, "cancelled");
      }
      try {
        idle.reset(); // each handshake attempt gets a fresh idle window
        const headers = { ...traceHdrs, authorization: `Bearer ${this.bearer()}` };
        sent.requests++;
        const res = await this.fetchOnce(body, idle.signal, headers);
        if (res.ok) return res;
        const err = await this.toError(res);
        // The scheduler refreshes the token file in place: a 401 may have raced a rotation. One re-read (the next
        // attempt reads the file again), one retry; a second 401 is the session's refusal.
        if (err.sessionTokenRejected && !reread) {
          reread = true;
          this.logger.warn("gateway session token refused; re-reading it once", { model, status: res.status });
          continue;
        }
        if (!err.retryable) throw err;
        if (err.spendCode) {
          // Retry-After is honoured, never shortened: a wait that would overrun the budget ends the retries. Absent, zero
          // or negative, the client's own backoff (1 s, then 2 s) applies, never back-to-back requests.
          const ra = retryAfterMs(res);
          const delay = ra !== undefined && ra > 0 ? ra : backoffMs(attempt + 1);
          if (attempt + 1 >= SPEND_RETRY_ATTEMPTS || this.now() - started + delay > SPEND_RETRY_BUDGET_MS) throw err;
          attempt++;
          this.logger.warn("gateway retry", { model, status: res.status, code: err.spendCode, attempt, delay });
          await this.sleep(delay);
          continue;
        }
        if (attempt >= this.maxRetries) throw err;
        attempt++;
        const delay = this.retryDelay(res, attempt);
        this.logger.warn("gateway retry", { model, status: res.status, attempt, delay });
        await this.sleep(delay);
      } catch (e) {
        if (e instanceof GatewayError && (!e.retryable || e.spendCode)) throw e;
        if (isAbort(e)) {
          if (userSignal?.aborted) {
            throw new GatewayError("request cancelled", 0, "cancelled");
          }
          if (attempt >= this.maxRetries) {
            throw new GatewayError(`request timed out after ${this.timeoutMs}ms`, 408, "timeout");
          }
          attempt++;
          this.logger.warn("gateway timeout retry", { model, attempt });
          await this.sleep(backoffMs(attempt));
          continue;
        }
        if (e instanceof GatewayError) {
          // retryable http error already handled above; this is the throw path
          if (attempt >= this.maxRetries) throw e;
          attempt++;
          await this.sleep(backoffMs(attempt));
          continue;
        }
        // network-level error
        if (attempt >= this.maxRetries) throw e;
        attempt++;
        this.logger.warn("gateway network retry", { model, attempt, error: String(e) });
        await this.sleep(backoffMs(attempt));
      }
    }
  }

  /**
   * An IDLE timeout, not a total-time one. `timeoutMs` of *silence* aborts; every received
   * SSE event resets the clock via `reset()`. A total-time budget (the old
   * `AbortSignal.timeout`) killed legitimately long turns mid-stream, and because a timeout
   * is a resumable error, the loop re-streamed the byte-identical turn straight into the same
   * wall — up to `maxResume` full re-bills and a structurally uncompletable turn. Idle-based:
   * an actively-streaming turn never times out; a genuinely stalled connection still aborts
   * and resumes correctly.
   */
  private idleTimeout(userSignal: AbortSignal | undefined): {
    signal: AbortSignal;
    reset: () => void;
    clear: () => void;
  } {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      timer = setTimeout(() => ctrl.abort(new DOMException("idle timeout", "TimeoutError")), this.timeoutMs);
      timer.unref?.();
    };
    arm();
    const combined = userSignal ? anySignal(userSignal, ctrl.signal)! : ctrl.signal;
    return {
      signal: combined,
      reset: () => {
        if (timer) clearTimeout(timer);
        arm();
      },
      clear: () => {
        if (timer) clearTimeout(timer);
      },
    };
  }

  images(): ImageGateway {
    return gatewayImages({ baseUrl: this.baseUrl, authorization: () => `Bearer ${this.bearer()}`, headers: this.onBehalf });
  }

  /** The bearer for one request: the key now, or the session token file's content now. */
  private bearer(): string {
    return isSessionToken(this.apiKey) ? readSessionToken(this.apiKey.tokenFile) : resolveApiKey(this.apiKey);
  }

  /** `headers` carries the request's authorization (the bearer read for this attempt) and its trace headers. */
  private fetchOnce(body: Record<string, unknown>, signal: AbortSignal, headers: Record<string, string>): Promise<Response> {
    return fetch(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        ...this.onBehalf,
        ...headers,
        "content-type": "application/json",
        "anthropic-version": this.anthropicVersion,
          // Opt-in usage trailer: one `mlpal_usage` SSE event after message_stop carrying the
          // meter's compute units (headers precede the body, so no header can). Off => byte-identical.
          "x-mlpal-usage-event": "1",
      },
      body: JSON.stringify(body),
      signal,
    });
  }

  private retryDelay(res: Response, attempt: number): number {
    const ra = retryAfterMs(res);
    return ra === undefined ? backoffMs(attempt) : Math.min(ra, 30_000);
  }

  private async toError(res: Response): Promise<GatewayError> {
    let f: ReturnType<typeof errorFields> = {};
    try {
      f = errorFields(await res.json());
    } catch {
      // non-JSON body
    }
    return new GatewayError(`gateway ${res.status}: ${f.message || res.statusText}`, res.status, "http", f.type, f.code, f.model, f.window, f.resetAt, isSessionToken(this.apiKey) ? "session_token" : "key", f.subject, f.message);
  }

  private normalizeError(e: unknown, userSignal: AbortSignal | undefined): Error {
    if (e instanceof GatewayError) return e;
    // If the user's signal aborted (Ctrl-C), ANY resulting error is a cancellation — don't
    // depend on the error being a DOMException AbortError (its shape varies across runtimes),
    // else an interrupt gets mis-reported as a generic failure, skipping the clean affordance.
    if (userSignal?.aborted) return new GatewayError("request cancelled", 0, "cancelled");
    if (isAbort(e)) return new GatewayError("request timed out", 408, "timeout");
    // A connection drop mid-stream (suspend/resume, WiFi loss) surfaces as a raw TypeError, not a
    // GatewayError. Tag it so stream() can resume the turn instead of surfacing a hard failure.
    if (isNetworkError(e)) return new GatewayError("connection lost", 0, "network");
    return e instanceof Error ? e : new Error(String(e));
  }

  private async *consume(
    stream: ReadableStream<Uint8Array>,
    fallbackModel: string,
    onEvent?: () => void,
    noFallback = false,
  ): AsyncGenerator<StreamDelta | ModelSwitch, ModelResult, void> {
    const blocks = new Map<number, AccBlock>();
    let model = fallbackModel;
    let usage: Usage = { input_tokens: 0, output_tokens: 0 };
    let stopReason: StopReason | null = null;
    let sawStop = false;
    let trailer: { computeUnits?: number; servingBackend?: string; traceId?: string; reasoningTokens?: number } = {};

    for await (const ev of parseSSE(stream)) {
      onEvent?.(); // reset the idle-timeout clock: this stream is alive
      const type = ev.type as string;
      if (type === "message_stop") sawStop = true;
      switch (type) {
        case "message_start": {
          const msg = (ev.message ?? {}) as { model?: string; usage?: Partial<Usage> };
          // D-53 review I2: the gateway answering with another model than the one named is a fallback too
          if (msg.model && !resolvedByGateway(fallbackModel) && !sameModel(fallbackModel, msg.model)) {
            if (noFallback) throw new GatewayError(`the gateway answered with ${msg.model} instead of ${fallbackModel}, and model.fallback is deny`, 409, "http", "fallback_denied", "fallback_denied", msg.model);
            this.metrics.increment("gateway.swap", 1, { from: fallbackModel, to: msg.model });
            yield { type: "model_switch", from: fallbackModel, to: msg.model, code: "gateway_swap", reason: "the gateway served another model" };
          }
          if (msg.model) model = msg.model;
          if (msg.usage) usage = { ...usage, ...normalizeUsage(msg.usage) };
          break;
        }
        case "content_block_start": {
          const index = ev.index as number;
          const cb = ev.content_block as Record<string, unknown>;
          blocks.set(index, startBlock(cb));
          if (cb.type === "tool_use") {
            yield { type: "tool_use_start", id: cb.id as string, name: cb.name as string };
          }
          break;
        }
        case "content_block_delta": {
          const index = ev.index as number;
          const block = blocks.get(index);
          const delta = ev.delta as Record<string, unknown>;
          if (!block) break;
          if (delta.type === "text_delta" && block.type === "text") {
            block.text += delta.text as string;
            yield { type: "text_delta", text: delta.text as string };
          } else if (delta.type === "input_json_delta" && block.type === "tool_use") {
            block.json += (delta.partial_json as string) ?? "";
          } else if (delta.type === "thinking_delta" && block.type === "thinking") {
            block.thinking += delta.thinking as string;
            yield { type: "thinking_delta", text: delta.thinking as string };
          } else if (delta.type === "signature_delta" && block.type === "thinking") {
            block.signature = (block.signature ?? "") + (delta.signature as string);
          }
          break;
        }
        case "message_delta": {
          const delta = (ev.delta ?? {}) as { stop_reason?: StopReason | null };
          const u = (ev.usage ?? {}) as Partial<Usage>;
          if (delta.stop_reason) stopReason = delta.stop_reason;
          // Merge every usage field present, not just output_tokens: some providers only
          // learn input/cache counts at end-of-stream (OpenAI), so the gateway delivers
          // them here rather than in message_start. Last write wins; absent fields keep
          // whatever message_start reported.
          if (typeof u.input_tokens === "number" && u.input_tokens > 0) usage.input_tokens = u.input_tokens;
          if (typeof u.output_tokens === "number") usage.output_tokens = u.output_tokens;
          if (typeof u.cache_creation_input_tokens === "number") usage.cache_creation_input_tokens = u.cache_creation_input_tokens;
          if (typeof u.cache_read_input_tokens === "number") usage.cache_read_input_tokens = u.cache_read_input_tokens;
          break;
        }
        case "error": {
          // The event carries the same `error` object as a non-2xx body, so a spend code here is typed too.
          const f = errorFields(ev);
          throw new GatewayError(f.message ?? "stream error", 502, "stream", f.type, f.code, f.model, f.window, f.resetAt, undefined, f.subject, f.message);
        }
        case "mlpal_usage": {
          // The meter's own figures: CU as a decimal string (same value the non-streaming header
          // carries), the serving backend, the trace id. Absent/unparseable CU stays absent.
          const cu = typeof ev.compute_units === "string" || typeof ev.compute_units === "number" ? Number(ev.compute_units) : NaN;
          const u = (ev.usage ?? {}) as { reasoning_tokens?: number };
          trailer = {
            ...(Number.isFinite(cu) ? { computeUnits: cu } : {}),
            ...(typeof ev.serving_backend === "string" ? { servingBackend: ev.serving_backend } : {}),
            ...(typeof ev.trace_id === "string" ? { traceId: ev.trace_id } : {}),
            ...(typeof u.reasoning_tokens === "number" ? { reasoningTokens: u.reasoning_tokens } : {}),
          };
          break;
        }
        default:
          break;
      }
    }

    // A stream that ends without message_stop/message_delta was truncated by a mid-message
    // connection close (LB idle-close, proxy restart) — no error event, no thrown read error,
    // just a clean FIN. Returning the partial as a finished turn presents truncated text as
    // the final answer and turns a half-streamed tool_use into a malformed-JSON retry. Treat
    // it as a resumable stream error so the loop re-streams instead.
    if (!sawStop && stopReason === null) {
      throw new GatewayError("stream closed before completion", 0, "network");
    }

    return {
      model,
      message: { role: "assistant", content: assembleBlocks(blocks) },
      usage,
      stopReason,
      ...trailer,
    };
  }
}

function startBlock(cb: Record<string, unknown>): AccBlock {
  switch (cb.type) {
    case "text":
      return { type: "text", text: (cb.text as string) ?? "" };
    case "thinking":
      return {
        type: "thinking",
        thinking: (cb.thinking as string) ?? "",
        signature: cb.signature as string | undefined,
      };
    case "tool_use":
      return { type: "tool_use", id: cb.id as string, name: cb.name as string, json: "" };
    default:
      return { type: "text", text: "" };
  }
}

function assembleBlocks(blocks: Map<number, AccBlock>): ContentBlock[] {
  const out: ContentBlock[] = [];
  for (const index of [...blocks.keys()].sort((a, b) => a - b)) {
    const b = blocks.get(index)!;
    if (b.type === "text") {
      out.push({ type: "text", text: b.text });
    } else if (b.type === "thinking") {
      out.push({ type: "thinking", thinking: b.thinking, signature: b.signature });
    } else {
      out.push({ type: "tool_use", id: b.id, name: b.name, input: parseJsonInput(b.json) });
    }
  }
  return out;
}

export function parseJsonInput(json: string): Record<string, unknown> {
  const trimmed = json.trim();
  if (!trimmed) return {};
  // Lenient, not strict: streamed tool-call JSON from models carries the usual malformations
  // (truncation aside — bad escapes, smart quotes, trailing commas). Repair what's repairable.
  const parsed = parseJsonLenient(trimmed);
  if (parsed.ok && parsed.value !== null && typeof parsed.value === "object" && !Array.isArray(parsed.value)) {
    return parsed.value as Record<string, unknown>;
  }
  // Unrecoverable: do NOT degrade to {} — that turns a malformed call into a "successful" call
  // with empty input and a baffling "field required" error downstream. Plant the marker; the
  // registry converts it into a precise, self-correctable error for the model.
  return { [MALFORMED_INPUT_KEY]: trimmed.slice(0, 600) };
}

function normalizeUsage(u: Partial<Usage>): Usage {
  return {
    input_tokens: u.input_tokens ?? 0,
    output_tokens: u.output_tokens ?? 0,
    cache_creation_input_tokens: u.cache_creation_input_tokens,
    cache_read_input_tokens: u.cache_read_input_tokens,
  };
}

/** Retry-After in seconds as milliseconds, or undefined when absent, negative or not a number of seconds. */
function retryAfterMs(res: Response): number | undefined {
  const ra = res.headers.get("retry-after");
  if (!ra) return undefined;
  const secs = Number(ra);
  return Number.isNaN(secs) || secs < 0 ? undefined : secs * 1000;
}

function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 8000);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

import { z } from "zod";
import { BLOCK_ID, DISPLAY_LIMITS } from "./catalog.js";
import { displaySourceSchema, fallbackSchema, noteSchema, placementSchema } from "./envelope.js";
import { plainText as plain } from "./fields.js";

/**
 * Apps (DISPLAY-PROTOCOL-v0 §9, level `app`): a small interactive page inside an answer, run in a sealed frame. Two
 * sources share one frame and one bridge:
 *
 * - `mcp_app`, an author's widget: a tool of one of the HOP's MCP servers declares a `ui://` resource (MCP Apps,
 *   SEP-1865, spec 2026-01-26); the engine reads it and sends it with the call's input and result.
 * - `app`, a model-written app: HTML the model sends through Show (`kind: "app"`), with a required text fallback.
 *
 * The envelope always carries the fallback and the policy decision that let it run, or withheld it (`status:
 * "withheld"`, no HTML at all). Not part of `displayEnvelopeSchema`: a client built before apps sets the envelope aside
 * and shows its fallback, as it does any level it does not draw. A client that draws apps parses it with
 * `appDisplaySchema` in its own lazy chunk.
 */

/** The MCP Apps spec version this host implements (ext-apps `LATEST_PROTOCOL_VERSION`). */
export const MCP_APPS_PROTOCOL_VERSION = "2026-01-26";
/** The MIME type of an MCP Apps UI resource. */
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

/** `ui.apps` in hop.yaml: which apps this HOP's sessions may run. Absent: author widgets and model-written apps on, in a
 *  person's own workspace and on hosted pages alike. */
export const HOP_UI_APPS = ["none", "author", "author_and_model"] as const;
export type HopUiApps = (typeof HOP_UI_APPS)[number];

/** A tag that would open a child browsing context (a fresh window with its own WebRTC, its own everything) inside a
 *  sealed frame, or a declarative shadow root (a closed one would hide such a tag from the frame's own watch). No app
 *  may carry one: they are refused before the app runs, whoever wrote it. */
export const APP_FRAME_TAGS = /<(iframe|frame|frameset|object|embed|portal|fencedframe)[\s/>]|shadowrootmode/i;

/** The two app kinds of the `app` level. */
export const APP_KINDS = ["app", "mcp_app"] as const;
export type AppKind = (typeof APP_KINDS)[number];
export type AppSource = "author" | "model";
export const appSourceOf = (kind: AppKind): AppSource => (kind === "mcp_app" ? "author" : "model");

export const APP_LIMITS = {
  /** A model-written app's HTML, UTF-8. */
  modelHtmlBytes: 64 * 1024,
  /** An author widget's HTML, UTF-8 (inline in the envelope, so a reload draws it with no second request). */
  widgetHtmlBytes: 256 * 1024,
  /** The tool call's arguments and result as the widget receives them, compact JSON. */
  toolInputBytes: 32 * 1024,
  toolResultBytes: 64 * 1024,
  /** Domains a widget's server may declare per directive, and each one's length. */
  domains: 16,
  domainChars: 200,
  /** The frame's height, in CSS pixels: what an app may ask for is clamped to these. */
  minHeight: 48,
  maxHeight: 1200,
  defaultHeight: 320,
  /** One bridge message from a frame, as compact JSON. */
  messageBytes: 64 * 1024,
  /** Bridge messages a frame may send: a burst, refilled at this many a second; past it they are dropped. */
  messageBurst: 60,
  messagesPerSecond: 30,
  /** Dropped messages after which the frame is stopped and its text version shown. */
  floodStop: 300,
  /** A proposed message, a link and a tool call's arguments. */
  messageChars: 4_000,
  linkChars: 2_048,
  callArgsBytes: 32 * 1024,
  /** Tool calls one widget may have in flight. */
  pendingCalls: 2,
  /** A frame that has not said `ui/initialize` within this is shown as its text version (model-written apps need not). */
  initTimeoutMs: 10_000,
} as const;

/** Why an app may or may not run here; the envelope records it and the builder's view says it in words.
 *  `hosted_model_off` is no longer decided (hosted pages run model-written apps since 2026-12-05); it stays so an
 *  envelope an older engine recorded still reads. */
export const APP_POLICY_REASONS = ["default", "hop_setting", "hop_none", "hop_author_only", "hosted_model_off"] as const;
export type AppPolicyReason = (typeof APP_POLICY_REASONS)[number];

export interface AppPolicyInput {
  /** The HOP's `ui.apps`, absent when it sets none. */
  hop?: HopUiApps;
  /** A hosted page: the publisher's instance (serve's `principal` capability), never a person's own workspace. */
  hosted: boolean;
}

export const appPolicySchema = z
  .object({
    allowed: z.boolean(),
    reason: z.enum(APP_POLICY_REASONS),
    hosted: z.boolean(),
    hop_apps: z.enum(HOP_UI_APPS).optional(),
  })
  .strict();
export type AppPolicyDecision = z.infer<typeof appPolicySchema>;

/**
 * The policy matrix (HOP setting × own or hosted × source). `none` turns both sources off; `author` keeps model-written
 * apps off everywhere. A hosted page decides as a person's own workspace does (founder, 2026-12-05): a model-written app
 * runs there too, in the same sealed frame, on the apps origin where one is configured, and only after the person opens
 * it. `hosted` is still recorded, for the builder's view.
 */
export function decideApp(source: AppSource, input: AppPolicyInput): AppPolicyDecision {
  const base = { hosted: input.hosted, ...(input.hop ? { hop_apps: input.hop } : {}) };
  const set = input.hop !== undefined;
  if (input.hop === "none") return { allowed: false, reason: "hop_none", ...base };
  if (source === "author") return { allowed: true, reason: set ? "hop_setting" : "default", ...base };
  if (input.hop === "author") return { allowed: false, reason: "hop_author_only", ...base };
  return { allowed: true, reason: set ? "hop_setting" : "default", ...base };
}

/** A CSP host source a widget's server may declare: https or wss, an optional `*.` subdomain wildcard, a host and an
 *  optional port; lowercase; nothing that could end the directive or add a keyword. */
export const CSP_ORIGIN = /^(https|wss):\/\/(\*\.)?[a-z0-9](?:[a-z0-9-]{0,62})(?:\.[a-z0-9](?:[a-z0-9-]{0,62}))+(?::\d{1,5})?$/;

export const appCspSchema = z
  .object({
    /** Where the widget may connect (fetch, XHR, WebSocket): the server's `connectDomains`. */
    connect: z.array(z.string().max(APP_LIMITS.domainChars).regex(CSP_ORIGIN)).max(APP_LIMITS.domains),
    /** Where it may load scripts, styles, images, fonts and media from: the server's `resourceDomains`. */
    resource: z.array(z.string().max(APP_LIMITS.domainChars).regex(CSP_ORIGIN)).max(APP_LIMITS.domains),
  })
  .strict();
export type AppCsp = z.infer<typeof appCspSchema>;

const utf8 = new TextEncoder();
export const utf8Bytes = (s: string): number => utf8.encode(s).length;
export const SHA256_HEX = /^[0-9a-f]{64}$/;

/** What an `mcp_app` frame is told about its tool call (MCP `CallToolResult`, as the server sent it). */
export const appToolResultSchema = z
  .object({
    content: z.array(z.unknown()).max(64),
    structuredContent: z.record(z.unknown()).optional(),
    isError: z.boolean().optional(),
  })
  .strict();
export type AppToolResult = z.infer<typeof appToolResultSchema>;

export const appSpecSchema = z
  .object({
    html: z.string().min(1),
    sha256: z.string().regex(SHA256_HEX),
    /** Model-written apps' height hint; an author widget asks over the bridge. */
    height: z.number().int().min(APP_LIMITS.minHeight).max(APP_LIMITS.maxHeight).optional(),
    /** `mcp_app` only: the server, its tool and the resource, and what the server declared it may reach (already
     *  narrowed by the HOP). */
    server: z.string().min(1).max(128).optional(),
    tool: z.string().min(1).max(128).optional(),
    uri: z.string().startsWith("ui://").max(512).optional(),
    csp: appCspSchema.optional(),
    tool_input: z.record(z.unknown()).optional(),
    tool_result: appToolResultSchema.optional(),
  })
  .strict();
export type AppSpec = z.infer<typeof appSpecSchema>;

const jsonBytes = (v: unknown): number => utf8Bytes(JSON.stringify(v) ?? "");

export const appDisplaySchema = z
  .object({
    v: z.literal(1),
    block_id: z.string().regex(BLOCK_ID),
    revision: z.number().int().positive(),
    op: z.literal("snapshot"),
    level: z.literal("app"),
    kind: z.enum(APP_KINDS),
    fallback: fallbackSchema,
    source: displaySourceSchema,
    title: plain(120).optional(),
    caption: plain(300).optional(),
    placement: placementSchema.optional(),
    notes: z.array(noteSchema).max(DISPLAY_LIMITS.notes).optional(),
    policy: appPolicySchema,
    /** `ok`: the spec carries the HTML; `withheld`: the policy kept it off, and only the fallback is sent. */
    status: z.enum(["ok", "withheld"]),
    spec: appSpecSchema.optional(),
  })
  .strict()
  .superRefine((e, ctx) => {
    const issue = (message: string, path: (string | number)[]) => ctx.addIssue({ code: z.ZodIssueCode.custom, message, path });
    if ((e.status === "ok") !== (e.spec !== undefined)) issue("an app's spec is present exactly when its status is ok", ["spec"]);
    if (e.status === "ok" && !e.policy.allowed) issue("an app the policy did not allow is withheld", ["status"]);
    if (!e.spec) return;
    const cap = e.kind === "app" ? APP_LIMITS.modelHtmlBytes : APP_LIMITS.widgetHtmlBytes;
    if (utf8Bytes(e.spec.html) > cap) issue(`an ${e.kind} is at most ${cap} bytes of HTML`, ["spec", "html"]);
    const author = ["server", "tool", "uri", "csp", "tool_input", "tool_result"] as const;
    if (e.kind === "app" && author.some((k) => e.spec![k] !== undefined)) issue("a model-written app has no server, tool or CSP", ["spec"]);
    if (e.kind === "mcp_app" && (!e.spec.server || !e.spec.tool || !e.spec.uri)) issue("a widget names its server, tool and resource", ["spec"]);
    if (e.spec.tool_input && jsonBytes(e.spec.tool_input) > APP_LIMITS.toolInputBytes) issue("tool_input is too large", ["spec", "tool_input"]);
    if (e.spec.tool_result && jsonBytes(e.spec.tool_result) > APP_LIMITS.toolResultBytes) issue("tool_result is too large", ["spec", "tool_result"]);
  });
export type AppDisplay = z.infer<typeof appDisplaySchema>;

/** A model-written app's Show spec: the HTML, and a height to start at. */
export const appShowSpecSchema = z
  .object({
    html: z.string().min(1),
    height: z.number().int().min(APP_LIMITS.minHeight).max(APP_LIMITS.maxHeight).optional(),
  })
  .strict();
export type AppShowSpec = z.infer<typeof appShowSpecSchema>;

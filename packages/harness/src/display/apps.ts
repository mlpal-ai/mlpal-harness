import { createHash } from "node:crypto";
import { APP_LIMITS, appDisplaySchema, decideApp, widgetFallback, type AppCsp, type AppDisplay, type AppPolicyDecision, type AppPolicyInput, type AppShowSpec, type AppToolResult, type DisplayCaps, type DisplaySource, type HopUiApps } from "@mlpal/harness-protocol";

/**
 * Apps (DISPLAY-PROTOCOL-v0 §9): what this engine sends a run's client for the `app` level, from two sources:
 * an author's widget (an MCP tool that declares a `ui://` resource, read by mcp/manager.ts) and a model-written app
 * (Show `kind: "app"`). Whether each may run is the policy matrix (`decideApp`: the HOP's `ui.apps`, and whether this is
 * a hosted page); the engine sends the HTML only where it may run, and otherwise the same envelope `withheld`, with the
 * fallback and the reason, so a client never shows a blank. A client that does not draw the `app` level gets neither:
 * the step's text carries the fallback.
 */

export interface AppsPolicy {
  author: AppPolicyDecision;
  model: AppPolicyDecision;
}

/** What the host tells the engine about where it runs (AgentConfig.apps). */
export interface AppsHost {
  hop?: HopUiApps;
  hosted: boolean;
}

/** The run's app policy, or undefined when its client does not draw the `app` level. */
export function resolveApps(caps: DisplayCaps, host: AppsHost | undefined): AppsPolicy | undefined {
  if (!caps.levels.includes("app")) return undefined;
  const input: AppPolicyInput = { hosted: host?.hosted ?? false, ...(host?.hop ? { hop: host.hop } : {}) };
  return { author: decideApp("author", input), model: decideApp("model", input) };
}

/** Why the model may not show an app here, in the words it reads with KIND_NOT_ALLOWED. */
export function modelAppsWhy(policy: AppsPolicy | undefined): string {
  if (!policy) return "this person's client does not run apps";
  switch (policy.model.reason) {
    case "hop_none":
    case "hop_author_only":
      return "this agent's author turned model-written apps off";
    // never decided since 2026-12-05 (app.ts); kept for an envelope an older engine made
    case "hosted_model_off":
      return "apps you write are not shown on a hosted page";
    default:
      return "apps are not shown here";
  }
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** An app's block id from the call that made it: unique in the session, as tool call ids are. */
export const widgetBlockId = (toolUseId: string) => `app-${sha256(toolUseId).slice(0, 16)}`;

/** What mcp/manager.ts read for a tool whose definition names a `ui://` resource (ToolResult.meta.mcpApp). */
export interface McpAppResult {
  server: string;
  tool: string;
  uri: string;
  html: string;
  csp: AppCsp;
  input: Record<string, unknown>;
  result: AppToolResult;
  /** The text of the call's result, the widget's fallback. */
  text: string;
}

function withheld(e: AppDisplay): AppDisplay {
  const { spec: _html, ...rest } = e;
  return { ...rest, status: "withheld" };
}

/** An author widget's envelope, or (where its policy says no) the same envelope withheld. */
export function widgetEnvelope(app: McpAppResult, toolUseId: string, policy: AppsPolicy): AppDisplay {
  const source: DisplaySource = { by: "engine", tool_use_ids: [toolUseId] };
  const envelope: AppDisplay = {
    v: 1,
    block_id: widgetBlockId(toolUseId),
    revision: 1,
    op: "snapshot",
    level: "app",
    kind: "mcp_app",
    fallback: { text: widgetFallback(app.text, app.tool) },
    source,
    policy: policy.author,
    status: "ok",
    spec: { html: app.html, sha256: sha256(app.html), server: app.server, tool: app.tool, uri: app.uri, csp: app.csp, tool_input: app.input, tool_result: app.result },
  };
  return policy.author.allowed ? envelope : withheld(envelope);
}

/** A model-written app's envelope (Show checked the input and the policy). */
export function modelAppEnvelope(o: { blockId: string; revision: number; spec: AppShowSpec; fallback: string; source: DisplaySource; title?: string; caption?: string; policy: AppsPolicy }): AppDisplay {
  const envelope: AppDisplay = {
    v: 1,
    block_id: o.blockId,
    revision: o.revision,
    op: "snapshot",
    level: "app",
    kind: "app",
    fallback: { text: o.fallback },
    source: o.source,
    ...(o.title ? { title: o.title } : {}),
    ...(o.caption ? { caption: o.caption } : {}),
    policy: o.policy.model,
    status: "ok",
    spec: { html: o.spec.html, sha256: sha256(o.spec.html), ...(o.spec.height ? { height: o.spec.height } : {}) },
  };
  return o.policy.model.allowed ? envelope : withheld(envelope);
}

/** The envelope when the protocol's own schema reads it, else undefined (a widget whose server sent more than the caps
 *  allow): the step's text is then all a client shows, as for any tool, and no client gets an envelope it would refuse. */
export function sendableApp(e: AppDisplay): AppDisplay | undefined {
  return appDisplaySchema.safeParse(e).success ? e : undefined;
}

export const APP_INSTRUCTIONS = [
  "When no block fits and the person would use a small interactive page (a simulator, a calculator, a form to try settings), Show kind \"app\": spec {html, height?}, a self-contained HTML page with inline script and style.",
  `It runs in a sealed frame: no network at all (no fetch, no external script, style, font or image; images only as data: URIs), no storage, no tools; at most ${APP_LIMITS.modelHtmlBytes / 1024} KiB. Put the data it needs in the page.`,
  "The page may post JSON-RPC 2.0 to window.parent: {\"jsonrpc\":\"2.0\",\"method\":\"ui/notifications/size-changed\",\"params\":{\"height\":<px>}} to resize (the host also measures it), and a request {\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ui/message\",\"params\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"...\"}]}} to put a message in the person's message box for them to send.",
  "Build the page with the DOM, not document.write: inside an app document.write throws NotSupportedError, and the app keeps running without what it would have written.",
  "fallback.text is required as for every Show: what the app shows and its key numbers, for a person who cannot run it.",
].join("\n");

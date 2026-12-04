import { APP_LIMITS, CSP_ORIGIN, MCP_APP_MIME_TYPE, utf8Bytes, type AppCsp, type AppToolResult } from "@mlpal/harness-protocol";

/**
 * The MCP Apps extension (SEP-1865, spec 2026-01-26) on the engine's side of an MCP server: which tools declare a
 * `ui://` resource and for whom (`_meta.ui.resourceUri`, `_meta.ui.visibility`), reading that resource, and the call's
 * result as the widget receives it. Everything a server sends here is untrusted and bounded before it goes further.
 */

export type ToolVisibility = "model" | "app";

export interface ToolUi {
  /** The `ui://` resource the tool's result is shown in; absent for a tool with no UI. */
  resourceUri?: string;
  /** Who may call the tool: the model (it is in the model's tool list), the widget (through the host), or both. */
  visibility: ReadonlySet<ToolVisibility>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const BOTH: ReadonlySet<ToolVisibility> = new Set(["model", "app"]);

/** A tool definition's UI metadata. `_meta.ui.resourceUri` wins over the deprecated flat `_meta["ui/resourceUri"]`
 *  (hosts must read both); a URI that is not `ui://` is no UI. A visibility list that names neither audience, or is
 *  not a list, is the default: both. */
export function toolUiOf(meta: unknown): ToolUi {
  const m = isObj(meta) ? meta : {};
  const ui = isObj(m.ui) ? m.ui : {};
  const uri = typeof ui.resourceUri === "string" ? ui.resourceUri : typeof m["ui/resourceUri"] === "string" ? (m["ui/resourceUri"] as string) : undefined;
  const listed = Array.isArray(ui.visibility) ? ui.visibility.filter((v): v is ToolVisibility => v === "model" || v === "app") : [];
  const resourceUri = uri && uri.startsWith("ui://") && uri.length <= 512 ? uri : undefined;
  return { ...(resourceUri ? { resourceUri } : {}), visibility: listed.length ? new Set(listed) : BOTH };
}

/** The domains a server declared, kept only where they are well-formed CSP host sources (CSP_ORIGIN), at most
 *  APP_LIMITS.domains each, and (where the HOP narrows the server) only those the HOP lists too. */
export function declaredCsp(meta: unknown, allow?: readonly string[]): { csp: AppCsp; dropped: number } {
  const ui = isObj(meta) && isObj(meta.ui) ? meta.ui : {};
  const csp = isObj(ui.csp) ? ui.csp : {};
  let dropped = 0;
  const keep = (v: unknown): string[] => {
    const list = Array.isArray(v) ? v : [];
    const out: string[] = [];
    for (const d of list) {
      const origin = typeof d === "string" ? d.trim().toLowerCase().replace(/\/$/, "") : "";
      const ok = origin.length <= APP_LIMITS.domainChars && CSP_ORIGIN.test(origin) && (allow === undefined || allow.includes(origin));
      if (ok && !out.includes(origin) && out.length < APP_LIMITS.domains) out.push(origin);
      else dropped++;
    }
    return out;
  };
  return { csp: { connect: keep(csp.connectDomains), resource: keep(csp.resourceDomains) }, dropped };
}

export interface AppResource {
  html: string;
  csp: AppCsp;
}

export type AppResourceRead = { ok: true; resource: AppResource; dropped: number } | { ok: false; why: "not_html" | "too_large" | "empty" };

/** The UI resource from a `resources/read` result: the first content item of the MCP Apps MIME type (or, failing
 *  that, the first `text/html` one), as text or base64. Its `_meta.ui.csp` declares what it may reach. */
export function appResourceOf(read: unknown, allow?: readonly string[]): AppResourceRead {
  const contents = isObj(read) && Array.isArray(read.contents) ? read.contents.filter(isObj) : [];
  const item = contents.find((c) => c.mimeType === MCP_APP_MIME_TYPE) ?? contents.find((c) => typeof c.mimeType === "string" && c.mimeType.split(";")[0]!.trim() === "text/html");
  if (!item) return { ok: false, why: "not_html" };
  let html: string | undefined;
  if (typeof item.text === "string") html = item.text;
  else if (typeof item.blob === "string") {
    // base64 is 4 characters for 3 bytes: anything longer than the cap's encoding is refused before decoding
    if (item.blob.length > Math.ceil(APP_LIMITS.widgetHtmlBytes / 3) * 4 + 4) return { ok: false, why: "too_large" };
    html = Buffer.from(item.blob, "base64").toString("utf8");
  }
  if (!html || !html.trim()) return { ok: false, why: "empty" };
  if (utf8Bytes(html) > APP_LIMITS.widgetHtmlBytes) return { ok: false, why: "too_large" };
  const { csp, dropped } = declaredCsp(item._meta, allow);
  return { ok: true, resource: { html, csp }, dropped };
}

/** A call's result as a widget receives it (`ui/notifications/tool-result`), or undefined when it is over the caps:
 *  the widget is then not shown, and the step's text is. */
export function appToolResult(res: { content?: unknown; structuredContent?: unknown; isError?: boolean }): AppToolResult | undefined {
  const content = Array.isArray(res.content) ? res.content : [];
  const result: AppToolResult = { content, ...(isObj(res.structuredContent) ? { structuredContent: res.structuredContent } : {}), ...(res.isError ? { isError: true } : {}) };
  if (content.length > 64) return undefined;
  try {
    return utf8Bytes(JSON.stringify(result)) <= APP_LIMITS.toolResultBytes ? result : undefined;
  } catch {
    return undefined;
  }
}

/** A call's arguments as a widget receives them (`ui/notifications/tool-input`), or undefined when over the cap. */
export function appToolInput(input: unknown): Record<string, unknown> | undefined {
  const args = isObj(input) ? input : {};
  try {
    return utf8Bytes(JSON.stringify(args)) <= APP_LIMITS.toolInputBytes ? args : undefined;
  } catch {
    return undefined;
  }
}

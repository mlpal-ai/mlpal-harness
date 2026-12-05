import { APP_LIMITS, CSP_ORIGIN, type AppCsp } from "./app.js";

/**
 * The sealed frame's document (DISPLAY-PROTOCOL-v0 §9.2), served by the host at `app-frame` beside the page. Why a
 * served page and not `srcdoc`: a `srcdoc` (or `blob:`) document inherits the embedding page's CSP, whose
 * `script-src 'self'` would stop every inline script an app is made of, and a `<meta>` CSP can only narrow that. A
 * served document gets its own policy, from this response's header, and MCP Apps asks for exactly that (the CSP in an
 * HTTP header, from a server the host controls).
 *
 * The frame is still sealed: the host embeds it with `sandbox="allow-scripts"` only, and the header repeats `sandbox
 * allow-scripts`, so the document has an opaque origin wherever it is loaded (even opened on its own): it can read no
 * cookie, storage or page of this origin. The document is a fixed loader. It takes the app's HTML once, from its parent
 * only, and writes it into itself; the app then talks to the host only by `postMessage`, which the host checks.
 *
 * The policy, per source:
 * - a model-written app: no network at all (`connect-src 'none'`, every fetch directive `'none'` or `data:`).
 * - an author widget: the same, plus the origins its server declared (`_meta.ui.csp`), already narrowed by the HOP.
 * Never frames, workers, plugins, forms or a `<base>`.
 */

export const APP_FRAME_PATH = "app-frame";
/** The one message the loader takes from its parent. */
export const APP_FRAME_LOAD = "mlpal-app/load";
/** What the loader says once it listens. Every message from a frame is a JSON string (the host refuses anything else,
 *  before it is deserialised): this one too. */
export const APP_FRAME_READY = "mlpal-app/ready";
export const APP_FRAME_READY_MESSAGE = `{"type":"${APP_FRAME_READY}"}`;

export type AppFrameKind = "model" | "widget";
export interface AppFrameParams {
  kind: AppFrameKind;
  csp?: AppCsp;
}

/** The loader. Its one script waits for the parent's load message (its window, never another), then replaces the
 *  document with the app. Any other message, or a second one, is ignored. */
export const APP_FRAME_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>App</title></head><body><script>' +
  "(function(){var p=window.parent;if(p===window)return;" +
  `function on(e){if(e.source!==p||!e.data||e.data.type!==${JSON.stringify(APP_FRAME_LOAD)}||typeof e.data.html!=="string")return;` +
  'window.removeEventListener("message",on);document.open();document.write(e.data.html);document.close();}' +
  `window.addEventListener("message",on);p.postMessage(${JSON.stringify(APP_FRAME_READY_MESSAGE)},"*");})();` +
  "</script></body></html>";

const sources = (base: string, extra: readonly string[]) => [base, ...extra].join(" ");

/** An origin a page that embeds the frame may have: https, or plain http on loopback only (`localhost`, a name under it,
 *  127.0.0.1), for a person's own laptop and for tests. Lowercase, no path, nothing that could end a directive. */
export const PAGE_ORIGIN = /^(?:https:\/\/[a-z0-9](?:[a-z0-9-]{0,62})(?:\.[a-z0-9](?:[a-z0-9-]{0,62}))*|http:\/\/(?:(?:[a-z0-9](?:[a-z0-9-]{0,62})\.)*localhost|127\.0\.0\.1))(?::\d{1,5})?$/;

/** The frame's Content-Security-Policy. Every host source is re-checked here, so a value that reached this function
 *  some other way still cannot end a directive or add a keyword. `ancestors`: who may embed it, `'self'` beside the
 *  page; the apps origin names the page's origin (app-origin.ts). */
export function appFrameCsp(p: AppFrameParams, ancestors = "'self'"): string {
  const ok = (list: readonly string[] | undefined) => (list ?? []).filter((d) => d.length <= APP_LIMITS.domainChars && CSP_ORIGIN.test(d)).slice(0, APP_LIMITS.domains);
  const resource = p.kind === "widget" ? ok(p.csp?.resource) : [];
  const connect = p.kind === "widget" ? ok(p.csp?.connect) : [];
  // re-checked like every source: anything but 'self' or one page origin embeds nowhere
  const embedders = ancestors === "'self'" || PAGE_ORIGIN.test(ancestors) ? ancestors : "'none'";
  return [
    "default-src 'none'",
    `script-src ${sources("'unsafe-inline'", resource)}`,
    `style-src ${sources("'unsafe-inline'", resource)}`,
    `img-src ${sources("data: blob:", resource)}`,
    `font-src ${sources("data:", resource)}`,
    `media-src ${sources("data: blob:", resource)}`,
    `connect-src ${connect.length ? connect.join(" ") : "'none'"}`,
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${embedders}`,
    "sandbox allow-scripts",
  ].join("; ");
}

/** The response headers of `app-frame`. */
export function appFrameHeaders(p: AppFrameParams, ancestors?: string): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": appFrameCsp(p, ancestors),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  };
}

/** The frame's query: `k=model`, or `k=widget` with `c` (connect) and `r` (resource) as comma-separated origins. */
export function appFrameQuery(p: AppFrameParams): string {
  const q = new URLSearchParams({ k: p.kind });
  if (p.kind === "widget" && p.csp?.connect.length) q.set("c", p.csp.connect.join(","));
  if (p.kind === "widget" && p.csp?.resource.length) q.set("r", p.csp.resource.join(","));
  return q.toString();
}

/** The frame's parameters from a request's query, or null for a query this host did not write. */
export function parseAppFrameQuery(search: URLSearchParams): AppFrameParams | null {
  const kind = search.get("k");
  if (kind === "model") return search.has("c") || search.has("r") ? null : { kind };
  if (kind !== "widget") return null;
  const list = (key: string): string[] | null => {
    const v = search.get(key);
    if (v === null || v === "") return [];
    const items = v.split(",");
    return items.length <= APP_LIMITS.domains && items.every((d) => d.length <= APP_LIMITS.domainChars && CSP_ORIGIN.test(d)) ? items : null;
  };
  const connect = list("c");
  const resource = list("r");
  return connect && resource ? { kind, csp: { connect, resource } } : null;
}

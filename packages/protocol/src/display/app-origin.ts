import { APP_FRAME_LOAD, APP_FRAME_PATH, APP_FRAME_READY_MESSAGE, appFrameHeaders, appFrameQuery, PAGE_ORIGIN, type AppFrameParams } from "./app-frame.js";

/**
 * The sealed frame on an origin of its own (founder, 2026-12-05). Beside the page (`app-frame`, app-frame.ts) the
 * frame's document comes from the page's own host; with an apps origin configured it comes from a host on a separate
 * registrable domain, one DNS label per serve under a wildcard (`https://<label>.apps.example`), so an app can never
 * be same-site with the page, never be sent the page's cookies, and runs in another process wherever the browser
 * isolates sites.
 *
 * How a frame gets there: the page's iframe still asks its own serve for `app-frame?…&p=<page origin>`. The serve
 * checks the query against the HOP as before and answers 303 to the same path on the apps origin
 * (`appOriginFrameUrl`). The apps host is static: it takes no cookie, keeps no state and reaches nothing; it checks
 * the page origin against its own list and answers the loader below, whose CSP names that origin as the only one
 * that may embed it. The iframe keeps `sandbox="allow-scripts"`, so the document's origin stays opaque there too.
 *
 * postMessage, both ways: the page takes a frame's messages only from that frame's window with origin "null" (the
 * sandbox's opaque origin); this loader takes its one message only from its parent's window with the page's origin,
 * and says "ready" to that origin alone.
 *
 * DRIFT: a platform's apps host may serve this loader and CSP from its own code (not TypeScript); its tests then hold
 * the strings this module makes, and the two change together.
 */

/** The query key naming the page's origin, which the apps host checks against its list. */
export const APP_ORIGIN_PARENT_PARAM = "p";

/** The serve's DNS label under the apps domain: 128 random bits, lowercase hex. */
export const APP_ORIGIN_LABEL = /^[0-9a-f]{32}$/;

/** An apps origin, as a serve is configured with it: a scheme and `*.` under a domain (and a port), the `*` standing for
 *  the serve's label. https, or http under `localhost` only (tests). Valid as a CSP host source as written. */
export const APP_ORIGIN_TEMPLATE = /^(?:https:\/\/\*(?:\.[a-z0-9](?:[a-z0-9-]{0,62})){2,}|http:\/\/\*(?:\.[a-z0-9](?:[a-z0-9-]{0,62}))*\.localhost)(?::\d{1,5})?$/;

/** The loader on the apps origin: the one beside the page (APP_FRAME_HTML), and it takes its message only from
 *  `parent`'s origin and says "ready" only to it. `parent` must be a PAGE_ORIGIN (it is written into the script). */
export function appOriginFrameHtml(parent: string): string {
  if (!PAGE_ORIGIN.test(parent)) throw new Error("not a page origin");
  const o = JSON.stringify(parent);
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>App</title></head><body><script>' +
    `(function(){var p=window.parent,o=${o};if(p===window)return;` +
    `function on(e){if(e.source!==p||e.origin!==o||!e.data||e.data.type!==${JSON.stringify(APP_FRAME_LOAD)}||typeof e.data.html!=="string")return;` +
    'window.removeEventListener("message",on);document.open();document.write(e.data.html);document.close();}' +
    `window.addEventListener("message",on);p.postMessage(${JSON.stringify(APP_FRAME_READY_MESSAGE)},o);})();` +
    "</script></body></html>"
  );
}

/** The apps host's response headers: the frame's own, with `parent` as the only page that may embed it. */
export function appOriginFrameHeaders(p: AppFrameParams, parent: string): Record<string, string> {
  if (!PAGE_ORIGIN.test(parent)) throw new Error("not a page origin");
  return appFrameHeaders(p, parent);
}

/** `template` with its `*` replaced by `label`: the serve's apps origin. */
export function appOriginOf(template: string, label: string): string {
  if (!APP_ORIGIN_TEMPLATE.test(template) || !APP_ORIGIN_LABEL.test(label)) throw new Error("not an apps origin");
  return template.replace("*", label);
}

/** Where the serve sends a frame: the same query on the apps origin, with the page's origin. */
export function appOriginFrameUrl(origin: string, p: AppFrameParams, parent: string): string {
  if (!PAGE_ORIGIN.test(parent)) throw new Error("not a page origin");
  const q = new URLSearchParams(appFrameQuery(p));
  q.set(APP_ORIGIN_PARENT_PARAM, parent);
  return `${origin}/${APP_FRAME_PATH}?${q.toString()}`;
}

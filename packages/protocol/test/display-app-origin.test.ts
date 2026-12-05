import { describe, expect, test } from "bun:test";
import {
  APP_FRAME_HTML,
  APP_FRAME_LOAD,
  APP_FRAME_READY_MESSAGE,
  APP_ORIGIN_LABEL,
  APP_ORIGIN_TEMPLATE,
  appFrameCsp,
  appOriginFrameHeaders,
  appOriginFrameHtml,
  appOriginFrameUrl,
  appOriginOf,
  PAGE_ORIGIN,
  parseAppFrameQuery,
} from "../src/index";

const PAGE = "https://workspace.example.com";
const LABEL = "0123456789abcdef0123456789abcdef";
const directives = (csp: string) => new Map(csp.split("; ").map((d) => [d.split(" ")[0]!, d.split(" ").slice(1)]));

describe("the sealed frame on an apps origin", () => {
  test("page origins: https, or http on loopback only; nothing that could end a directive", () => {
    for (const ok of [PAGE, "https://localhost", "https://a.b.example:8443", "http://localhost:5173", "http://x.apps.localhost:1", "http://127.0.0.1:4173"]) expect([ok, PAGE_ORIGIN.test(ok)]).toEqual([ok, true]);
    for (const bad of ["http://workspace.example.com", "https://Example.com", "https://a.example.com/", "https://a.example.com; script-src *", "'self'", "*", "null", "https://*.example.com", "http://localhost.evil.com", "javascript:1", ""]) expect([bad, PAGE_ORIGIN.test(bad)]).toEqual([bad, false]);
  });

  test("templates: a wildcard under a real domain over https, or under localhost over http", () => {
    for (const ok of ["https://*.apps.example.app", "http://*.apps.localhost:4173", "https://*.a.b.example:8443"]) expect([ok, APP_ORIGIN_TEMPLATE.test(ok)]).toEqual([ok, true]);
    for (const bad of ["https://*.app", "http://*.apps.example.app", "https://apps.example.app", "https://*.apps.example.app/", "https://*.*.example.app", "https://x*.apps.example.app"]) expect([bad, APP_ORIGIN_TEMPLATE.test(bad)]).toEqual([bad, false]);
    expect(appOriginOf("https://*.apps.example.app", LABEL)).toBe(`https://${LABEL}.apps.example.app`);
    expect(() => appOriginOf("https://*.apps.example.app", "UPPER")).toThrow();
    expect(APP_ORIGIN_LABEL.test("g".repeat(32))).toBe(false);
  });

  test("the loader takes its one message only from its parent's window with the page's origin, and says ready only to it", () => {
    const html = appOriginFrameHtml(PAGE);
    expect(html).toContain(`o=${JSON.stringify(PAGE)}`);
    expect(html).toContain("e.source!==p||e.origin!==o");
    expect(html).toContain(JSON.stringify(APP_FRAME_LOAD));
    expect(html).toContain(`p.postMessage(${JSON.stringify(APP_FRAME_READY_MESSAGE)},o)`);
    expect(html).not.toContain('"*"');
    expect(html).toContain("if(p===window)return");
    // the same document as beside the page, but for the origin checks
    expect(html.replace(`,o=${JSON.stringify(PAGE)}`, "").replace("||e.origin!==o", "").replace(",o);})();", ',"*");})();')).toBe(APP_FRAME_HTML);
    expect(() => appOriginFrameHtml('https://a.example.com";alert(1);"')).toThrow();
  });

  test("its CSP is the frame's, with the page as the only embedder", () => {
    const h = appOriginFrameHeaders({ kind: "model" }, PAGE);
    const d = directives(h["content-security-policy"]!);
    expect(d.get("frame-ancestors")).toEqual([PAGE]);
    expect(d.get("connect-src")).toEqual(["'none'"]);
    expect(d.get("sandbox")).toEqual(["allow-scripts"]);
    expect(h["content-security-policy"]!.replace(`frame-ancestors ${PAGE}`, "frame-ancestors 'self'")).toBe(appFrameCsp({ kind: "model" }));
    expect(h).toMatchObject({ "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "cache-control": "no-store" });
    expect(() => appOriginFrameHeaders({ kind: "model" }, "https://x.example.com; frame-ancestors *")).toThrow();
  });

  test("an embedder the CSP builder is handed some other way is re-checked: anything but a page origin embeds nowhere", () => {
    expect(directives(appFrameCsp({ kind: "model" }, "* ; script-src *")).get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives(appFrameCsp({ kind: "model" })).get("frame-ancestors")).toEqual(["'self'"]);
  });

  test("the serve's redirect keeps the frame's query and adds the page origin", () => {
    const origin = appOriginOf("https://*.apps.example.app", LABEL);
    const p = { kind: "widget" as const, csp: { connect: ["https://api.example.com"], resource: [] } };
    const url = new URL(appOriginFrameUrl(origin, p, PAGE));
    expect(url.origin).toBe(origin);
    expect(url.pathname).toBe("/app-frame");
    expect(parseAppFrameQuery(url.searchParams)).toEqual(p);
    expect(url.searchParams.get("p")).toBe(PAGE);
  });
});

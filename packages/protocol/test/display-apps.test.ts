import { describe, expect, test } from "bun:test";
import {
  APP_FRAME_HTML,
  APP_FRAME_LOAD,
  APP_FRAME_READY_MESSAGE,
  APP_LIMITS,
  appDisplaySchema,
  appFrameCsp,
  appFrameHeaders,
  appFrameQuery,
  checkShowInput,
  decideApp,
  displayEnvelopeSchema,
  HOP_UI_APPS,
  parseAppFrameQuery,
  type AppDisplay,
  type AppPolicyReason,
  type HopUiApps,
} from "../src/index";

const FALLBACK = "A reorder-point simulator for the Ridgeline 2P: at 2,400 units an order, stock stays above 1,500.";
const HTML = "<!doctype html><p>simulator</p><script>1</script>";
const SHA = "a".repeat(64);

describe("the app policy matrix: HOP setting × own or hosted × source", () => {
  type Row = [HopUiApps | undefined, "own" | "hosted", "author" | "model", boolean, AppPolicyReason];
  const rows: Row[] = [
    [undefined, "own", "author", true, "default"],
    [undefined, "own", "model", true, "default"],
    [undefined, "hosted", "author", true, "default"],
    [undefined, "hosted", "model", false, "hosted_model_off"],
    ["none", "own", "author", false, "hop_none"],
    ["none", "own", "model", false, "hop_none"],
    ["none", "hosted", "author", false, "hop_none"],
    ["none", "hosted", "model", false, "hop_none"],
    ["author", "own", "author", true, "hop_setting"],
    ["author", "own", "model", false, "hop_author_only"],
    ["author", "hosted", "author", true, "hop_setting"],
    ["author", "hosted", "model", false, "hop_author_only"],
    ["author_and_model", "own", "author", true, "hop_setting"],
    ["author_and_model", "own", "model", true, "hop_setting"],
    ["author_and_model", "hosted", "author", true, "hop_setting"],
    // launch rule: a hosted page never runs a model-written app, whatever the HOP says
    ["author_and_model", "hosted", "model", false, "hosted_model_off"],
  ];
  test("covers every HOP setting", () => expect(new Set(rows.map((r) => r[0]))).toEqual(new Set([undefined, ...HOP_UI_APPS])));
  for (const [hop, where, source, allowed, reason] of rows) {
    test(`${hop ?? "unset"}, ${where}, ${source}: ${allowed ? "runs" : "withheld"} (${reason})`, () => {
      const d = decideApp(source, { hosted: where === "hosted", ...(hop ? { hop } : {}) });
      expect(d).toEqual({ allowed, reason, hosted: where === "hosted", ...(hop ? { hop_apps: hop } : {}) });
    });
  }
});

const envelope = (over: Partial<AppDisplay> = {}): AppDisplay => ({
  v: 1,
  block_id: "sim-1",
  revision: 1,
  op: "snapshot",
  level: "app",
  kind: "app",
  fallback: { text: FALLBACK },
  source: { by: "model" },
  policy: { allowed: true, reason: "default", hosted: false },
  status: "ok",
  spec: { html: HTML, sha256: SHA },
  ...over,
});
const widget = (over: Partial<AppDisplay> = {}): AppDisplay =>
  envelope({
    kind: "mcp_app",
    source: { by: "engine", tool_use_ids: ["toolu_1"] },
    spec: { html: HTML, sha256: SHA, server: "counter", tool: "show_counter", uri: "ui://counter/widget.html", csp: { connect: ["https://api.example.com"], resource: [] }, tool_input: {}, tool_result: { content: [] } },
    ...over,
  });

describe("the app envelope", () => {
  test("a model-written app and an author widget parse", () => {
    expect(appDisplaySchema.safeParse(envelope()).success).toBe(true);
    expect(appDisplaySchema.safeParse(widget()).success).toBe(true);
  });

  test("withheld carries no HTML; ok carries it, and only when the policy allowed it", () => {
    const { spec: _s, ...noSpec } = envelope();
    expect(appDisplaySchema.safeParse({ ...noSpec, status: "withheld", policy: { allowed: false, reason: "hop_none", hosted: false } }).success).toBe(true);
    expect(appDisplaySchema.safeParse({ ...envelope(), status: "withheld" }).success).toBe(false);
    expect(appDisplaySchema.safeParse({ ...noSpec, status: "ok" }).success).toBe(false);
    expect(appDisplaySchema.safeParse(envelope({ policy: { allowed: false, reason: "hosted_model_off", hosted: true } })).success).toBe(false);
  });

  test("HTML over the source's cap is refused: 64 KiB for a model-written app, 256 KiB for a widget", () => {
    const html = (bytes: number) => `<p>${"x".repeat(bytes - 7)}</p>`;
    expect(appDisplaySchema.safeParse(envelope({ spec: { html: html(APP_LIMITS.modelHtmlBytes), sha256: SHA } })).success).toBe(true);
    expect(appDisplaySchema.safeParse(envelope({ spec: { html: html(APP_LIMITS.modelHtmlBytes + 1), sha256: SHA } })).success).toBe(false);
    const w = widget();
    expect(appDisplaySchema.safeParse({ ...w, spec: { ...w.spec!, html: html(APP_LIMITS.modelHtmlBytes + 1) } }).success).toBe(true);
    expect(appDisplaySchema.safeParse({ ...w, spec: { ...w.spec!, html: html(APP_LIMITS.widgetHtmlBytes + 1) } }).success).toBe(false);
  });

  test("a model-written app may not name a server, a tool or a CSP; a widget must name its server, tool and resource", () => {
    expect(appDisplaySchema.safeParse(envelope({ spec: { html: HTML, sha256: SHA, csp: { connect: ["https://evil.example.com"], resource: [] } } })).success).toBe(false);
    expect(appDisplaySchema.safeParse(envelope({ spec: { html: HTML, sha256: SHA, server: "counter" } })).success).toBe(false);
    const w = widget();
    const { server: _s, ...noServer } = w.spec!;
    expect(appDisplaySchema.safeParse({ ...w, spec: noServer }).success).toBe(false);
  });

  test("a CSP origin that could end a directive or add a keyword is refused", () => {
    const w = widget();
    for (const bad of ["https://a.example.com; script-src *", "'unsafe-eval'", "*", "http://plain.example.com", "javascript:alert(1)", "https://EXAMPLE.com", "https://example"]) {
      expect([bad, appDisplaySchema.safeParse({ ...w, spec: { ...w.spec!, csp: { connect: [bad], resource: [] } } }).success]).toEqual([bad, false]);
    }
    expect(appDisplaySchema.safeParse({ ...w, spec: { ...w.spec!, csp: { connect: ["https://*.example.com", "wss://live.example.com:8443"], resource: [] } } }).success).toBe(true);
  });

  test("tool input and result over their caps are refused", () => {
    const w = widget();
    expect(appDisplaySchema.safeParse({ ...w, spec: { ...w.spec!, tool_input: { x: "y".repeat(APP_LIMITS.toolInputBytes) } } }).success).toBe(false);
    expect(appDisplaySchema.safeParse({ ...w, spec: { ...w.spec!, tool_result: { content: [{ type: "text", text: "y".repeat(APP_LIMITS.toolResultBytes) }] } } }).success).toBe(false);
  });

  test("the block envelope schema sets an app aside: a client built before apps shows its fallback", () => {
    expect(displayEnvelopeSchema.safeParse(envelope()).success).toBe(false);
  });
});

describe("the sealed frame's CSP", () => {
  const directives = (csp: string) => new Map(csp.split("; ").map((d) => [d.split(" ")[0]!, d.split(" ").slice(1)]));

  test("a model-written app reaches no network at all", () => {
    const d = directives(appFrameCsp({ kind: "model" }));
    expect(d.get("default-src")).toEqual(["'none'"]);
    expect(d.get("connect-src")).toEqual(["'none'"]);
    expect(d.get("script-src")).toEqual(["'unsafe-inline'"]);
    expect(d.get("style-src")).toEqual(["'unsafe-inline'"]);
    expect(d.get("img-src")).toEqual(["data:", "blob:"]);
    for (const k of ["frame-src", "worker-src", "object-src", "form-action", "base-uri"]) expect([k, d.get(k)]).toEqual([k, ["'none'"]]);
    expect(d.get("sandbox")).toEqual(["allow-scripts"]);
    // no https: anywhere
    expect(appFrameCsp({ kind: "model" })).not.toContain("https:");
  });

  test("a model-written app's CSP ignores any domains it is handed", () => {
    expect(appFrameCsp({ kind: "model", csp: { connect: ["https://evil.example.com"], resource: ["https://evil.example.com"] } })).toBe(appFrameCsp({ kind: "model" }));
  });

  test("a widget reaches its declared origins only, and nothing that is not a host source", () => {
    const csp = appFrameCsp({ kind: "widget", csp: { connect: ["https://api.example.com", "https://x.example.com; script-src *", "'unsafe-eval'"], resource: ["https://cdn.example.com"] } });
    const d = directives(csp);
    expect(d.get("connect-src")).toEqual(["https://api.example.com"]);
    expect(d.get("script-src")).toEqual(["'unsafe-inline'", "https://cdn.example.com"]);
    expect(d.get("img-src")).toEqual(["data:", "blob:", "https://cdn.example.com"]);
    expect(d.get("frame-src")).toEqual(["'none'"]);
    expect(csp).not.toContain("unsafe-eval");
    expect(csp.split("; ").filter((x) => x.startsWith("script-src"))).toHaveLength(1);
  });

  test("a widget with no declared domains has no network", () => {
    expect(directives(appFrameCsp({ kind: "widget", csp: { connect: [], resource: [] } })).get("connect-src")).toEqual(["'none'"]);
  });

  test("headers: the policy, no referrer, no sniffing, HTML", () => {
    expect(appFrameHeaders({ kind: "model" })).toMatchObject({ "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
  });

  test("the query round-trips, and a query this host did not write is refused", () => {
    const p = { kind: "widget" as const, csp: { connect: ["https://api.example.com"], resource: ["https://cdn.example.com", "https://*.example.com"] } };
    expect(parseAppFrameQuery(new URLSearchParams(appFrameQuery(p)))).toEqual(p);
    expect(parseAppFrameQuery(new URLSearchParams(appFrameQuery({ kind: "model" })))).toEqual({ kind: "model" });
    expect(parseAppFrameQuery(new URLSearchParams("k=model&c=https://api.example.com"))).toBeNull();
    expect(parseAppFrameQuery(new URLSearchParams("k=widget&c=https://a.example.com;script-src%20*"))).toBeNull();
    expect(parseAppFrameQuery(new URLSearchParams("k=page"))).toBeNull();
    expect(parseAppFrameQuery(new URLSearchParams(`k=widget&c=${Array.from({ length: 17 }, (_, i) => `https://a${i}.example.com`).join(",")}`))).toBeNull();
  });

  test("the loader takes one message, from its parent only, and writes it", () => {
    expect(APP_FRAME_HTML).toContain("e.source!==p");
    expect(APP_FRAME_HTML).toContain('window.removeEventListener("message",on)');
    expect(APP_FRAME_HTML).toContain(JSON.stringify(APP_FRAME_LOAD));
    // its own ready is a JSON string, as every frame's message must be
    expect(APP_FRAME_HTML).toContain(`p.postMessage(${JSON.stringify(APP_FRAME_READY_MESSAGE)},"*")`);
    expect(APP_FRAME_HTML).toContain("if(p===window)return");
  });
});

describe("Show kind app (a model-written app)", () => {
  const app = (over: Record<string, unknown> = {}) => ({ block_id: "sim-1", kind: "app", spec: { html: HTML, height: 360 }, fallback: { text: FALLBACK }, ...over });

  test("shown where the policy allows apps", () => {
    const r = checkShowInput(app(), { apps: true });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.show).toMatchObject({ kind: "app", spec: { html: HTML, height: 360 }, fallback: FALLBACK });
  });

  test("refused KIND_NOT_ALLOWED where it does not, with the reason, and its fallback kept for the person", () => {
    const r = checkShowInput(app(), { apps: false, appsWhy: "apps you write are not shown on a hosted page" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatchObject({ code: "KIND_NOT_ALLOWED", path: "kind", message: "apps you write are not shown on a hosted page" });
      expect(r.fallback).toBe(FALLBACK);
    }
    expect(checkShowInput(app()).ok).toBe(false);
  });

  test("the fallback is required, and holds the usual rules", () => {
    const { fallback: _f, ...none } = app();
    expect(checkShowInput(none, { apps: true })).toMatchObject({ ok: false, error: { code: "FALLBACK_MISSING" } });
    expect(checkShowInput(app({ fallback: { text: "See the app." } }), { apps: true })).toMatchObject({ ok: false, error: { code: "FALLBACK_UNINFORMATIVE" } });
    expect(checkShowInput(app({ fallback: { text: FALLBACK, table: { from: "rows" } } }), { apps: true })).toMatchObject({ ok: false, error: { path: "fallback.table" } });
  });

  test("HTML over 64 KiB is SPEC_TOO_LARGE; an empty page or a NUL is refused", () => {
    expect(checkShowInput(app({ spec: { html: "x".repeat(APP_LIMITS.modelHtmlBytes + 1) } }), { apps: true })).toMatchObject({ ok: false, error: { code: "SPEC_TOO_LARGE", path: "spec.html" } });
    expect(checkShowInput(app({ spec: { html: "" } }), { apps: true }).ok).toBe(false);
    expect(checkShowInput(app({ spec: { html: "<p>a\u0000b</p>" } }), { apps: true }).ok).toBe(false);
    expect(checkShowInput(app({ spec: { html: HTML, csp: { connect: ["https://evil.example.com"] } } }), { apps: true })).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });

  test("an app may not embed a frame (a fresh window with its own WebRTC): refused whatever the case or the closing", () => {
    for (const tag of ["<iframe srcdoc=x>", "<IFRAME>", "<frame/>", "<object data=x>", "<embed src=x>", "<fencedframe>", "<portal>", '<template shadowrootmode="closed">']) {
      expect([tag, checkShowInput(app({ spec: { html: `<p>a</p>${tag}` } }), { apps: true })]).toMatchObject([tag, { ok: false, error: { code: "VALIDATION_FAILED", path: "spec.html" } }]);
    }
    expect(checkShowInput(app({ spec: { html: "<p>an iframe-like word, <iframes> are not tags</p>" } }), { apps: true }).ok).toBe(true);
  });
});

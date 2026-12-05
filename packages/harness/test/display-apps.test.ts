import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appDisplaySchema, type AppDisplay, type DisplayCaps, type EngineEvent, type ToolResultEvent } from "@mlpal/harness-protocol";
import { createShowTool, resolveDisplay, type DisplayHistory } from "../src/display";
import { resolveApps, widgetBlockId, widgetEnvelope, type McpAppResult } from "../src/display/apps";
import { GatewayError, type ModelClient, type ModelRequest, type ModelResult } from "../src/gateway/client";
import { AgentSession, type AgentConfig } from "../src/loop/agent";
import { McpManager } from "../src/mcp/manager";
import { appResourceOf, declaredCsp, toolUiOf } from "../src/mcp/apps";
import { JsonLogger } from "../src/obs/logger";
import { MemoryMetrics } from "../src/obs/metrics";
import { createPolicy } from "../src/permission/engine";
import { uiSchema } from "../src/profile/ui";
import { LocalStore } from "../src/store/local";
import { defaultRegistry, type ToolResult } from "../src/tools";
import { runTool, ToolRegistry } from "../src/tools/registry";

const APP_SERVER = join(import.meta.dir, "fixtures", "mock-mcp-app-server.mjs");
const WEB: DisplayCaps = { v: 1, client: "web", levels: ["text", "block", "app"], catalogs: ["harness.v1/1"], viewport: "desktop", theme: "light", locale: "en-US", timeZone: "UTC" };
const BLOCKS_ONLY: DisplayCaps = { ...WEB, levels: ["text", "block"] };
const FALLBACK = "A reorder-point simulator for the Ridgeline 2P: at 2,400 units an order, stock stays above 1,500.";
const HTML = "<!doctype html><p>simulator</p><script>parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/size-changed',params:{height:200}},'*')</script>";
const appShow = (over: Record<string, unknown> = {}) => ({ block_id: "sim-1", kind: "app", spec: { html: HTML }, fallback: { text: FALLBACK }, ...over });
const history = (): DisplayHistory => ({ revisions: new Map(), toolUseIds: new Set(), verifiableIds: new Set() });
const modelText = (r: ToolResult) => (typeof r.content === "string" ? r.content : r.content.map((b) => (b.type === "text" ? b.text : "")).join(""));

function showTool(caps: DisplayCaps, apps?: { hop?: "none" | "author" | "author_and_model"; hosted: boolean }) {
  const logger = new JsonLogger({ level: "error", sink: () => {} });
  const policy = resolveDisplay(caps, apps ? { apps } : {})!;
  const show = createShowTool({ policy, history: async () => history(), logger, metrics: new MemoryMetrics() });
  return { show, call: (input: unknown) => show.call(input, { cwd: "/w", runId: "run-1" }) };
}

describe("the run's app policy", () => {
  test("only a client that declares the app level gets one", () => {
    expect(resolveApps(BLOCKS_ONLY, { hosted: false })).toBeUndefined();
    expect(resolveApps(WEB, undefined)).toEqual({ author: { allowed: true, reason: "default", hosted: false }, model: { allowed: true, reason: "default", hosted: false } });
    // a hosted page runs model-written apps as a person's own workspace does (founder, 2026-12-05)
    expect(resolveApps(WEB, { hosted: true, hop: "author_and_model" })?.model).toEqual({ allowed: true, reason: "hop_setting", hosted: true, hop_apps: "author_and_model" });
    expect(resolveApps(WEB, { hosted: true })?.model).toEqual({ allowed: true, reason: "default", hosted: true });
    expect(resolveApps(WEB, { hosted: true, hop: "author" })?.model).toEqual({ allowed: false, reason: "hop_author_only", hosted: true, hop_apps: "author" });
  });
});

describe("Show kind app", () => {
  test("own workspace: shown as an app envelope, sealed HTML with its hash; the model reads one line", async () => {
    const { call, show } = showTool(WEB, { hosted: false });
    const r = await call(appShow({ spec: { html: HTML, height: 400 } }));
    expect(r.isError).toBeUndefined();
    expect(modelText(r)).toBe("Shown sim-1 r1 (app) in the thread.");
    const [e] = r.meta!.display as AppDisplay[];
    expect(appDisplaySchema.safeParse(e).success).toBe(true);
    expect(e).toMatchObject({ level: "app", kind: "app", status: "ok", policy: { allowed: true, reason: "default" }, spec: { html: HTML, height: 400 }, fallback: { text: FALLBACK } });
    expect(e!.spec!.sha256).toMatch(/^[0-9a-f]{64}$/);
    // the model's schema names the app kind and its members
    const schema = show.jsonSchema as { properties: { kind: { enum: string[] }; spec: { properties: Record<string, unknown> } } };
    expect(schema.properties.kind.enum).toContain("app");
    expect(Object.keys(schema.properties.spec.properties)).toContain("html");
  });

  for (const [name, apps, why] of [
    ["a hosted page whose HOP keeps to author apps", { hosted: true, hop: "author" as const }, "this agent's author turned model-written apps off"],
    ["a HOP with apps none", { hosted: false, hop: "none" as const }, "this agent's author turned model-written apps off"],
    ["a HOP with author apps only", { hosted: false, hop: "author" as const }, "this agent's author turned model-written apps off"],
  ] as const) {
    test(`${name}: refused KIND_NOT_ALLOWED with the reason; the person sees the fallback; no app in the schema`, async () => {
      const { call, show } = showTool(WEB, apps);
      const r = await call(appShow());
      expect(r.isError).toBe(true);
      expect(modelText(r)).toContain('"error":"KIND_NOT_ALLOWED"');
      expect(modelText(r)).toContain(why);
      const display = r.meta?.display ?? [];
      expect(display).toHaveLength(1);
      expect(display[0]).toMatchObject({ level: "text", status: "repairing", fallback: { text: FALLBACK } });
      expect(JSON.stringify(display)).not.toContain("<script");
      expect((show.jsonSchema as { properties: { kind: { enum: string[] } } }).properties.kind.enum).not.toContain("app");
    });
  }

  test("an app asked onto the canvas or in place of a block is shown in the thread, and the model is told", async () => {
    const { call } = showTool(WEB, { hosted: false });
    // fig-1 was never shown: a block's replaces would be refused, so passing proves an app's was dropped first
    const r = await call(appShow({ placement: { surface: "canvas" }, replaces: "fig-1" }));
    expect(modelText(r)).toBe("Shown sim-1 r1 (app) in the thread.\nNote: placement: an app is shown in the thread, not on the canvas.\nNote: replaces: an app takes a place of its own and replaces no block.");
    const [e] = r.meta!.display as AppDisplay[];
    expect(appDisplaySchema.safeParse(e).success).toBe(true);
    expect(e).not.toHaveProperty("placement");
  });

  test("a client that does not draw apps is refused the same way", async () => {
    const r = await showTool(BLOCKS_ONLY).call(appShow());
    expect(modelText(r)).toContain("this person's client does not run apps");
  });
});

const app: McpAppResult = {
  server: "counter",
  tool: "show_counter",
  uri: "ui://counter/widget.html",
  html: "<p>widget</p>",
  csp: { connect: ["https://api.example.com"], resource: [] },
  input: { label: "a" },
  result: { content: [{ type: "text", text: "The counter is at 3." }], structuredContent: { count: 3 } },
  text: "The counter is at 3.",
};

describe("an author widget's envelope", () => {
  test("allowed: the HTML, its CSP, the call's input and result; the block id comes from the call", () => {
    const e = widgetEnvelope(app, "toolu_9", resolveApps(WEB, { hosted: true })!);
    expect(appDisplaySchema.safeParse(e).success).toBe(true);
    expect(e).toMatchObject({ block_id: widgetBlockId("toolu_9"), kind: "mcp_app", status: "ok", source: { by: "engine", tool_use_ids: ["toolu_9"] }, spec: { server: "counter", tool: "show_counter", csp: app.csp, tool_input: app.input } });
    expect(e.fallback.text).toBe("The counter is at 3.");
  });

  test("a HOP with apps none: withheld, no HTML, the fallback and the reason", () => {
    const e = widgetEnvelope(app, "toolu_9", resolveApps(WEB, { hosted: false, hop: "none" })!);
    expect(appDisplaySchema.safeParse(e).success).toBe(true);
    expect(e.status).toBe("withheld");
    expect(e.spec).toBeUndefined();
    expect(e.policy).toMatchObject({ allowed: false, reason: "hop_none" });
    expect(JSON.stringify(e)).not.toContain("<p>widget");
  });

  test("a fallback from the tool's text is made inert, and never empty", () => {
    expect(widgetEnvelope({ ...app, text: "<img src=x onerror=alert(1)> ![x](javascript:1)\u001b[31m" }, "t", resolveApps(WEB, undefined)!).fallback.text).not.toMatch(/<img|!\[|\u001b/);
    expect(widgetEnvelope({ ...app, text: "" }, "t", resolveApps(WEB, undefined)!).fallback.text).toBe("show_counter answered with a widget and no text.");
  });
});

describe("MCP Apps metadata from a server", () => {
  test("ui.resourceUri wins over the flat key; a URI that is not ui:// is no UI; visibility defaults to both", () => {
    expect(toolUiOf({ ui: { resourceUri: "ui://a" }, "ui/resourceUri": "ui://b" }).resourceUri).toBe("ui://a");
    expect(toolUiOf({ "ui/resourceUri": "ui://b" }).resourceUri).toBe("ui://b");
    expect(toolUiOf({ ui: { resourceUri: "https://evil.example.com/x.html" } }).resourceUri).toBeUndefined();
    expect([...toolUiOf({}).visibility].sort()).toEqual(["app", "model"]);
    expect([...toolUiOf({ ui: { visibility: ["app"] } }).visibility]).toEqual(["app"]);
    expect([...toolUiOf({ ui: { visibility: "app" } }).visibility].sort()).toEqual(["app", "model"]);
  });

  test("declared domains: only well-formed origins, lowercased, deduplicated, capped; the HOP's list narrows them", () => {
    const meta = { ui: { csp: { connectDomains: ["https://API.example.com/", "https://api.example.com", "javascript:alert(1)", "https://a.example.com; script-src *"], resourceDomains: Array.from({ length: 20 }, (_, i) => `https://c${i}.example.com`) } } };
    const { csp, dropped } = declaredCsp(meta);
    expect(csp.connect).toEqual(["https://api.example.com"]);
    expect(csp.resource).toHaveLength(16);
    expect(dropped).toBe(3 + 4);
    expect(declaredCsp(meta, ["https://c1.example.com"]).csp).toEqual({ connect: [], resource: ["https://c1.example.com"] });
  });

  test("a widget's call goes through the wrapper a model's call does: the host's per-call _meta reaches the server", async () => {
    const reg = new ToolRegistry();
    const mcp = new McpManager();
    const seen: unknown[] = [];
    mcp.setCallMeta((ctx) => (seen.push(ctx.toolUseId), { "io.mlpal/run": ctx.sessionId }));
    try {
      await mcp.connectAll({ counter: { command: "node", args: [APP_SERVER] } }, reg);
      await mcp.callForApp("counter", "get_count", {}, { cwd: process.cwd(), sessionId: "s9", toolUseId: "widget-7" });
      expect(seen).toEqual(["widget-7"]);
    } finally {
      await mcp.close();
    }
  }, 20_000);

  test("a resource that is not HTML, is empty or is over 256 KiB is not shown", () => {
    expect(appResourceOf({ contents: [{ uri: "ui://a", mimeType: "text/plain", text: "x" }] })).toEqual({ ok: false, why: "not_html" });
    expect(appResourceOf({ contents: [{ uri: "ui://a", mimeType: "text/html;profile=mcp-app", text: "  " }] })).toEqual({ ok: false, why: "empty" });
    expect(appResourceOf({ contents: [{ uri: "ui://a", mimeType: "text/html;profile=mcp-app", text: "x".repeat(256 * 1024 + 1) }] })).toEqual({ ok: false, why: "too_large" });
    expect(appResourceOf({ contents: [{ uri: "ui://a", mimeType: "text/html;profile=mcp-app", blob: Buffer.from("<p>b</p>").toString("base64") }] })).toMatchObject({ ok: true, resource: { html: "<p>b</p>" } });
  });
});

describe("McpManager with an MCP Apps server", () => {
  test("a UI tool's call carries its widget; app-only tools are kept from the model; a widget calls its server's tools", async () => {
    const reg = new ToolRegistry();
    const mcp = new McpManager();
    try {
      await mcp.connectAll({ counter: { command: "node", args: [APP_SERVER] } }, reg);
      const names = reg.schemas().map((s) => s.name).sort();
      expect(names).toEqual(["mcp__counter__legacy_widget", "mcp__counter__model_note", "mcp__counter__show_counter"]);

      const res = await runTool(reg, "mcp__counter__show_counter", { label: "a" }, { cwd: process.cwd() });
      expect(res.content).toBe("The counter is at 3.");
      const w = res.meta?.mcpApp;
      expect(w).toMatchObject({ server: "counter", tool: "show_counter", uri: "ui://counter/widget.html", input: { label: "a" }, result: { structuredContent: { count: 3 } }, text: "The counter is at 3." });
      // the bad values and the frame domain never reach the CSP
      expect(w?.csp).toEqual({ connect: ["https://api.example.com"], resource: ["https://cdn.example.com"] });
      expect(w?.html).toContain("ui/initialize");
      // the deprecated flat key works too
      expect((await runTool(reg, "mcp__counter__legacy_widget", {}, { cwd: process.cwd() })).meta?.mcpApp?.uri).toBe("ui://counter/widget.html");
      // the model never sees structuredContent: content only
      expect(JSON.stringify(res.content)).not.toContain("structuredContent");

      expect(mcp.appTool("counter", "get_count")).toEqual({ name: "get_count", title: "Read the count", description: "The current count", read_only: true, app: true });
      expect(mcp.appTool("counter", "reset_counter")).toMatchObject({ read_only: false, app: true });
      expect(mcp.appTool("counter", "model_note")).toMatchObject({ app: false });
      expect(mcp.appTool("counter", "nope")).toBeUndefined();
      const ctx = { cwd: process.cwd(), sessionId: "s1", toolUseId: "widget-1" };
      expect(await mcp.callForApp("counter", "get_count", {}, ctx)).toEqual({ ok: true, result: { content: [{ type: "text", text: "3" }], structuredContent: { count: 3 } }, text: "3" });
      expect(await mcp.callForApp("counter", "model_note", {}, ctx)).toMatchObject({ ok: false, code: "not_for_apps" });
      expect(await mcp.callForApp("counter", "nope", {}, ctx)).toMatchObject({ ok: false, code: "unknown_tool" });
      expect(await mcp.callForApp("other", "get_count", {}, ctx)).toMatchObject({ ok: false, code: "unknown_tool" });
    } finally {
      await mcp.close();
    }
  }, 20_000);

  test("the HOP narrows a server's widget domains", async () => {
    const reg = new ToolRegistry();
    const mcp = new McpManager();
    mcp.setWidgetDomains((server) => (server === "counter" ? [] : undefined));
    try {
      await mcp.connectAll({ counter: { command: "node", args: [APP_SERVER] } }, reg);
      const res = await runTool(reg, "mcp__counter__show_counter", {}, { cwd: process.cwd() });
      expect(res.meta?.mcpApp?.csp).toEqual({ connect: [], resource: [] });
    } finally {
      await mcp.close();
    }
  }, 20_000);

  test("a widget over 256 KiB is not shown: the step's text is", async () => {
    const reg = new ToolRegistry();
    const mcp = new McpManager();
    try {
      await mcp.connectAll({ counter: { command: "node", args: [APP_SERVER], env: { MOCK_APP_BIG: "1" } } }, reg);
      const res = await runTool(reg, "mcp__counter__show_counter", {}, { cwd: process.cwd() });
      expect(res.content).toBe("The counter is at 3.");
      expect(res.meta?.mcpApp).toBeUndefined();
    } finally {
      await mcp.close();
    }
  }, 20_000);
});

// ─── the engine: a UI tool's result reaches the client as an app envelope, under the policy ───

class Scripted implements ModelClient {
  private i = 0;
  readonly seen: ModelRequest[] = [];
  constructor(private readonly scripts: ModelResult[]) {}
  async *stream(req: ModelRequest): AsyncGenerator<never, ModelResult, void> {
    this.seen.push(structuredClone({ ...req, signal: undefined }));
    const r = this.scripts[this.i++];
    if (!r) throw new GatewayError("script exhausted", 500);
    return r;
  }
}
const use = (id: string, name: string, input: unknown): ModelResult => ({
  model: "test",
  message: { role: "assistant", content: [{ type: "tool_use", id, name, input: input as Record<string, unknown> }] },
  usage: { input_tokens: 10, output_tokens: 5 },
  stopReason: "tool_use",
});
const done = (text: string): ModelResult => ({ model: "test", message: { role: "assistant", content: [{ type: "text", text }] }, usage: { input_tokens: 8, output_tokens: 4 }, stopReason: "end_turn" });

let root: string;
beforeEach(async () => {
  root = join(tmpdir(), `yodex-apps-${crypto.randomUUID()}`);
  await mkdir(join(root, "work"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function runWith(extra: Partial<AgentConfig>, scripts: ModelResult[]): Promise<{ events: EngineEvent[]; model: Scripted }> {
  const tools = defaultRegistry();
  const mcp = new McpManager();
  await mcp.connectAll({ counter: { command: "node", args: [APP_SERVER] } }, tools);
  const model = new Scripted(scripts);
  const s = new AgentSession({
    agentId: "ag1",
    sessionId: "s1",
    workspace: "w",
    cwd: join(root, "work"),
    model: "test",
    systemPrompt: "You are a test.",
    tools,
    store: new LocalStore(root),
    model_client: model,
    canUseTool: createPolicy({ mode: "autopilot" }),
    ...extra,
  });
  const events: EngineEvent[] = [];
  try {
    for await (const e of s.run({ text: "show the counter" })) events.push(e);
  } finally {
    await mcp.close();
  }
  return { events, model };
}
const results = (events: EngineEvent[]) => events.filter((e): e is ToolResultEvent => e.type === "tool_result");

describe("the engine sends an author widget as an app", () => {
  test("own workspace: the app envelope rides on the tool result; the model reads only the text", async () => {
    const { events, model } = await runWith({ display: WEB }, [use("toolu_1", "mcp__counter__show_counter", {}), done("ok")]);
    const [r] = results(events);
    expect(r!.content).toBe("The counter is at 3.");
    const [e] = r!.display as AppDisplay[];
    expect(e).toMatchObject({ level: "app", kind: "mcp_app", status: "ok", block_id: widgetBlockId("toolu_1") });
    expect(appDisplaySchema.safeParse(e).success).toBe(true);
    // what the model got back is the text, never the widget
    expect(JSON.stringify(model.seen[1]!.messages)).not.toContain("ui/initialize");
  }, 20_000);

  test("a HOP with apps none: withheld with the reason, the fallback kept", async () => {
    const { events } = await runWith({ display: WEB, apps: { hop: "none", hosted: false } }, [use("toolu_1", "mcp__counter__show_counter", {}), done("ok")]);
    const [e] = results(events)[0]!.display as AppDisplay[];
    expect(e).toMatchObject({ status: "withheld", policy: { allowed: false, reason: "hop_none" }, fallback: { text: "The counter is at 3." } });
    expect(e!.spec).toBeUndefined();
  }, 20_000);

  test("a client that does not draw apps gets no app at all; the step's text carries the result", async () => {
    const { events } = await runWith({ display: BLOCKS_ONLY }, [use("toolu_1", "mcp__counter__show_counter", {}), done("ok")]);
    const [r] = results(events);
    expect(r!.display).toBeUndefined();
    expect(r!.content).toBe("The counter is at 3.");
  }, 20_000);

  test("no display declared (the terminal): the text only", async () => {
    const { events } = await runWith({}, [use("toolu_1", "mcp__counter__show_counter", {}), done("ok")]);
    expect(results(events)[0]!.display).toBeUndefined();
  }, 20_000);
});

describe("hop.yaml ui.apps and ui.widget_domains", () => {
  test("parse, and refuse what is not a setting or an origin", () => {
    expect(uiSchema.parse({ apps: "author_and_model", widget_domains: { counter: ["https://api.example.com"] } })).toMatchObject({ apps: "author_and_model", widget_domains: { counter: ["https://api.example.com"] } });
    expect(uiSchema.safeParse({ apps: "everything" }).success).toBe(false);
    expect(uiSchema.safeParse({ widget_domains: { counter: ["https://a.example.com; script-src *"] } }).success).toBe(false);
  });
});

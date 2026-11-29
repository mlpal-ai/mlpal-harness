import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { EngineEvent, ImageAskDetail } from "@mlpal/harness-protocol";
import { GatewayError, type ModelClient, type ModelRequest, type ModelResult } from "../src/gateway/client";
import { validEstimate, validResolution, type ImageGateway, type ImageRequest, type ImageResolution, type ImageResolveOutcome } from "../src/gateway/images";
import { AgentSession, heldCall, type AskContext } from "../src/loop/agent";
import { effectiveEntries } from "../src/loop/messages";
import { createPolicy } from "../src/permission/engine";
import type { ModelInfo } from "../src/registry/models";
import { LocalStore } from "../src/store/local";
import { ToolRegistry } from "../src/tools/registry";
import { createGenerateImageTool, type GenerateImageDeps } from "../src/tools/builtin/image";
import { checkDownload, presignedUrl } from "./image-gateway-fixture";

/**
 * The image ask by cost (decided before the permission check, `Tool.preflight`): only an estimate over the HOP's
 * threshold, or no estimate, asks. Several images or hd under the threshold do not. A cruise-mode session, so
 * GenerateImage (an edit) runs unasked unless its cost asks.
 */
const magic = JSON.parse(readFileSync(new URL("../../protocol/test/fixtures/display/media-magic.vectors.json", import.meta.url), "utf8")) as { vectors: Array<{ name: string; hex: string }> };
const PNG = Buffer.from(magic.vectors.find((v) => v.name === "png 1536x1024")!.hex, "hex");
const DAY = "2026-11-29";
const model = (tag: string): ModelInfo => ({ tag, displayName: tag, provider: "p", capabilities: { operation: "image_generation", streaming: false, tools: false, vision: false, pdf: false, audio: false }, contextLength: null, maxOutputTokens: null, deprecated: false, effortLevels: [] });

let root: string;
beforeEach(() => {
  root = join(tmpdir(), `genimg-pre-${crypto.randomUUID()}`);
  mkdirSync(root, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function gateway(resolve?: (req: unknown) => ImageResolveOutcome) {
  const state = { submits: 0, resolves: 0, models: [] as string[] };
  const gw: ImageGateway = {
    submit: async (req: ImageRequest) => (state.submits++, state.models.push(req.model), { result: { data: Array.from({ length: req.n }, (_, i) => ({ url: presignedUrl("job-pre", i) })), model: req.model, cost: { compute_units: 0.01 } } }),
    job: async () => {
      throw new Error("no job");
    },
    download: async (url) => (checkDownload(url), PNG),
    ...(resolve ? { resolve: async (req: unknown) => (state.resolves++, resolve(req)) } : {}),
  };
  return { gw, state };
}
const tool = (gw: ImageGateway, extra: Partial<GenerateImageDeps> = {}) => createGenerateImageTool({ images: gw, models: () => [model("gpt-image-2")], now: () => new Date(`${DAY}T10:00:00Z`), sleep: async () => {}, ...extra });

class ScriptedModel implements ModelClient {
  private i = 0;
  constructor(private readonly scripts: ModelResult[]) {}
  async *stream(_r: ModelRequest): AsyncGenerator<never, ModelResult, void> {
    const r = this.scripts[this.i++];
    if (!r) throw new GatewayError("script exhausted", 500);
    return r;
  }
}
const use = (input: Record<string, unknown>): ModelResult => ({ model: "test", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_p", name: "GenerateImage", input }] }, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "tool_use" });
const done: ModelResult = { model: "test", message: { role: "assistant", content: [{ type: "text", text: "done" }] }, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" };

async function run(t: ReturnType<typeof tool>, input: Record<string, unknown>, onAsk?: (ask: AskContext) => Promise<void>) {
  const tools = new ToolRegistry();
  tools.register(t as never);
  const asks: AskContext[] = [];
  const s = new AgentSession({
    agentId: "a", sessionId: "s1", workspace: "w", cwd: root, model: "test", systemPrompt: "t", tools, store: new LocalStore(join(root, ".store")),
    model_client: new ScriptedModel([use(input), done]), canUseTool: createPolicy({ mode: "cruise" }),
    onAsk: async (_req, ask) => (asks.push(ask!), await onAsk?.(ask!), { behavior: "allow" }),
  });
  const events: EngineEvent[] = [];
  for await (const e of s.run({ text: "go" })) events.push(e);
  return { asks, result: (events.find((e) => e.type === "tool_result") as { content: string }).content };
}

describe("the image ask by cost", () => {
  test("one image under the threshold with a local price runs with no card; the result states its cost", async () => {
    const { gw, state } = gateway(() => ({ outcome: "not_found", status: 404, ms: 1 }));
    const r = await run(tool(gw, { estimate: () => 0.01 }), { prompt: "a fox", model: "gpt-image-2" });
    expect([r.asks.length, state.resolves, state.submits]).toEqual([0, 0, 1]);
    // the step line (the event's content goes on with the block's fallback text)
    expect(r.result.split("\n")[0]).toBe(`wrote media/2026-11-29/a-fox-1.png (1536×1024, ${PNG.length} B); 0.01 CU`);
  });

  test("several images or hd under the threshold no longer ask", async () => {
    const { gw } = gateway();
    const r = await run(tool(gw, { estimate: ({ n }) => n * 0.004 }), { prompt: "two foxes", n: 2, quality: "hd", model: "gpt-image-2" });
    expect(r.asks.length).toBe(0);
  });

  test("a model the engine cannot price asks, with the reason; over the threshold asks too", async () => {
    const { gw } = gateway();
    const unpriced = await run(tool(gw, { estimate: () => null }), { prompt: "a fox" });
    expect([unpriced.asks.length, unpriced.asks[0]?.alwaysAsk]).toEqual([1, expect.stringContaining("known only after the render")]);
    const dear = await run(tool(gateway().gw, { estimate: () => 0.09 }), { prompt: "a fox", model: "gpt-image-2" });
    expect([dear.asks.length, dear.asks[0]?.alwaysAsk]).toEqual([1, expect.stringContaining("over 0.02")]);
  });

  test("a 404 or a timeout on the preflight's resolve asks; the card reuses that answer, no second request", async () => {
    for (const outcome of ["not_found", "timeout"] as const) {
      const { gw, state } = gateway(() => ({ outcome, ms: 1 }));
      const r = await run(tool(gw, { estimate: () => null }), { prompt: "a fox" }, async (ask) => void (await ask.resolveAskDetail?.()));
      expect([outcome, r.asks.length, state.resolves]).toEqual([outcome, 1, 1]);
    }
  });

  test("an unpriced router tag the gateway resolves to a priced model under the threshold runs with no card", async () => {
    const prices = new Map([["gpt-image-2", { rateUnit: "per_image", inputCuRate: 0.01, outputCuRate: 0.01 }]]);
    const { gw, state } = gateway(() => ({ outcome: "ok", status: 200, ms: 1, resolution: { resolved_model: "gpt-image-2", size: { requested: "1024x1024", applied: "1024x1024", adjusted: false }, images: 1, width: 1024, height: 1024 } }));
    const t = createGenerateImageTool({ images: gw, models: () => [model("gpt-image-2"), model("gpt-image-2.6-sunburst")], prices: () => prices, now: () => new Date(`${DAY}T10:00:00Z`), sleep: async () => {} });
    const r = await run(t, { prompt: "a fox" });
    // decided on gpt-image-2's price, so it renders gpt-image-2: the router cannot pick the unpriced one (review 6 X1)
    expect([r.asks.length, state.resolves, state.models]).toEqual([0, 1, ["gpt-image-2"]]);
    expect(r.result.split("\n")[0]).toBe(`wrote media/2026-11-29/a-fox-1.png (1536×1024, ${PNG.length} B); 0.01 CU (estimated 0.01 CU)`);
  });

  test("an asked call whose preflight resolved: the card carries it, from the same single request", async () => {
    const { gw, state } = gateway(() => ({ outcome: "ok", status: 200, ms: 1, resolution: { resolved_model: "gpt-image-2.6-sunburst", size: { requested: "512x512", applied: "816x816", adjusted: true }, images: 1, width: 816, height: 816 } }));
    let shown: ImageAskDetail | undefined;
    const r = await run(tool(gw, { estimate: () => null }), { prompt: "a fox", size: "512x512" }, async (ask) => void (shown = (await ask.resolveAskDetail!()) as ImageAskDetail));
    expect([r.asks.length, state.resolves, shown?.resolved?.appliedSize]).toEqual([1, 1, "816x816"]);
  });

  test("a re-save by job looks nothing up and is not asked by cost", async () => {
    const { gw, state } = gateway(() => ({ outcome: "not_found", status: 404, ms: 1 }));
    expect(await tool(gw).preflight!({ job: "job-1" })).toEqual({ alwaysAsk: null, askDetail: null });
    expect(state.resolves).toBe(0);
  });

  test("an edit has no local price: asked, whether the gateway resolves without a price or not at all (review 6 L2)", async () => {
    const prices = new Map([["gpt-image-2", { rateUnit: "per_image", inputCuRate: 0.01, outputCuRate: 0.01 }]]);
    const resolved: ImageResolveOutcome = { outcome: "ok", status: 200, ms: 1, resolution: { resolved_model: "gpt-image-2", size: { requested: "1024x1024", applied: "1024x1024", adjusted: false }, images: 1, width: 1024, height: 1024 } };
    for (const answer of [resolved, { outcome: "not_found", status: 404, ms: 1 } as ImageResolveOutcome]) {
      const t = createGenerateImageTool({ images: gateway(() => answer).gw, models: () => [model("gpt-image-2")], prices: () => prices, now: () => new Date(`${DAY}T10:00:00Z`), sleep: async () => {} });
      const edit = await t.preflight!({ prompt: "a fox", model: "gpt-image-2", references: ["uploads/ref.png"] });
      expect([answer.outcome, edit.alwaysAsk, (edit.askDetail as ImageAskDetail).reasons]).toEqual([answer.outcome, "GenerateImage: the cost of gpt-image-2 is known only after the render", ["no_estimate"]]);
      const fresh = await t.preflight!({ prompt: "a fox", model: "gpt-image-2" });
      expect([fresh.alwaysAsk, (fresh.askDetail as ImageAskDetail).estimateCu]).toEqual([null, 0.01]);
    }
  });

  test("a call parked on its card and approved later renders the model the card named (review 6 L1)", async () => {
    const { gw, state } = gateway(() => ({ outcome: "ok", status: 200, ms: 1, resolution: { resolved_model: "gpt-image-2.6-sunburst", size: { requested: "1024x1024", applied: "1024x1024", adjusted: false }, images: 1, width: 1024, height: 1024 } }));
    const tools = new ToolRegistry();
    tools.register(tool(gw, { estimate: () => null }) as never);
    const store = new LocalStore(join(root, ".store"));
    const make = (scripts: ModelResult[]) =>
      new AgentSession({ agentId: "a", sessionId: "s1", workspace: "w", cwd: root, model: "test", systemPrompt: "t", tools, store, model_client: new ScriptedModel(scripts), canUseTool: createPolicy({ mode: "cruise" }), parkHeadless: "every_ask" });
    for await (const _e of make([use({ prompt: "a fox" })]).run({ text: "go" })) void _e;
    await store.flush?.();
    const parkId = heldCall(effectiveEntries(await store.conversation.read("s1")))!.parkId;
    for await (const _e of make([done]).approve({ decision: "allow", parkId })) void _e;
    expect([state.resolves, state.submits, state.models]).toEqual([1, 1, ["gpt-image-2.6-sunburst"]]);
  });

  test("an already-approved call skips the preflight", async () => {
    const { gw } = gateway();
    const t = tool(gw, { estimate: () => null });
    let preflights = 0;
    const pf = t.preflight!.bind(t);
    t.preflight = async (input, signal) => (preflights++, pf(input, signal));
    const tools = new ToolRegistry();
    tools.register(t as never);
    const store = new LocalStore(join(root, ".store"));
    const make = (scripts: ModelResult[]) =>
      new AgentSession({ agentId: "a", sessionId: "s1", workspace: "w", cwd: root, model: "test", systemPrompt: "t", tools, store, model_client: new ScriptedModel(scripts), canUseTool: createPolicy({ mode: "cruise" }), parkHeadless: "every_ask" });
    for await (const _e of make([use({ prompt: "a fox" })]).run({ text: "go" })) void _e;
    await store.flush?.();
    expect(preflights).toBe(1);
    const parkId = heldCall(effectiveEntries(await store.conversation.read("s1")))!.parkId;
    const events: EngineEvent[] = [];
    for await (const e of make([done]).approve({ decision: "allow", parkId })) events.push(e);
    expect(preflights).toBe(1);
    expect((events.find((e) => e.type === "tool_result") as { content: string }).content).toMatch(/^wrote media\//);
  });
});

describe("the gateway's estimate decides the ask (cu shown, cu_max against the threshold), and pins the render model", () => {
  const sunburst = (estimate: unknown, extra: Record<string, unknown> = {}): ImageResolveOutcome => {
    const r = validResolution({ resolved_model: "gpt-image-2.6-sunburst", size: { requested: "1024x1024", applied: "1024x1024", adjusted: false }, images: 1, width: 1024, height: 1024, estimate, ...extra }, 1);
    return { outcome: "ok", status: 200, ms: 1, resolution: r as ImageResolution };
  };
  const est = (o: Record<string, unknown> = {}) => ({ cu: 0.002157, cu_max: 0.010189, per_image_cu: 0.002157, basis: "measured_output_tokens", output_tokens_per_image: 719, ...o });

  test("under the threshold by cu_max: no card; the render is pinned to the resolved model; the line states the estimate", async () => {
    const { gw, state } = gateway(() => sunburst(est()));
    const r = await run(tool(gw, { estimate: () => null }), { prompt: "a fox" });
    expect([r.asks.length, state.resolves, state.models]).toEqual([0, 1, ["gpt-image-2.6-sunburst"]]);
    expect(r.result.split("\n")[0]).toBe(`wrote media/2026-11-29/a-fox-1.png (1536×1024, ${PNG.length} B); 0.01 CU (estimated 0.002157 CU)`);
  });

  test("over by cu_max only (cu under): asked, with cu on the card and cu_max in the reason", async () => {
    const { gw, state } = gateway(() => sunburst(est({ cu: 0.01, per_image_cu: 0.01, cu_max: 0.03 })));
    let shown: ImageAskDetail | undefined;
    const r = await run(tool(gw, { estimate: () => null }), { prompt: "a fox" }, async (ask) => void (shown = (await ask.resolveAskDetail!()) as ImageAskDetail));
    expect([r.asks.length, r.asks[0]?.alwaysAsk, shown?.estimateCu, shown?.reasons, state.resolves]).toEqual([1, "GenerateImage: up to 0.03 CU (over 0.02), estimated 0.01 CU", 0.01, ["over_threshold"], 1]);
    // approved after a card: still rendered with the model the estimate holds for
    expect(state.models).toEqual(["gpt-image-2.6-sunburst"]);
  });

  test("an estimate of null, with the gateway's reason: asked, saying why; the approved render is pinned to the model the card named", async () => {
    const { gw, state } = gateway(() => sunburst(null, { estimate_unavailable: "an edit has no measured cost" }));
    const r = await run(tool(gw, { estimate: () => null }), { prompt: "a fox" });
    expect([r.asks.length, r.asks[0]?.alwaysAsk, state.models]).toEqual([1, "GenerateImage: the cost of gpt-image-2.6-sunburst is known only after the render (an edit has no measured cost)", ["gpt-image-2.6-sunburst"]]);
  });

  test("a malformed estimate is no estimate: negative, cu_max under cu, not a number, an unknown basis, a bad token count", async () => {
    for (const bad of [est({ cu: -1 }), est({ cu_max: 0.001 }), est({ cu: "0.002" }), est({ basis: "guess" }), est({ output_tokens_per_image: 7.5 }), est({ per_image_cu: Number.POSITIVE_INFINITY }), "0.002", 5])
      expect(validEstimate(bad)).toBeNull();
    expect(validEstimate(est())).not.toBeNull();
    expect(validEstimate(est({ basis: "per_image_price", output_tokens_per_image: null }))).not.toBeNull();
    const { gw, state } = gateway(() => sunburst(est({ cu_max: 0.0001 })));
    const r = await run(tool(gw, { estimate: () => null }), { prompt: "a fox" });
    expect([r.asks.length, r.asks[0]?.alwaysAsk, state.models]).toEqual([1, expect.stringContaining("known only after the render"), ["gpt-image-2.6-sunburst"]]);
  });

  test("a gateway without the field: decided on the resolved model's local price (none here, so asked), and pinned to that model (review 6 X1)", async () => {
    const { gw, state } = gateway(() => sunburst(undefined));
    const r = await run(tool(gw, { estimate: () => null }), { prompt: "a fox" });
    expect([r.asks.length, state.models]).toEqual([1, ["gpt-image-2.6-sunburst"]]);
  });
});

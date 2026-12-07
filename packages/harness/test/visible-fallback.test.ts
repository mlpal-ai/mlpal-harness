/**
 * 0.38.0, the fallback rule (6 Dec 2026): a switch to a model of another family happens only on a clear, hard failure
 * of the main model, never because it is slow, and it is recorded once per switch (and once when the main model answers
 * again), so a client can show it to the person.
 */
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { EngineEvent, ModelFallbackEvent } from "@mlpal/harness-protocol";
import { FALLBACK_CATALOG } from "../src/catalog/catalog";
import { gatewayFailureClass, GatewayClient, GatewayError, isHardFailure, type ModelClient, type ModelResult, type ModelSwitch, modelFamily, sameFamily } from "../src/gateway/client";
import { SessionEventBus } from "../src/events/session-bus";
import { createTaskTool } from "../src/subagent/task";
import { AgentSession, servingFromHistory } from "../src/loop/agent";
import { effectiveEntries } from "../src/loop/messages";
import type { Metrics } from "../src/obs/metrics";
import { createPolicy } from "../src/permission/engine";
import { LocalStore } from "../src/store/local";
import { defaultRegistry } from "../src/tools";

const MAIN = "claude-opus-5-5";
const SAME = "claude-opus-5";
const CROSS = "gpt-6.2-sol";

function recorder(): Metrics & { counts: Array<{ name: string; tags?: Record<string, string> }> } {
  const counts: Array<{ name: string; tags?: Record<string, string> }> = [];
  return { counts, increment: (name, _v, tags) => void counts.push({ name, ...(tags ? { tags } : {}) }), histogram() {} };
}

describe("gatewayFailureClass: only an outage may leave the main model's family", () => {
  const http = (status: number, errorType?: string, code?: string) => new GatewayError("x", status, "http", errorType, code);
  test.each([
    ["500", http(500, "api_error"), "outage"],
    ["502 (a provider error behind the gateway)", http(502, "api_error", "upstream_error"), "outage"],
    ["503", http(503), "outage"],
    ["529 overloaded", http(529, "overloaded_error"), "outage"],
    ["a stream overloaded_error", new GatewayError("x", 502, "stream", "overloaded_error"), "outage"],
    ["404 model_not_found", http(404, "not_found_error", "model_not_found"), "unavailable"],
    ["503 model_unavailable", http(503, "api_error", "model_unavailable"), "unavailable"],
    ["a generic stream api_error (a provider stall arrives this way)", new GatewayError("x", 502, "stream", "api_error"), "upstream"],
    ["a stream timeout_error", new GatewayError("x", 502, "stream", "timeout_error"), "slow"],
    ["the client's timeout", new GatewayError("x", 408, "timeout"), "slow"],
    ["408", http(408), "slow"],
    ["504", http(504), "slow"],
    ["429", http(429, "rate_limit_error"), "throttled"],
    ["a stream rate limit", new GatewayError("x", 502, "stream", "rate_limit_error"), "throttled"],
    ["the network", new GatewayError("x", 0, "network"), "network"],
    ["400", http(400, "invalid_request_error"), "request"],
    ["404 an unknown path", http(404, "not_found_error"), "request"],
    ["413 too long", http(413, "request_too_large"), "request"],
    ["a stream bad request", new GatewayError("x", 502, "stream", "invalid_request_error"), "request"],
    ["a model the policy refuses", http(403, "permission_error", "model_access_denied"), "policy"],
    ["a spent budget", http(403, "permission_error", "budget_exceeded"), "spend"],
    ["a cancel", new GatewayError("x", 0, "cancelled"), "cancelled"],
  ] as const)("%s", (_name, err, want) => {
    expect(gatewayFailureClass(err)).toBe(want);
    expect(isHardFailure(err)).toBe(want === "outage" || want === "unavailable");
  });
});

describe("modelFamily", () => {
  test("reads the family from the id, whatever spelling the backend uses", () => {
    expect(modelFamily("claude-opus-5-5")).toBe("anthropic");
    expect(modelFamily("us.anthropic.claude-opus-5-v1:0")).toBe("anthropic");
    expect(modelFamily("gpt-6.2-sol")).toBe("openai");
    expect(modelFamily("global.openai.gpt-6-astra")).toBe("openai");
    expect(modelFamily("o4-mini")).toBe("openai");
    expect(modelFamily("gemini-3.5-flash")).toBe("google");
    expect(modelFamily("deepseek-v3")).toBe("deepseek");
    expect(modelFamily("us.meta.llama4-maverick-17b-instruct-v1:0")).toBe("meta");
    expect(modelFamily("us.deepseek.r1-v1:0")).toBe("deepseek");
    expect(modelFamily("llama-4-scout")).toBe("meta");
    expect(modelFamily("qwen3.5-max")).toBe("qwen");
    expect(sameFamily("us.meta.llama4-maverick-17b-instruct-v1:0", "us.deepseek.r1-v1:0")).toBe(false);
    // a region-prefixed vendor this build has no name for is still its own family, never the region's
    expect(modelFamily("us.moonshotai.kimi-k2-v1:0")).toBe("moonshotai");
    expect(sameFamily("us.moonshotai.kimi-k2-v1:0", "us.zai.glm-4-v1:0")).toBe(false);
    expect(sameFamily("global.moonshotai.kimi-k2-v1:0", "global.zai.glm-4-v1:0")).toBe(false);
    expect(sameFamily("claude-haiku-5-5", "claude-sonnet-5-5")).toBe(true);
    expect(sameFamily(MAIN, CROSS)).toBe(false);
  });

  test("a model the gateway resolves itself has no family, so it is never the same family", () => {
    expect(modelFamily("mlpal")).toBeUndefined();
    expect(modelFamily("user/my-endpoint")).toBeUndefined();
    expect(sameFamily("mlpal", "mlpal")).toBe(false);
  });

  test("agrees with the catalog's provider for every model the baked catalog names", () => {
    const named = Object.values(FALLBACK_CATALOG.tiers).flatMap((t) => [{ model: t.model, provider: t.provider }, ...t.alternates.map((a) => ({ model: a.model, provider: a.provider }))]);
    expect(named.length).toBeGreaterThan(4);
    for (const { model, provider } of named) if (model) expect({ model, family: modelFamily(model) }).toEqual({ model, family: provider });
  });
});

describe("the gateway client's failover ladder", () => {
  const origFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = origFetch;
  });
  const sse = (model: string) =>
    [
      `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "m1", model, usage: { input_tokens: 5, output_tokens: 0 } } })}`,
      `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}`,
      `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } })}`,
      `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
      `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } })}`,
      `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}`,
    ].join("\n\n") + "\n\n";
  /** The main model fails with `fail` every time; every other model answers. */
  function gateway(fail: () => Response | never): string[] {
    const asked: string[] = [];
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      const model = JSON.parse(init.body as string).model as string;
      asked.push(model);
      if (model === MAIN) return fail();
      return new Response(sse(model), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    return asked;
  }
  async function call(fallbackModels: string[], metrics = recorder()) {
    const client = new GatewayClient({ baseUrl: "http://gw", apiKey: "k", maxRetries: 0, metrics, sleep: async () => {} });
    const gen = client.stream({ model: MAIN, fallbackModels, messages: [{ role: "user", content: "hi" }], maxTokens: 10 });
    const switches: ModelSwitch[] = [];
    for (let r = await gen.next(); ; r = await gen.next()) {
      if (r.done) return { result: r.value, switches, metrics };
      if (r.value.type === "model_switch") switches.push(r.value);
    }
  }

  test("an outage of the main model (503 after retries) switches to the other family, announced", async () => {
    const asked = gateway(() => new Response(JSON.stringify({ error: { type: "api_error", message: "down" } }), { status: 503 }));
    const { result, switches } = await call([CROSS]);
    expect(result.model).toBe(CROSS);
    expect(switches).toEqual([{ type: "model_switch", from: MAIN, to: CROSS, code: "http_5xx", reason: "gateway 503 api_error" }]);
    expect(asked.filter((m) => m === MAIN).length).toBe(3); // the main model's retries came first
  });

  test("a slow main model (the client's timeout) never switches family: the call fails with the timeout, and the withheld rung is counted", async () => {
    const asked = gateway(() => {
      throw new DOMException("timed out", "TimeoutError");
    });
    const metrics = recorder();
    let caught: unknown;
    try {
      await call([CROSS], metrics);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(GatewayError);
    expect((caught as GatewayError).kind).toBe("timeout");
    expect(asked).not.toContain(CROSS);
    expect(metrics.counts).toContainEqual({ name: "gateway.failover_withheld", tags: { from: MAIN, to: CROSS, class: "slow" } });
  });

  /** The Anthropic-wire error event inside a 200 stream, as the gateway sends it after opening the stream. */
  const streamError = (type: string) =>
    new Response(`event: error\ndata: ${JSON.stringify({ type: "error", error: { type, message: "upstream stream error" } })}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });

  test("a typed timeout_error in the stream is slowness: never another family", async () => {
    const asked = gateway(() => streamError("timeout_error"));
    const metrics = recorder();
    await expect(call([CROSS], metrics)).rejects.toThrow();
    expect(asked).not.toContain(CROSS);
    expect(metrics.counts).toContainEqual({ name: "gateway.failover_withheld", tags: { from: MAIN, to: CROSS, class: "slow" } });
  });

  test("a generic api_error mid-stream never switches family: it fails visibly, after the same family is tried", async () => {
    const asked = gateway(() => streamError("api_error"));
    const { result, switches } = await call([CROSS, SAME]);
    expect(result.model).toBe(SAME);
    expect(switches.map((s) => s.to)).toEqual([SAME]);
    expect(asked).not.toContain(CROSS);
    gateway(() => streamError("api_error"));
    await expect(call([CROSS])).rejects.toThrow();
  });

  test("an overloaded_error in the stream, after retries, is an outage: the other family answers", async () => {
    const asked = gateway(() => streamError("overloaded_error"));
    const { result } = await call([CROSS]);
    expect(result.model).toBe(CROSS);
    expect(asked.filter((m) => m === MAIN).length).toBe(3);
  });

  test("a model the gateway does not serve (404 model_not_found) switches at once, without retries", async () => {
    const asked = gateway(() => new Response(JSON.stringify({ error: { type: "not_found_error", code: "model_not_found", message: "no such model" } }), { status: 404 }));
    const { result, switches } = await call([CROSS]);
    expect(result.model).toBe(CROSS);
    expect(switches).toEqual([expect.objectContaining({ from: MAIN, to: CROSS, code: "http_404" })]);
    expect(asked.filter((m) => m === MAIN).length).toBe(1);
  });

  test("a 404 that is not about the model stays terminal", async () => {
    const asked = gateway(() => new Response(JSON.stringify({ error: { type: "not_found_error", message: "no route" } }), { status: 404 }));
    await expect(call([CROSS, SAME])).rejects.toThrow();
    expect(asked).toEqual([MAIN]);
  });

  test("a gateway 504 timeout_error (a non-streamed upstream timeout) is slowness: never another family", async () => {
    const asked = gateway(() => new Response(JSON.stringify({ type: "error", error: { type: "timeout_error", message: "Upstream anthropic timed out after 120s" } }), { status: 504 }));
    await expect(call([CROSS])).rejects.toThrow();
    expect(asked).not.toContain(CROSS);
  });

  test("a gateway 502 api_error on the request, after retries, is an outage: the other family answers", async () => {
    gateway(() => new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "upstream 500" } }), { status: 502 }));
    expect((await call([CROSS])).result.model).toBe(CROSS);
  });

  test("the client owns every switch: the request never hands the gateway a fallback list", async () => {
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      bodies.push(body);
      return body.model === MAIN ? new Response("{}", { status: 504 }) : new Response(sse(body.model as string), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    await call([SAME, CROSS]);
    expect(bodies.length).toBeGreaterThan(1);
    for (const b of bodies) expect(Object.keys(b).filter((k) => /fallback/i.test(k))).toEqual([]);
  });

  test("throttling (429 after retries) is not an outage either", async () => {
    const asked = gateway(() => new Response(JSON.stringify({ error: { type: "rate_limit_error", message: "slow down" } }), { status: 429 }));
    await expect(call([CROSS])).rejects.toThrow();
    expect(asked).not.toContain(CROSS);
  });

  test("a slow main model may still fall to the same family, past the other family's rung", async () => {
    const asked = gateway(() => new Response("{}", { status: 408 }));
    const { result, switches } = await call([CROSS, SAME]);
    expect(result.model).toBe(SAME);
    expect(switches.map((s) => s.to)).toEqual([SAME]);
    expect(asked).not.toContain(CROSS);
  });

  test("after an outage, a same-family rung that is refused by policy hands over to the other family", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      const model = JSON.parse(init.body as string).model as string;
      asked.push(model);
      if (model === MAIN) return new Response("{}", { status: 500 });
      if (model === SAME) return new Response(JSON.stringify({ error: { type: "permission_error", code: "model_access_denied", model: SAME, message: "no" } }), { status: 403 });
      return new Response(sse(model), { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const { result, switches } = await call([SAME, CROSS]);
    expect(result.model).toBe(CROSS);
    expect(switches.map((s) => [s.to, s.code])).toEqual([
      [SAME, "http_5xx"],
      [CROSS, "model_refused"],
    ]);
  });
});

describe("AgentSession: one record per switch, and one when the main model answers again", () => {
  let root: string;
  let cwd: string;
  beforeEach(async () => {
    root = join(tmpdir(), `yodex-visible-fallback-${crypto.randomUUID()}`);
    cwd = join(root, "work");
    await mkdir(cwd, { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** A model client whose calls are answered, in order, by the models listed (the main model, or a fallback with its
   *  switch announced first, as the gateway client does). */
  function answeredBy(...models: string[]): ModelClient {
    let i = 0;
    return {
      async *stream(req): AsyncGenerator<ModelSwitch, ModelResult, void> {
        const model = models[i++] ?? req.model;
        const base: ModelResult = { model, message: { role: "assistant", content: [{ type: "text", text: "done" }] }, usage: { input_tokens: 8, output_tokens: 4 }, stopReason: "end_turn" };
        if (model === req.model) return base;
        yield { type: "model_switch", from: req.model, to: model, code: "http_5xx", reason: "gateway 503" };
        return { ...base, fallback: { from: req.model, code: "http_5xx", reason: "gateway 503" } };
      },
    };
  }
  const session = (store: LocalStore, model: ModelClient, metrics?: Metrics, main = MAIN) =>
    new AgentSession({ agentId: "ag1", sessionId: "s1", workspace: "w", cwd, model: main, modelFallbacks: [CROSS], systemPrompt: "t", tools: defaultRegistry(), store, model_client: model, canUseTool: createPolicy({ mode: "autopilot" }), ...(metrics ? { metrics } : {}) });
  async function switchesOf(s: AgentSession): Promise<ModelFallbackEvent[]> {
    const out: ModelFallbackEvent[] = [];
    for await (const e of s.run({ text: "go" })) if ((e as EngineEvent).type === "model_fallback") out.push(e as ModelFallbackEvent);
    return out;
  }

  test("an outage across runs: said when it starts, not again while the same fallback answers, and once when the main model is back", async () => {
    const store = new LocalStore(root);
    const metrics = recorder();
    const s = session(store, answeredBy(CROSS, CROSS, MAIN, MAIN), metrics);
    const first = await switchesOf(s);
    expect(first).toEqual([expect.objectContaining({ from: MAIN, to: CROSS, code: "http_5xx", family: "cross" })]);
    expect(first[0]!.restored).toBeUndefined();
    expect(await switchesOf(s)).toEqual([]); // the same fallback still answering: no second record
    const back = await switchesOf(s);
    expect(back).toEqual([expect.objectContaining({ from: CROSS, to: MAIN, code: "restored", family: "cross", restored: true, reason: "" })]);
    expect(await switchesOf(s)).toEqual([]);
    // the transcript holds the two records, and each call served by the fallback is still counted
    const kept = (await store.conversation.read("s1")).map((e) => e.payload).filter((p) => p.type === "model_fallback");
    expect(kept.map((p) => (p as ModelFallbackEvent).code)).toEqual(["http_5xx", "restored"]);
    expect(metrics.counts.filter((c) => c.name === "agent.model_fallbacks")).toHaveLength(2);
    expect(metrics.counts.filter((c) => c.name === "agent.model_restored")).toEqual([{ name: "agent.model_restored", tags: { model: MAIN } }]);
    // the events channel carries the stable fields
    const events = (await store.logs.read("s1", "events")).filter((r) => r.kind === "model.fallback");
    expect(events.map((r) => [r.direction, r.from, r.to, r.family])).toEqual([
      ["away", MAIN, CROSS, "cross"],
      ["back", CROSS, MAIN, "cross"],
    ]);
  });

  test("a session continued by another process reads the switch back from its transcript", async () => {
    const store = new LocalStore(root);
    expect(await switchesOf(session(store, answeredBy(CROSS)))).toHaveLength(1);
    expect(await switchesOf(session(store, answeredBy(CROSS)))).toEqual([]);
    expect(await switchesOf(session(store, answeredBy(MAIN)))).toEqual([expect.objectContaining({ restored: true, from: CROSS, to: MAIN })]);
    expect(servingFromHistory(await store.conversation.read("s1")).size).toBe(0);
  });

  test("a same-family fallback is recorded as same; a later switch to another family is its own record", async () => {
    const store = new LocalStore(root);
    const s = session(store, answeredBy(SAME, CROSS, SAME));
    expect(await switchesOf(s)).toEqual([expect.objectContaining({ to: SAME, family: "same" })]);
    expect(await switchesOf(s)).toEqual([expect.objectContaining({ to: CROSS, family: "cross" })]);
    // back to the main model's family, though not the main model: said as another family than the one answering
    expect(await switchesOf(s)).toEqual([expect.objectContaining({ from: MAIN, to: SAME, family: "cross" })]);
  });

  test("from one fallback to another of the same other family is still said as another family's", async () => {
    const store = new LocalStore(root);
    const s = session(store, answeredBy(CROSS, "gpt-6.1-sol"));
    expect(await switchesOf(s)).toEqual([expect.objectContaining({ to: CROSS, family: "cross" })]);
    expect(await switchesOf(s)).toEqual([expect.objectContaining({ from: MAIN, to: "gpt-6.1-sol", family: "cross" })]);
  });

  test("the read-back belongs to the model asked for: another main model after a reload says no return it did not make", async () => {
    const store = new LocalStore(root);
    expect(await switchesOf(session(store, answeredBy(CROSS)))).toHaveLength(1);
    // the person picks Sonnet; it answers: nothing was serving for it
    expect(await switchesOf(session(store, answeredBy("claude-sonnet-5-5"), undefined, "claude-sonnet-5-5"))).toEqual([]);
    // back on Opus, in a new process: still on the fallback, so no second record; then its return
    expect(await switchesOf(session(store, answeredBy(CROSS)))).toEqual([]);
    expect(await switchesOf(session(store, answeredBy(MAIN)))).toEqual([expect.objectContaining({ restored: true, to: MAIN })]);
    const history = servingFromHistory([
      { uuid: "1", parentUuid: null, ts: "t", payload: { type: "model_fallback", from: MAIN, to: CROSS, reason: "", code: "http_5xx", family: "cross", ts: "t" } },
      { uuid: "2", parentUuid: "1", ts: "t", payload: { type: "model_fallback", from: "claude-haiku-5-5", to: "gemini-3.5-flash", reason: "", code: "gateway_swap", family: "cross", ts: "t" } },
      { uuid: "3", parentUuid: "2", ts: "t", payload: { type: "model_fallback", from: "x", to: "y", reason: "", code: "http_5xx", family: "cross", childSessionId: "c1", ts: "t" } },
    ]);
    expect([...history]).toEqual([
      [MAIN, CROSS],
      ["claude-haiku-5-5", "gemini-3.5-flash"],
    ]);
  });

  test("an unreadable transcript costs only the once-per-switch memory, never the call", async () => {
    const store = new LocalStore(root);
    const read = store.conversation.read.bind(store.conversation);
    let failed = 0;
    // only the switch state's read-back fails; the run's own reads go through
    store.conversation.read = async (id: string) => {
      if (new Error().stack?.includes("servingFor")) {
        failed++;
        throw new Error("disk");
      }
      return read(id);
    };
    const s = session(store, answeredBy(MAIN));
    const out: string[] = [];
    for await (const e of s.run({ text: "go" })) out.push((e as EngineEvent).type);
    expect(failed).toBe(1);
    expect(out).toContain("assistant");
  });

  test("no fallback, no record: the main model answering a fresh session says nothing", async () => {
    const store = new LocalStore(root);
    expect(await switchesOf(session(store, answeredBy(MAIN, MAIN)))).toEqual([]);
  });
});

describe("a sub-agent's switch to another family is recorded in the parent", () => {
  const child = (family: "cross" | "same", over: Partial<ModelFallbackEvent> = {}): ModelFallbackEvent => ({ type: "model_fallback", uuid: "child-uuid", from: MAIN, to: family === "cross" ? CROSS : SAME, reason: "gateway 503", code: "http_5xx", family, ts: "t", ...over });
  async function runChildren(parent: string, ...events: ModelFallbackEvent[][]): Promise<unknown[]> {
    const emitted: unknown[] = [];
    let n = 0;
    const tool = createTaskTool(async (args) => {
      const id = `c${++n}`;
      args.onSessionId?.(id);
      for (const e of events[n - 1] ?? []) args.onEvent?.(e);
      return { text: "ok", sessionId: id };
    });
    for (let i = 0; i < events.length; i++) await tool.call({ description: "probe", prompt: "go" }, { cwd: "/", sessionId: parent, toolUseId: `tu${i}`, emit: (e) => void emitted.push(e) });
    return emitted;
  }
  const records = (emitted: unknown[]) => emitted.filter((e) => (e as { type: string }).type === "model_fallback") as ModelFallbackEvent[];

  test("the Agent tool raises it as a parent record naming the child; the child's view still gets every event", async () => {
    const emitted = await runChildren("parent-a", [child("cross"), child("same")]);
    expect(records(emitted)).toEqual([{ type: "model_fallback", from: MAIN, to: CROSS, reason: "gateway 503", code: "http_5xx", family: "cross", ts: "t", childSessionId: "c1" }]);
    const forwarded = emitted.filter((e) => (e as { type: string }).type === "subagent_event").map((e) => (e as { event: ModelFallbackEvent }).event.to);
    expect(forwarded).toEqual([CROSS, SAME]);
  });

  test("the Agent tool keeps no memory of what the parent said: every child's switch is raised, the parent's record decides", async () => {
    const back = child("cross", { from: CROSS, to: MAIN, code: "restored", reason: "", restored: true });
    const emitted = await runChildren("parent-b", [child("cross")], [child("cross")], [back]);
    expect(records(emitted).map((r) => [r.childSessionId, r.restored ?? false])).toEqual([
      ["c1", false],
      ["c2", false],
      ["c3", true],
    ]);
  });

  test("children caught by one outage leave one record in the parent, and one return; a rewind past them says them again", async () => {
    const root = join(tmpdir(), `yodex-visible-fallback-once-${crypto.randomUUID()}`);
    await mkdir(root, { recursive: true });
    try {
      const store = new LocalStore(root);
      const bus = new SessionEventBus(store);
      const sw = (c: string, over: Partial<ModelFallbackEvent> = {}): ModelFallbackEvent => ({ type: "model_fallback", from: MAIN, to: CROSS, reason: "", code: "http_5xx", family: "cross", childSessionId: c, ts: "t", ...over });
      const ret = (c: string) => sw(c, { from: CROSS, to: MAIN, code: "restored", restored: true });
      const said = async () => effectiveEntries(await store.conversation.read("p1")).map((e) => e.payload as ModelFallbackEvent).map((p) => [p.childSessionId, p.restored ?? false]);
      // a return never said before its switch is not news either
      for (const e of [ret("c0"), sw("c1"), sw("c2"), ret("c3"), ret("c4")]) bus.emit("p1", e);
      await bus.settled();
      expect(await said()).toEqual([
        ["c1", false],
        ["c3", true],
      ]);
      bus.emit("p1", sw("c5"));
      bus.emit("p1", sw("c6"));
      await bus.settled();
      expect(await said()).toEqual([
        ["c1", false],
        ["c3", true],
        ["c5", false],
      ]);
      // the person rewinds to before the switch: the record no longer says it, so the next child's switch is said
      const kept = (await store.conversation.read("p1"))[1]!.uuid;
      await store.conversation.append("p1", { type: "rewind", toUuid: kept, turn: 1, ts: "t" }, await store.conversation.head("p1"));
      bus.emit("p1", sw("c7"));
      await bus.settled();
      expect(await said()).toEqual([
        ["c1", false],
        ["c3", true],
        ["c7", false],
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("raised while the parent is idle (a background child), it is persisted at the head of the parent's transcript", async () => {
    const root = join(tmpdir(), `yodex-visible-fallback-bus-${crypto.randomUUID()}`);
    await mkdir(root, { recursive: true });
    try {
      const store = new LocalStore(root);
      const bus = new SessionEventBus(store);
      bus.emit("p1", { type: "model_fallback", from: MAIN, to: CROSS, reason: "", code: "http_5xx", family: "cross", childSessionId: "c1", ts: "t" });
      await bus.settled();
      expect((await store.conversation.read("p1")).map((e) => e.payload)).toEqual([expect.objectContaining({ type: "model_fallback", childSessionId: "c1", to: CROSS })]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

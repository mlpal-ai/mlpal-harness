import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { EngineEvent, SubagentEvent, SubagentStreamEvent } from "@mlpal/harness-protocol";
import { SessionEventBus, type SideEvent, SideQueue } from "../src/events/session-bus";
import { GatewayError, type ModelClient, type ModelRequest, type ModelResult } from "../src/gateway/client";
import { AgentSession } from "../src/loop/agent";
import { effectiveEntries, loadMessages } from "../src/loop/messages";
import { FunctionHook, HookEngine } from "../src/hooks/engine";
import { createPolicy } from "../src/permission/engine";
import { LocalStore } from "../src/store/local";
import { BackgroundAgents } from "../src/subagent/background";
import { createTaskTool, type SubagentRun } from "../src/subagent/task";
import { ToolRegistry } from "../src/tools/registry";
import { defineTool } from "../src/tools/types";
import { z } from "zod";

let root: string;
beforeEach(async () => {
  root = join(tmpdir(), `yodex-subev-${crypto.randomUUID().slice(0, 8)}`);
  await mkdir(root, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

class ScriptedModel implements ModelClient {
  private i = 0;
  constructor(private readonly scripts: ModelResult[]) {}
  async *stream(_req: ModelRequest): AsyncGenerator<never, ModelResult, void> {
    const r = this.scripts[this.i++];
    if (!r) throw new GatewayError("script exhausted", 500);
    return r;
  }
}
const agentCall = (input: Record<string, unknown>, id = "tu_agent_1"): ModelResult => ({
  model: "test",
  message: { role: "assistant", content: [{ type: "tool_use", id, name: "Agent", input }] },
  usage: { input_tokens: 10, output_tokens: 5 },
  stopReason: "tool_use",
});
const textDone = (text: string): ModelResult => ({ model: "test", message: { role: "assistant", content: [{ type: "text", text }] }, usage: { input_tokens: 10, output_tokens: 5 }, stopReason: "end_turn" });

/** A runner like the host's: mints a child id, reports it, streams two child events, returns. */
function fakeRunner(opts: { childId: string; hold?: Promise<void>; events?: EngineEvent[] }): { run: SubagentRun; seen: Parameters<SubagentRun>[0][] } {
  const seen: Parameters<SubagentRun>[0][] = [];
  const run: SubagentRun = async (args, signal) => {
    seen.push(args);
    queueMicrotask(() => args.onSessionId?.(opts.childId));
    await Promise.resolve();
    for (const ev of opts.events ?? [{ type: "text_delta", text: "child says hi" }]) args.onEvent?.(ev);
    args.onProgress?.("turn 1 · Read");
    args.onUsage?.(3, "child-model");
    if (opts.hold) {
      await Promise.race([opts.hold, new Promise<void>((_, rej) => signal?.addEventListener("abort", () => rej(new Error("aborted"))))]);
    }
    return { text: "child result", sessionId: opts.childId };
  };
  return { run, seen };
}

function session(store: LocalStore, model: ModelClient, tools: ToolRegistry, extra: Partial<ConstructorParameters<typeof AgentSession>[0]> = {}): AgentSession {
  return new AgentSession({
    agentId: "a",
    sessionId: "parent",
    workspace: "w",
    cwd: root,
    model: "test",
    systemPrompt: "t",
    tools,
    store,
    model_client: model,
    canUseTool: createPolicy({ mode: "autopilot" }),
    ...extra,
  });
}

async function collect(s: AgentSession, text = "go"): Promise<EngineEvent[]> {
  const out: EngineEvent[] = [];
  for await (const e of s.run({ text })) out.push(e);
  return out;
}

describe("sub-agent events on the parent stream", () => {
  test("foreground: start, forwarded child events, progress and end, in order, nested under the Agent tool_use", async () => {
    const store = new LocalStore(root);
    const bg = new BackgroundAgents(0);
    const { run, seen } = fakeRunner({ childId: "child-1" });
    const tools = new ToolRegistry();
    tools.register(createTaskTool(run, [], bg));
    const events = await collect(session(store, new ScriptedModel([agentCall({ description: "fg child", prompt: "do it" }), textDone("done")]), tools));

    const sub = events.filter((e): e is SubagentEvent => e.type === "subagent");
    const forwarded = events.filter((e): e is SubagentStreamEvent => e.type === "subagent_event");
    expect(sub.map((e) => e.kind)).toEqual(["start", "progress", "end"]);
    expect(sub[0]).toMatchObject({ toolUseId: "tu_agent_1", childSessionId: "child-1", description: "fg child", background: false });
    expect(sub[1]).toMatchObject({ status: "turn 1 · Read" });
    expect(sub[2]).toMatchObject({ outcome: "success", model: "child-model" });
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({ childSessionId: "child-1", event: { type: "text_delta", text: "child says hi" } });
    // The runner was told which step spawned it.
    expect(seen[0]?.callerToolUseId).toBe("tu_agent_1");
    // Order on the stream: the lifecycle precedes the Agent tool_result.
    const idx = (p: (e: EngineEvent) => boolean) => events.findIndex(p);
    expect(idx((e) => e.type === "subagent" && e.kind === "start")).toBeLessThan(idx((e) => e.type === "tool_result"));
    expect(idx((e) => e.type === "subagent" && e.kind === "end")).toBeLessThan(idx((e) => e.type === "tool_result"));
    // start and end carry uuids and are persisted; progress is not.
    expect(sub[0]!.uuid).toBeString();
    expect(sub[2]!.uuid).toBeString();
    expect(sub[1]!.uuid).toBeUndefined();
    const persisted = (await store.conversation.read("parent")).map((e) => e.payload).filter((p) => p.type === "subagent") as SubagentEvent[];
    expect(persisted.map((p) => p.kind)).toEqual(["start", "end"]);
    // Replay for the model skips them entirely.
    const msgs = await loadMessages(store, "parent");
    expect(JSON.stringify(msgs)).not.toContain("subagent");
    expect(msgs.filter((m) => m.role === "assistant")).toHaveLength(2);
  });

  test("background: start during the run; end after the run lands in the transcript through the bus and reaches an idle listener", async () => {
    const store = new LocalStore(root);
    const bus = new SessionEventBus(store);
    const bg = new BackgroundAgents(0);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const { run } = fakeRunner({ childId: "child-bg", hold });
    const tools = new ToolRegistry();
    tools.register(createTaskTool(run, [], bg));
    const idle: Array<{ sessionId: string; e: SideEvent }> = [];
    bus.onIdle((sessionId, e) => idle.push({ sessionId, e }));

    const events = await collect(session(store, new ScriptedModel([agentCall({ description: "bg child", prompt: "later", run_in_background: true }), textDone("started")]), tools, { events: bus }));
    const during = events.filter((e): e is SubagentEvent => e.type === "subagent");
    expect(during.map((e) => e.kind)).toEqual(["start", "progress"]);
    expect(during[0]).toMatchObject({ background: true, childSessionId: "child-bg" });
    expect(idle).toHaveLength(0);

    release();
    await Bun.sleep(10);
    await bus.settled();
    const ends = idle.filter((i) => i.e.type === "subagent" && i.e.kind === "end");
    expect(ends).toHaveLength(1);
    expect(ends[0]!.sessionId).toBe("parent");
    expect(ends[0]!.e).toMatchObject({ outcome: "success", childSessionId: "child-bg" });
    expect((ends[0]!.e as SubagentEvent).uuid).toBeString();
    // Persisted at the conversation head, with the record's head moved along.
    const entries = await store.conversation.read("parent");
    const last = entries[entries.length - 1]!;
    expect(last.payload).toMatchObject({ type: "subagent", kind: "end" });
    expect((await store.registry.getSession("parent"))?.head).toBe(last.uuid);
  });

  test("background: child events raised while the parent's run finishes are not lost; they reach the idle listener in order (E1-2)", async () => {
    const store = new LocalStore(root);
    const bus = new SessionEventBus(store);
    const bg = new BackgroundAgents(0);
    // Hold the parent's `result` append until the child has spoken: the child's first events land
    // after the run's last flush, the window a real serve hits when the parent finishes first.
    let finishing!: () => void;
    const parentFinishing = new Promise<void>((r) => (finishing = r));
    let spoke!: () => void;
    const childSpoke = new Promise<void>((r) => (spoke = r));
    const append = store.conversation.append.bind(store.conversation);
    store.conversation.append = async (sid, payload, parent) => {
      if (sid === "parent" && payload.type === "result") {
        finishing();
        await childSpoke;
      }
      return append(sid, payload, parent);
    };
    const first: EngineEvent[] = [
      { type: "system", subtype: "init", sessionId: "child-late", agentId: "a", model: "test", cwd: root, ts: "t" },
      { type: "user", message: { role: "user", content: "later" }, author: { type: "human" }, ts: "t" },
    ];
    const run: SubagentRun = async (args) => {
      queueMicrotask(() => args.onSessionId?.("child-late"));
      await parentFinishing;
      for (const ev of first) args.onEvent?.(ev);
      spoke();
      return { text: "child result", sessionId: "child-late" };
    };
    const tools = new ToolRegistry();
    tools.register(createTaskTool(run, [], bg));
    const idle: Array<SideEvent> = [];
    bus.onIdle((_sid, e) => idle.push(e));

    const events = await collect(session(store, new ScriptedModel([agentCall({ description: "bg child", prompt: "later", run_in_background: true }), textDone("started")]), tools, { events: bus }));
    expect(events.some((e) => e.type === "subagent_event")).toBe(false);
    await Bun.sleep(10);
    await bus.settled();
    const forwarded = idle.filter((e): e is SubagentStreamEvent => e.type === "subagent_event");
    expect(forwarded.map((e) => [e.childSessionId, e.event.type])).toEqual([
      ["child-late", "system"],
      ["child-late", "user"],
    ]);
    expect(idle.filter((e) => e.type === "subagent").map((e) => (e as SubagentEvent).kind)).toEqual(["end"]);
  });

  test("a killed child ends with outcome cancelled, by session id", async () => {
    const store = new LocalStore(root);
    const bus = new SessionEventBus(store);
    const bg = new BackgroundAgents(0);
    const hold = new Promise<void>(() => {});
    const { run } = fakeRunner({ childId: "child-k", hold });
    const tools = new ToolRegistry();
    tools.register(createTaskTool(run, [], bg));
    const idle: SubagentEvent[] = [];
    bus.onIdle((_sid, e) => {
      if (e.type === "subagent") idle.push(e);
    });
    await collect(session(store, new ScriptedModel([agentCall({ description: "bg child", prompt: "forever", run_in_background: true }), textDone("started")]), tools, { events: bus }));
    expect(bg.bySession("child-k")?.status).toBe("running");
    expect(bg.killBySession("child-k")).toBe(true);
    await Bun.sleep(10);
    await bus.settled();
    expect(idle.map((e) => e.kind)).toEqual(["end"]);
    expect(idle[0]).toMatchObject({ outcome: "cancelled", childSessionId: "child-k" });
    expect(bg.killBySession("child-k")).toBe(false);
    expect(bg.killBySession("nope")).toBe(false);
  });

  test("the child's session record names its parent and the spawning step", async () => {
    const store = new LocalStore(root);
    const child = new AgentSession({
      agentId: "a",
      sessionId: "child-r",
      workspace: "w",
      cwd: root,
      model: "test",
      systemPrompt: "t",
      tools: new ToolRegistry(),
      store,
      model_client: new ScriptedModel([textDone("hi")]),
      canUseTool: createPolicy({ mode: "autopilot" }),
      parent: { sessionId: "parent", toolUseId: "tu_agent_1" },
    });
    await collect(child);
    expect((await store.registry.getSession("child-r"))?.parent).toEqual({ sessionId: "parent", toolUseId: "tu_agent_1" });
  });

  test("without a bus, in-run side events still stream; nothing is emitted without an emit seam", async () => {
    const store = new LocalStore(root);
    const bg = new BackgroundAgents(0);
    const { run } = fakeRunner({ childId: "child-nb" });
    const tools = new ToolRegistry();
    tools.register(createTaskTool(run, [], bg));
    const events = await collect(session(store, new ScriptedModel([agentCall({ description: "fg", prompt: "p" }), textDone("done")]), tools));
    expect(events.filter((e) => e.type === "subagent").map((e) => (e as SubagentEvent).kind)).toEqual(["start", "progress", "end"]);
    // The tool called directly (no stream): no emit, no throw.
    const tool = createTaskTool(run, [], bg);
    const r = await tool.call({ description: "d", prompt: "p" }, { cwd: root });
    expect(String(r.content)).toContain("child result");
  });
});

const WEB = { type: "agent" as const, id: "web", displayName: "web" };
const userText = (e: EngineEvent): string => (e.type === "user" ? (typeof e.message.content === "string" ? e.message.content : JSON.stringify(e.message.content)) : "");

describe("messaging a running sub-agent", () => {
  test("a child session drains its own mailbox after a tool round and at the finish boundary; each message is a sender-authored turn on the parent's stream and in the child's history", async () => {
    const store = new LocalStore(root);
    const bg = new BackgroundAgents(0);
    const childId = "child-mail";
    const post = (text: string) => store.mailbox.post(childId, { type: "peer_message", from: WEB, toSession: childId, text });
    // The child's one tool: while it works, a message lands in the child's mailbox.
    const childTools = new ToolRegistry();
    childTools.register(
      defineTool({
        name: "Work",
        description: "test tool",
        readOnly: true,
        schema: z.object({}),
        call: async () => {
          await post("mid-run note");
          return { content: "worked" };
        },
      }),
    );
    const seenByChild: string[] = [];
    let turn = 0;
    const childModel: ModelClient = {
      async *stream(req): AsyncGenerator<never, ModelResult, void> {
        seenByChild.push(JSON.stringify(req.messages));
        turn++;
        if (turn === 1) return { model: "test", message: { role: "assistant", content: [{ type: "tool_use", id: "tu_w", name: "Work", input: {} }] }, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "tool_use" };
        // The child is about to finish: a second message arrives during this model call.
        if (turn === 2) await post("late note");
        return textDone(`child turn ${turn}`);
      },
    };
    const run: SubagentRun = async (args, signal) => {
      queueMicrotask(() => args.onSessionId?.(childId));
      const child = new AgentSession({ agentId: "a", sessionId: childId, workspace: "w", cwd: root, model: "test", systemPrompt: "t", tools: childTools, store, model_client: childModel, canUseTool: createPolicy({ mode: "autopilot" }), ...(signal ? { signal } : {}) });
      let text = "";
      for await (const ev of child.run({ text: args.prompt })) {
        args.onEvent?.(ev);
        if (ev.type === "assistant") text = JSON.stringify(ev.message.content);
      }
      return { text, sessionId: childId };
    };
    const tools = new ToolRegistry();
    tools.register(createTaskTool(run, [], bg));
    const events = await collect(session(store, new ScriptedModel([agentCall({ description: "fg child", prompt: "work" }), textDone("parent done")]), tools));

    const forwarded = events.filter((e): e is SubagentStreamEvent => e.type === "subagent_event" && e.childSessionId === childId).map((e) => e.event);
    const fromWeb = forwarded.filter((e) => e.type === "user" && e.author.type === "agent" && e.author.id === "web");
    expect(fromWeb.map(userText)).toEqual(["mid-run note", "late note"]);
    expect(fromWeb.every((e) => typeof (e as { uuid?: string }).uuid === "string")).toBe(true);
    // The mid-run note reached the child's very next model call; the late one kept it going.
    expect(seenByChild[1]).toContain("mid-run note");
    expect(seenByChild[2]).toContain("late note");
    const persisted = (await store.conversation.read(childId)).map((e) => e.payload).filter((p) => p.type === "user" && p.author.type === "agent");
    expect(persisted.map((p) => userText(p as EngineEvent))).toEqual(["mid-run note", "late note"]);
    expect(await store.mailbox.drain(childId)).toEqual([]);
  });
});

describe("SideQueue.until", () => {
  test("yields events pushed while the work is pending, then the stragglers, then stops", async () => {
    const q = new SideQueue();
    let finish!: () => void;
    const work = new Promise<void>((r) => (finish = r));
    const seen: string[] = [];
    const ev = (status: string): SubagentEvent => ({ type: "subagent", kind: "progress", toolUseId: "t", childSessionId: "c", description: "d", background: false, status, ts: "" });
    const consumer = (async () => {
      for await (const e of q.until(work)) seen.push((e as SubagentEvent).status!);
    })();
    await Bun.sleep(1);
    q.push(ev("one"));
    await Bun.sleep(1);
    q.push(ev("two"));
    finish();
    q.push(ev("three"));
    await consumer;
    expect(seen).toEqual(["one", "two", "three"]);
  });

  test("a rejected work promise ends the iteration without throwing", async () => {
    const q = new SideQueue();
    const work = Promise.reject(new Error("tool failed"));
    work.catch(() => undefined);
    const seen: unknown[] = [];
    for await (const e of q.until(work)) seen.push(e);
    expect(seen).toEqual([]);
  });
});

describe("mail that lands after a sub-agent's last mailbox read", () => {
  test("goes to the delegating session's mailbox, marked, instead of waiting in a mailbox nobody reads again", async () => {
    const store = new LocalStore(root);
    // A Stop hook fires after the finish-boundary mailbox drain: a message posted from it lands in
    // exactly the window a server's `send` can hit while the loop shuts down.
    const hooks = new HookEngine();
    hooks.register(
      new FunctionHook("late-mail", ["Stop"], async () => {
        await store.mailbox.post("child-late", { type: "peer_message", from: { type: "agent", id: "web", displayName: "web" }, toSession: "child-late", text: "one more thing" });
        return {};
      }),
    );
    const child = new AgentSession({
      agentId: "a",
      sessionId: "child-late",
      workspace: "w",
      cwd: root,
      model: "test",
      systemPrompt: "t",
      tools: new ToolRegistry(),
      store,
      model_client: new ScriptedModel([textDone("done")]),
      canUseTool: createPolicy({ mode: "autopilot" }),
      parent: { sessionId: "parent-of-late", toolUseId: "tu_1" },
      hooks,
    });
    await collect(child);
    expect(await store.mailbox.drain("child-late")).toEqual([]);
    const forwarded = await store.mailbox.drain("parent-of-late");
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({ toSession: "parent-of-late", from: { id: "web" } });
    expect(forwarded[0]!.text).toBe("[sent to sub-agent child-la after it finished] one more thing");
  });

  test("a top-level session keeps its late mail in its own mailbox for the next run", async () => {
    const store = new LocalStore(root);
    const hooks = new HookEngine();
    hooks.register(
      new FunctionHook("late-mail", ["Stop"], async () => {
        await store.mailbox.post("top-late", { type: "peer_message", from: { type: "agent", id: "web", displayName: "web" }, toSession: "top-late", text: "later" });
        return {};
      }),
    );
    const top = new AgentSession({ agentId: "a", sessionId: "top-late", workspace: "w", cwd: root, model: "test", systemPrompt: "t", tools: new ToolRegistry(), store, model_client: new ScriptedModel([textDone("done")]), canUseTool: createPolicy({ mode: "autopilot" }), hooks });
    await collect(top);
    expect((await store.mailbox.drain("top-late")).map((m) => m.text)).toEqual(["later"]);
  });
});

describe("a sub-agent's switch to another family, in a run", () => {
  const cross: EngineEvent = { type: "model_fallback", from: "claude-opus-5-5", to: "gpt-6.2-sol", reason: "gateway 503", code: "http_5xx", family: "cross", ts: "t" };
  const recorded = async (store: LocalStore) =>
    effectiveEntries(await store.conversation.read("parent"))
      .map((e) => e.payload)
      .filter((p) => p.type === "model_fallback" && p.childSessionId).length;

  test("two children caught by one outage leave one record; after a rewind past it the next child's switch is recorded again", async () => {
    const store = new LocalStore(root);
    const tools = new ToolRegistry();
    tools.register(createTaskTool(fakeRunner({ childId: "child-1", events: [cross] }).run, [], new BackgroundAgents(0)));
    const first = await collect(session(store, new ScriptedModel([agentCall({ description: "a", prompt: "a" }, "tu1"), agentCall({ description: "b", prompt: "b" }, "tu2"), textDone("done")]), tools));
    expect(first.filter((e) => e.type === "model_fallback")).toEqual([expect.objectContaining({ childSessionId: "child-1", to: "gpt-6.2-sol", uuid: expect.any(String) })]);
    expect(await recorded(store)).toBe(1);
    // a second turn while the record still says it: nothing new
    await collect(session(store, new ScriptedModel([agentCall({ description: "c", prompt: "c" }, "tu3"), textDone("done")]), tools));
    expect(await recorded(store)).toBe(1);

    await store.conversation.append("parent", { type: "rewind", toUuid: null, turn: 1, ts: "t" }, await store.conversation.head("parent"));
    const again = await collect(session(store, new ScriptedModel([agentCall({ description: "d", prompt: "d" }, "tu4"), textDone("done")]), tools));
    expect(again.filter((e) => e.type === "model_fallback")).toHaveLength(1);
    expect(await recorded(store)).toBe(1);
  });
});


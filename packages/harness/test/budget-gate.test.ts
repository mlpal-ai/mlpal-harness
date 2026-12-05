/**
 * Protocol 0.37.0 (briefs.ts): the loop asks the host's budget gate before each model call and ends the turn there,
 * as `budget_paused` with the host's reason, when the gate says so. The host keeps the budget; these tests pin only
 * where the loop stops and what it writes.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineEvent, ResultEvent } from "@mlpal/harness-protocol";
import { z } from "zod";
import { GatewayError, type ModelClient, type ModelRequest, type ModelResult } from "../src/gateway/client";
import { AgentSession, type AgentConfig } from "../src/loop/agent";
import { effectiveEntries } from "../src/loop/messages";
import { LocalStore } from "../src/store/local";
import { ToolRegistry } from "../src/tools/registry";
import { defineTool } from "../src/tools/types";

class ScriptedModel implements ModelClient {
  private i = 0;
  readonly seen: ModelRequest[] = [];
  constructor(private readonly scripts: ModelResult[]) {}
  async *stream(req: ModelRequest): AsyncGenerator<never, ModelResult, void> {
    this.seen.push(req);
    const r = this.scripts[this.i++];
    if (!r) throw new GatewayError("script exhausted", 500);
    return r;
  }
}

const toolCall = (id: string): ModelResult => ({
  model: "test",
  message: { role: "assistant", content: [{ type: "tool_use", id, name: "Count", input: {} }] },
  usage: { input_tokens: 10, output_tokens: 5 },
  stopReason: "tool_use",
});
const textDone = (text: string): ModelResult => ({
  model: "test",
  message: { role: "assistant", content: [{ type: "text", text }] },
  usage: { input_tokens: 8, output_tokens: 4 },
  stopReason: "end_turn",
});

let root: string;
beforeEach(() => {
  root = join(tmpdir(), `harness-budget-gate-${crypto.randomUUID()}`);
  mkdirSync(join(root, "work"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function session(model: ModelClient, extra: Partial<AgentConfig>): { s: AgentSession; store: LocalStore; ran: () => number } {
  let runs = 0;
  const registry = new ToolRegistry();
  registry.register(defineTool({ name: "Count", description: "count", readOnly: true, schema: z.object({}), call: async () => ({ content: `run ${++runs}` }) }) as never);
  const store = new LocalStore(join(root, "store"));
  const s = new AgentSession({
    agentId: "ag1",
    sessionId: "s1",
    workspace: "w",
    cwd: join(root, "work"),
    model: "test",
    systemPrompt: "test",
    tools: registry,
    store,
    model_client: model,
    canUseTool: () => ({ behavior: "allow" }),
    ...extra,
  });
  return { s, store, ran: () => runs };
}

async function drain(gen: AsyncGenerator<EngineEvent, unknown, void>): Promise<EngineEvent[]> {
  const events: EngineEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

test("the gate is asked before every model call, and a pass lets each call go", async () => {
  const model = new ScriptedModel([toolCall("t1"), toolCall("t2"), textDone("done")]);
  let asked = 0;
  const { s } = session(model, { budgetGate: async () => (asked++, null) });
  const events = await drain(s.run({ text: "go" }));
  expect(asked).toBe(3);
  expect(model.seen.length).toBe(3);
  expect((events.at(-1) as ResultEvent).subtype).toBe("success");
});

test("a reason ends the turn before the call: budget_paused with the reason, persisted, the work before it kept", async () => {
  const model = new ScriptedModel([toolCall("t1"), toolCall("t2"), textDone("never")]);
  let asked = 0;
  const { s, store, ran } = session(model, { budgetGate: async () => (++asked >= 3 ? { reason: "Budget reached: 2 turns of 2 turns" } : null) });
  const events = await drain(s.run({ text: "go" }));
  const result = events.at(-1) as ResultEvent;
  expect(result.subtype).toBe("budget_paused");
  expect(result.reason).toBe("Budget reached: 2 turns of 2 turns");
  expect(result.numTurns).toBe(2);
  // Never a call past the limit: the third model call was not made, and both tool steps before it ran.
  expect(model.seen.length).toBe(2);
  expect(ran()).toBe(2);
  const entries = effectiveEntries(await store.conversation.read("s1"));
  const last = entries.at(-1)!.payload as ResultEvent;
  expect(last).toMatchObject({ type: "result", subtype: "budget_paused", reason: "Budget reached: 2 turns of 2 turns" });
  expect((await store.registry.getSession("s1"))?.status).toBe("idle");
});

test("a gate that pauses at once makes no call at all", async () => {
  const model = new ScriptedModel([textDone("never")]);
  const { s } = session(model, { budgetGate: async () => ({ reason: "Budget reached: $10.00 of $10.00" }) });
  const events = await drain(s.run({ text: "go" }));
  expect(model.seen.length).toBe(0);
  expect((events.at(-1) as ResultEvent).subtype).toBe("budget_paused");
});

test("a gate that throws is the turn's error, never a silent call", async () => {
  const model = new ScriptedModel([textDone("never")]);
  const { s } = session(model, { budgetGate: async () => Promise.reject(new Error("ledger unreadable")) });
  await expect(drain(s.run({ text: "go" }))).rejects.toThrow("ledger unreadable");
  expect(model.seen.length).toBe(0);
});

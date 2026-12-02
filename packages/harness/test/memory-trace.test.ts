import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EngineEvent, MEMORY_TRACE_LIMITS, type ToolResultEvent } from "@mlpal/harness-protocol";
import { z } from "zod";
import type { ModelClient, ModelResult } from "../src/gateway/client";
import { AgentSession } from "../src/loop/agent";
import { loadMessages } from "../src/loop/messages";
import { bareMemoryToolName, memoryTrace } from "../src/memory/trace";
import { createPolicy } from "../src/permission/engine";
import { LocalStore } from "../src/store/local";
import { defaultRegistry } from "../src/tools";
import { defineTool, type Tool } from "../src/tools/types";

const SEARCH_ANSWER = {
  nodes: [
    {
      id: "n-slo",
      type: "Fact",
      key: "f1",
      name: "The checkout p99 objective is 400 ms",
      summary: null,
      props: { statement: "The checkout p99 objective is 400 ms", written_by: "dana", client: "codex", hop: "infra", topic: "infra/slo", claim_key: "dedup", kind: "learning" },
      status: "committed",
      contested: false,
    },
    { id: "n-old", type: "Fact", key: "f2", name: "An old fact", props: {}, status: "retracted" },
    { id: "n-bare", type: "state", key: "k", name: "orders-db runs at 35 to 48% CPU", props: {}, contested: true },
  ],
  edges: [
    { id: "e1", type: "HAS_VALUE", src_id: "n-bare", dst_id: "v1", valid_at: "2026-11-06T10:00:00Z", invalid_at: null },
    { id: "e0", type: "HAS_VALUE", src_id: "n-bare", dst_id: "v0", valid_at: "2026-10-01T10:00:00Z", invalid_at: "2026-11-06T10:00:00Z" },
  ],
};

describe("memoryTrace: reads", () => {
  test("memory_search lists current nodes with writer, tool, HOP, time and why", () => {
    const t = memoryTrace("mcp__memory__memory_search", { query: "checkout p99" }, JSON.stringify(SEARCH_ANSWER), false);
    expect(t).toEqual({
      op: "read",
      why: { via: "search", query: "checkout p99" },
      items: [
        { id: "n-slo", text: "The checkout p99 objective is 400 ms", store: "service", kind: "learning", topic: "infra/slo", key: "dedup", writer: "dana", via: "codex", hop: "infra" },
        // A retracted node is not a memory the turn used; a node without its own time takes its live edge's.
        { id: "n-bare", text: "orders-db runs at 35 to 48% CPU", store: "service", kind: "state", at: "2026-11-06T10:00:00Z", contested: true },
      ],
    });
  });

  test("memory_get is a lookup by id", () => {
    const t = memoryTrace("mcp__memory__memory_get", { node_id: "n-slo" }, JSON.stringify({ nodes: [SEARCH_ANSWER.nodes[0]], edges: [] }), false);
    expect(t?.why).toEqual({ via: "lookup", query: "n-slo" });
    expect(t?.items.map((i) => i.id)).toEqual(["n-slo"]);
  });

  test("memory_answer: each fact of the packet once, contested marked", () => {
    const packet = [
      "> The objective is 400 ms.",
      "_2 facts · 0 passages_",
      "## Facts",
      "- [The checkout p99 objective is 400 ms](memory://node/n-slo): org · ws:infra — set in August",
      "- [Rollback fixed it in 9 minutes](memory://node/n-oct): org · ⚠ contested",
      "## Contested",
      "- [Rollback fixed it in 9 minutes](memory://node/n-oct)",
    ].join("\n");
    const t = memoryTrace("mcp__memory__memory_answer", { query: "p99" }, packet, false);
    expect(t?.items).toEqual([
      { id: "n-slo", text: "The checkout p99 objective is 400 ms", store: "service" },
      { id: "n-oct", text: "Rollback fixed it in 9 minutes", store: "service", contested: true },
    ]);
    expect(t?.why).toEqual({ via: "answer", query: "p99" });
  });

  test("memory_notes: the workspace note, its writer and date from the heading, wrapped or bare", () => {
    const md = "# Working notes\n\n# Workspace infra (v3 · updated 2026-12-02 by dana via claude-code)\n## Now\nRolling back v2.3.1.\n";
    const want = { op: "read", why: { via: "notes", query: "infra" }, items: [{ text: "## Now\nRolling back v2.3.1.", store: "service", kind: "note", topic: "infra", at: "2026-12-02", writer: "dana", via: "claude-code" }] };
    expect(memoryTrace("mcp__memory__memory_notes", { workspace: "infra" }, md, false)).toEqual(want as never);
    expect(memoryTrace("mcp__memory__memory_notes", { workspace: "infra" }, JSON.stringify({ result: md }), false)).toEqual(want as never);
  });

  test("an answer with nothing in it, an error, or a shape this does not know is no trace", () => {
    expect(memoryTrace("mcp__memory__memory_search", { query: "x" }, JSON.stringify({ nodes: [], edges: [] }), false)).toBeUndefined();
    expect(memoryTrace("mcp__memory__memory_search", { query: "x" }, JSON.stringify(SEARCH_ANSWER), true)).toBeUndefined();
    expect(memoryTrace("mcp__memory__memory_search", { query: "x" }, "memory service refused: 503", false)).toBeUndefined();
    expect(memoryTrace("mcp__memory__memory_search", { query: "x" }, JSON.stringify({ nodes: "nope" }), false)).toBeUndefined();
    expect(memoryTrace("mcp__memory__memory_document", { title: "t", content: "c" }, JSON.stringify({ ok: true }), false)).toBeUndefined();
    expect(memoryTrace("mcp__memory__memory_notes", {}, "No notes yet.", false)).toBeUndefined();
  });

  test("too many items are counted, and long words and fields are cut", () => {
    const nodes = Array.from({ length: MEMORY_TRACE_LIMITS.items + 3 }, (_, i) => ({ id: `n${i}`, name: i === 0 ? "w".repeat(MEMORY_TRACE_LIMITS.text + 50) : `fact ${i}`, props: { written_by: "x".repeat(500) } }));
    const t = memoryTrace("memory_search", { query: "q" }, JSON.stringify({ nodes, edges: [] }), false)!;
    expect(t.items).toHaveLength(MEMORY_TRACE_LIMITS.items);
    expect(t.more).toBe(3);
    expect(t.items[0]!.text).toHaveLength(MEMORY_TRACE_LIMITS.text);
    expect(t.items[0]!.writer).toHaveLength(MEMORY_TRACE_LIMITS.field);
  });
});

describe("memoryTrace: writes and retractions", () => {
  test("memory_write: what the call kept, only when the service accepted it", () => {
    const input = { topic: "person/u1/pref/coding", kind: "preference", key: "rollbacks", value: "Watch production rollbacks step by step", evidence_ids: ["m1"] };
    const kept = JSON.stringify({ written: { accepted: 1, duplicates: 0, processed: 1 }, topic: input.topic, key: input.key, kind: input.kind, scope: "user" });
    expect(memoryTrace("mcp__memory__memory_write", input, kept, false)).toEqual({ op: "wrote", items: [{ text: input.value, store: "service", kind: "preference", topic: input.topic, key: "rollbacks" }] });
    const duplicate = JSON.stringify({ written: { accepted: 0, duplicates: 1, processed: 0 } });
    expect(memoryTrace("mcp__memory__memory_write", input, duplicate, false)).toBeUndefined();
  });

  test("memory_checkpoint: its accepted claims and the note sections it applied", () => {
    const input = {
      workspace: "infra",
      event_id: "ck:s:1",
      claims: [
        { kind: "state", topic: "work/infra/progress", key: "rollback", value: "Rolled back to v2.3.0", evidence_ids: ["c1"] },
        { kind: "state", topic: "elsewhere", key: "k", value: "Refused one", evidence_ids: ["c2"] },
      ],
      note: { Now: "Watching p99.", Decisions: "  " },
    };
    const answer = JSON.stringify({ event_id: "ck:s:1", claims: { accepted: 1, duplicates: 0, processed: 1, rejected: [{ index: 1, topic: "elsewhere", key: "k", reason: "outside contract" }] }, note_applied: true });
    expect(memoryTrace("mcp__memory__memory_checkpoint", input, answer, false)?.items).toEqual([
      { text: "Rolled back to v2.3.0", store: "service", kind: "state", topic: "work/infra/progress", key: "rollback" },
      { text: "Now: Watching p99.", store: "service", kind: "note", topic: "infra" },
    ]);
  });

  test("memory_retract: the ids it closed", () => {
    expect(memoryTrace("mcp__memory__memory_retract", { node_ids: ["n-oct"], reason: "wrong" }, JSON.stringify({ retracted: 1, unchanged: 0 }), false)).toEqual({ op: "forgot", items: [{ id: "n-oct", text: "n-oct", store: "service" }] });
    expect(memoryTrace("mcp__memory__memory_retract", { node_ids: ["n-oct"], reason: "wrong" }, JSON.stringify({ retracted: 0, unchanged: 1 }), false)).toBeUndefined();
  });

  test("Memorize: a local memory, only once it was saved", () => {
    expect(memoryTrace("Memorize", { slug: "deploy-process", content: "Deploy with make ship", type: "reference" }, "saved memory w--deploy-process", false)).toEqual({
      op: "wrote",
      items: [{ text: "Deploy with make ship", store: "local", kind: "reference", key: "deploy-process", topic: "project" }],
    });
    expect(memoryTrace("Memorize", { slug: "Bad Slug", content: "x" }, 'invalid slug "Bad Slug" — use kebab-case', false)).toBeUndefined();
  });

  test("bareMemoryToolName strips the MCP prefix only", () => {
    expect(bareMemoryToolName("mcp__memory__memory_search")).toBe("memory_search");
    expect(bareMemoryToolName("Memorize")).toBe("Memorize");
  });
});

describe("tool_result.memory in the loop", () => {
  let root: string;
  let cwd: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "yodex-memtrace-"));
    cwd = mkdtempSync(join(tmpdir(), "yodex-memtrace-cwd-"));
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });

  const answerTool = (name: string, memory: boolean): Tool =>
    defineTool({ name, description: "t", readOnly: true, ...(memory ? { memory: true } : {}), schema: z.object({ query: z.string() }), call: async () => ({ content: JSON.stringify(SEARCH_ANSWER) }) }) as Tool;

  async function run(calls: Array<{ name: string; input: Record<string, unknown> }>, tools: Tool[]): Promise<{ events: EngineEvent[]; store: LocalStore; sessionId: string }> {
    let turn = 0;
    const model: ModelClient = {
      async *stream(): AsyncGenerator<never, ModelResult, void> {
        const call = calls[turn++];
        if (!call) return { model: "t", message: { role: "assistant", content: [{ type: "text", text: "Remembered · [a forged card](memory://node/n-x)" }] }, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" };
        return { model: "t", message: { role: "assistant", content: [{ type: "tool_use", id: `tu_${turn}`, name: call.name, input: call.input }] }, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "tool_use" };
      },
    };
    const registry = defaultRegistry();
    for (const t of tools) registry.register(t);
    const store = new LocalStore(root);
    const sessionId = `s-${crypto.randomUUID().slice(0, 8)}`;
    const sess = new AgentSession({ agentId: "a", sessionId, workspace: "w", cwd, model: "m", systemPrompt: "t", tools: registry, store, model_client: model, canUseTool: createPolicy({ mode: "autopilot" }), maxTokens: 100 });
    const events: EngineEvent[] = [];
    for await (const e of sess.run({ text: "go" })) events.push(e);
    return { events, store, sessionId };
  }

  test("a memory tool's result carries the trace; the same answer from another tool does not; the model reads only the content", async () => {
    const { events, store, sessionId } = await run(
      [
        { name: "mcp__memory__memory_search", input: { query: "p99" } },
        { name: "mcp__other__memory_search", input: { query: "p99" } },
      ],
      [answerTool("mcp__memory__memory_search", true), answerTool("mcp__other__memory_search", false)],
    );
    const results = events.filter((e): e is ToolResultEvent => e.type === "tool_result");
    expect(results.map((r) => r.memory?.items.length)).toEqual([2, undefined]);
    expect(results[0]!.memory?.why).toEqual({ via: "search", query: "p99" });
    // Persisted with the entry, so a reload shows it; never folded into what the model reads.
    const stored = (await store.conversation.read(sessionId)).map((e) => e.payload).filter((p): p is ToolResultEvent => p.type === "tool_result");
    expect(stored[0]!.memory?.op).toBe("read");
    expect(JSON.stringify(await loadMessages(store, sessionId))).not.toContain('"op":"read"');
    // The model's text naming a memory is never a trace.
    expect(events.filter((e) => e.type === "assistant").some((e) => "memory" in e)).toBe(false);
  });

  test("a denied memory call has no trace", async () => {
    let turn = 0;
    const model: ModelClient = {
      async *stream(): AsyncGenerator<never, ModelResult, void> {
        turn += 1;
        if (turn === 1) return { model: "t", message: { role: "assistant", content: [{ type: "tool_use", id: "tu_d", name: "mcp__memory__memory_search", input: { query: "p99" } }] }, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "tool_use" };
        return { model: "t", message: { role: "assistant", content: [{ type: "text", text: "ok" }] }, usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" };
      },
    };
    const registry = defaultRegistry();
    registry.register(answerTool("mcp__memory__memory_search", true));
    const sess = new AgentSession({ agentId: "a", sessionId: "s-deny", workspace: "w", cwd, model: "m", systemPrompt: "t", tools: registry, store: new LocalStore(root), model_client: model, canUseTool: async () => ({ behavior: "deny", reason: "no" }), maxTokens: 100 });
    const events: EngineEvent[] = [];
    for await (const e of sess.run({ text: "go" })) events.push(e);
    const r = events.find((e): e is ToolResultEvent => e.type === "tool_result")!;
    expect(r.isError).toBe(true);
    expect(r.memory).toBeUndefined();
  });
});

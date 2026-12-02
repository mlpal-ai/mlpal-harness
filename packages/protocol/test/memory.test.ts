import { describe, expect, test } from "bun:test";
import {
  type ClientMessage,
  isMemoryMessage,
  MEMORY_TRACE_LIMITS,
  type MemoryCorrection,
  type ServerCapability,
  type ServerMessage,
  type ToolResultEvent,
} from "../src/index";

describe("W2-K memory you can see and correct (additive)", () => {
  test("a tool_result may carry what a memory call read; the capabilities are named", () => {
    const caps: ServerCapability[] = ["memory_trace", "memory_correct"];
    const r: ToolResultEvent = {
      type: "tool_result",
      toolUseId: "tu1",
      toolName: "mcp__memory__memory_search",
      content: "{}",
      memory: { op: "read", why: { via: "search", query: "p99" }, items: [{ id: "n1", text: "The p99 objective is 400 ms", store: "service", writer: "dana", at: "2026-08-12" }] },
      isError: false,
      ts: "t",
    };
    expect([caps.length, r.memory?.items[0]?.store, MEMORY_TRACE_LIMITS.items]).toEqual([2, "service", 20]);
  });

  test("memory_correct and memory_corrections join the client and server unions", () => {
    const correct: ClientMessage = { type: "memory_correct", requestId: "r1", sessionId: "s1", toolUseId: "tu1", op: "replace", target: { id: "n1", text: "old" }, text: "new" };
    const list: ClientMessage = { type: "memory_corrections", requestId: "r2", sessionId: "s1" };
    const correction: MemoryCorrection = { toolUseId: "tu1", op: "forget", target: { id: "n1", text: "old" }, outcome: "done", at: "t" };
    const answer: ServerMessage = { type: "memory_corrected", requestId: "r1", sessionId: "s1", correction };
    const listed: ServerMessage = { type: "memory_corrections", requestId: "r2", sessionId: "s1", corrections: [correction] };
    expect([isMemoryMessage(correct), isMemoryMessage(list), isMemoryMessage({ type: "run" }), answer.type, listed.type]).toEqual([true, true, false, "memory_corrected", "memory_corrections"]);
  });
});

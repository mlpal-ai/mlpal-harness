/**
 * U3: every ask says why it was asked (`AskWhy`: the cascade layer, its mode and rule, in plain words), the reason
 * reaches the host's answerer and a park, and a person's answer is recorded on the call's tool_result
 * (`answered`: who, when, how far), so a client can show the outcome after a reload. A judge's allow records none.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EngineEvent, HUMAN, type ToolResultEvent } from "@mlpal/harness-protocol";
import { z } from "zod";
import { GatewayError, type ModelClient, type ModelResult } from "../src/gateway/client";
import { FunctionHook, HookEngine } from "../src/hooks/engine";
import { AgentSession, type AgentConfig, type AskContext, heldCall } from "../src/loop/agent";
import { effectiveEntries } from "../src/loop/messages";
import { modeWhy, reviewedWhy } from "../src/permission/ask-why";
import { createPolicy, defaultForMode, type PermissionRequest } from "../src/permission/engine";
import { LocalStore } from "../src/store/local";
import { ToolRegistry } from "../src/tools/registry";
import { defineTool } from "../src/tools/types";

const req = (toolName: string, input: Record<string, unknown>, o: Partial<PermissionRequest> = {}): PermissionRequest => ({ toolName, input, readOnly: false, isEdit: false, principal: HUMAN, ...o });

describe("the policy says why it asks, for every ask kind", () => {
  test("mode: manual and cruise name themselves and say what they ask before", async () => {
    expect(await createPolicy({ mode: "manual" })(req("Bash", { command: "npm run build" }))).toMatchObject({ behavior: "ask", why: { cause: "mode", mode: "manual", text: expect.stringContaining("Manual mode") } });
    expect(await createPolicy({ mode: "cruise" })(req("WebFetch", { url: "https://example.com" }))).toMatchObject({ behavior: "ask", why: { cause: "mode", mode: "cruise", text: expect.stringContaining("Cruise mode") } });
    expect(defaultForMode("manual", req("Bash", { command: "make" }))).toMatchObject({ why: { cause: "mode", mode: "manual" } });
  });

  test("a mode's ask a quick review would not clear says the review runs most commands, and why it held this one", () => {
    const concern = reviewedWhy(modeWhy("cruise"), "deny", "removes a bucket outside the workspace");
    expect(concern).toEqual({
      cause: "mode",
      mode: "cruise",
      judge: "removes a bucket outside the workspace",
      text: "Cruise mode runs reads and file edits on its own, and other commands after a quick review; the review has a concern about this one, so you decide.",
    });
    expect(reviewedWhy(modeWhy("cruise"), "unsure", "judge timed out after 8s").text).toEndWith("; the review did not clear this one, so you decide.");
    expect(reviewedWhy(modeWhy("autopilot"), "unsure", "applies infrastructure").text).toStartWith("Autopilot runs on its own. With no sandbox on this computer, a quick review checks");
    // Without a review the mode's own sentence stands: cruise asks before every command that could change something.
    expect(modeWhy("cruise").text).toContain("asks before commands that could change something");
  });

  test("always_ask: the tool's own reason is the detail, in any mode that asks", async () => {
    const ask = req("GenerateImage", { prompt: "a fox" }, { alwaysAsk: "GenerateImage: 2 images" });
    for (const mode of ["manual", "cruise", "autopilot"] as const) {
      expect(await createPolicy({ mode })(ask)).toMatchObject({ behavior: "ask", reason: "GenerateImage: 2 images", why: { cause: "always_ask", mode, detail: "GenerateImage: 2 images" } });
    }
    expect(defaultForMode("cruise", ask)).toMatchObject({ why: { cause: "always_ask", mode: "cruise" } });
  });

  test("protected_reach: a command that could reach the keys says so, over the mode's own ask", async () => {
    const d = await createPolicy({ mode: "cruise" })(req("Bash", { command: "cat ~/.YOD*/x" }));
    if (d.behavior !== "ask") throw new Error(`expected an ask, got ${d.behavior}`);
    expect(d.why).toMatchObject({ cause: "protected_reach", mode: "cruise" });
    expect(d.why?.detail).toContain("could reach the person's keys");
    expect(d.why?.detail).toBe(d.reason!);
  });

  test("unchecked_rule: names the deny rule it could not check", async () => {
    const d = await createPolicy({ mode: "autopilot", deny: ["Write(/etc/**)"] })(req("Bash", { command: "echo a > $f" }));
    expect(d).toMatchObject({ behavior: "ask", why: { cause: "unchecked_rule", mode: "autopilot", rule: "Write(/etc/**)", detail: expect.stringContaining('cannot check rule "Write(/etc/**)"') } });
  });

  test("safety: the envelope's code and detail", async () => {
    const policy = createPolicy({ mode: "cruise", safety: () => ({ outcome: "park", reason: "needs_approval", detail: "deletes 3 buckets" }) });
    expect(await policy(req("Bash", { command: "tf apply" }))).toMatchObject({ behavior: "ask", safetyReason: "needs_approval", why: { cause: "safety", mode: "cruise", safetyReason: "needs_approval", detail: "deletes 3 buckets" } });
  });

  test("an allow and a deny carry no why", async () => {
    expect(await createPolicy({ mode: "autopilot" })(req("Bash", { command: "make" }))).toEqual({ behavior: "allow" });
    const denied = await createPolicy({ mode: "recon" })(req("Bash", { command: "make" }));
    expect(denied.behavior).toBe("deny");
    expect("why" in denied).toBe(false);
  });
});

class ScriptedModel implements ModelClient {
  private i = 0;
  constructor(private readonly scripts: ModelResult[]) {}
  async *stream(): AsyncGenerator<never, ModelResult, void> {
    const r = this.scripts[this.i++];
    if (!r) throw new GatewayError("script exhausted", 500);
    return r;
  }
}
const call = (id: string, name: string, input: Record<string, unknown>): ModelResult => ({
  model: "test",
  message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
  usage: { input_tokens: 10, output_tokens: 5 },
  stopReason: "tool_use",
});
const done = (text: string): ModelResult => ({ model: "test", message: { role: "assistant", content: [{ type: "text", text }] }, usage: { input_tokens: 8, output_tokens: 4 }, stopReason: "end_turn" });

let root: string;
beforeEach(() => {
  root = join(tmpdir(), `yodex-ask-why-${crypto.randomUUID()}`);
  mkdirSync(join(root, "work"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function registry() {
  const runs: unknown[] = [];
  const r = new ToolRegistry();
  r.register(
    defineTool({
      name: "Probe",
      description: "Probe",
      readOnly: false,
      executes: true,
      schema: z.object({ command: z.string().optional() }),
      call: async (input) => {
        runs.push(input);
        return { content: "ran" };
      },
    }) as never,
  );
  return { r, runs };
}

function session(store: LocalStore, model: ModelClient, tools: ToolRegistry, extra: Partial<AgentConfig> = {}) {
  return new AgentSession({
    agentId: "ag1",
    sessionId: "s1",
    workspace: "w",
    cwd: join(root, "work"),
    model: "test",
    systemPrompt: "test",
    tools,
    store,
    model_client: model,
    canUseTool: createPolicy({ mode: "manual" }),
    ...extra,
  });
}

async function drain(gen: AsyncGenerator<EngineEvent, unknown, void>): Promise<EngineEvent[]> {
  const events: EngineEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}
const result = (events: EngineEvent[]) => events.find((e): e is ToolResultEvent => e.type === "tool_result");

describe("the loop carries why to the answerer and records the person's answer", () => {
  test("the answerer is told why; an allow by a person is recorded with who, when and how far", async () => {
    const store = new LocalStore(join(root, "store"));
    const { r, runs } = registry();
    const seen: AskContext[] = [];
    const before = Date.now();
    const events = await drain(
      session(store, new ScriptedModel([call("tu1", "Probe", { command: "x" }), done("ok")]), r, {
        onAsk: async (_req, ask) => {
          seen.push(ask);
          return { behavior: "allow", answer: { by: "person", scope: "session", principal: "user-1" } };
        },
      }).run({ text: "probe" }),
    );
    expect(seen[0]?.why).toMatchObject({ cause: "mode", mode: "manual" });
    expect(runs).toHaveLength(1);
    const answered = result(events)?.answered;
    expect(answered).toMatchObject({ decision: "allow", by: "person", scope: "session", principal: "user-1", why: { cause: "mode", mode: "manual" } });
    expect(Date.parse(answered!.at)).toBeGreaterThanOrEqual(before - 1000);
    // persisted: a reload reads the same record
    const stored = effectiveEntries(await store.conversation.read("s1")).map((e) => e.payload).find((p): p is ToolResultEvent => p.type === "tool_result");
    expect(stored?.answered).toEqual(answered);
  });

  test("a person's denial keeps the reason they wrote, and only that", async () => {
    const store = new LocalStore(join(root, "store"));
    const { r, runs } = registry();
    const events = await drain(
      session(store, new ScriptedModel([call("tu1", "Probe", {}), call("tu2", "Probe", {}), done("ok")]), r, {
        onAsk: async (_req, ask) =>
          ask.toolUseId === "tu1" ? { behavior: "deny", reason: "not on prod", answer: { by: "person", scope: "once", reason: "not on prod" } } : { behavior: "deny", reason: "denied by user", answer: { by: "person", scope: "once" } },
      }).run({ text: "probe" }),
    );
    const results = events.filter((e): e is ToolResultEvent => e.type === "tool_result");
    expect(runs).toEqual([]);
    expect(results[0]?.answered).toMatchObject({ decision: "deny", by: "person", reason: "not on prod" });
    expect(results[1]?.answered?.decision).toBe("deny");
    expect(results[1]?.answered && "reason" in results[1].answered).toBe(false);
  });

  test("a judge's allow, a hook's answer and a policy allow record no answer", async () => {
    const store = new LocalStore(join(root, "store"));
    const { r } = registry();
    const judged = await drain(session(store, new ScriptedModel([call("tu1", "Probe", {}), done("ok")]), r, { onAsk: async () => ({ behavior: "allow", judge: { reason: "harmless" } }) }).run({ text: "a" }));
    expect(result(judged)?.answered).toBeUndefined();
    expect(result(judged)?.judged).toEqual({ verdict: "allow", reason: "harmless" });
    const hooks = new HookEngine();
    hooks.register(new FunctionHook("h", ["PermissionRequest"], () => ({ decision: "allow" })));
    const store2 = new LocalStore(join(root, "store2"));
    const hooked = await drain(session(store2, new ScriptedModel([call("tu1", "Probe", {}), done("ok")]), r, { hooks, onAsk: async () => ({ behavior: "allow", answer: { by: "person", scope: "once" } }) }).run({ text: "a" }));
    expect(result(hooked)?.answered).toBeUndefined();
  });

  test("no_verdict: a policy check that could not decide is why, over the mode", async () => {
    const store = new LocalStore(join(root, "store"));
    const { r } = registry();
    const hooks = new HookEngine();
    hooks.register(new FunctionHook("p", ["PreToolUse"], () => ({ noVerdict: { hook: "cfg:PreToolUse#1", reason: "unsure" }, reason: "the check was unsure" })));
    const seen: AskContext[] = [];
    await drain(
      session(store, new ScriptedModel([call("tu1", "Probe", {}), done("ok")]), r, {
        hooks,
        onAsk: async (_req, ask) => {
          seen.push(ask);
          return { behavior: "deny", reason: "no", answer: { by: "person", scope: "once" } };
        },
      }).run({ text: "a" }),
    );
    expect(seen[0]?.why).toMatchObject({ cause: "no_verdict", hook: "cfg:PreToolUse#1", mode: "manual", detail: "the check was unsure" });
  });

  test("a park keeps why on its pendingApproval, and the approval records the person who answered it", async () => {
    const store = new LocalStore(join(root, "store"));
    const { r, runs } = registry();
    const parked = await drain(session(store, new ScriptedModel([call("tu1", "Probe", { command: "x" })]), r, { parkHeadless: "every_ask" }).run({ text: "a" }));
    const end = parked.at(-1);
    expect(end).toMatchObject({ type: "result", subtype: "needs_approval", pendingApproval: { reason: "approval_required", why: { cause: "mode", mode: "manual" } } });
    const parkId = heldCall(effectiveEntries(await store.conversation.read("s1")))!.parkId;
    const events = await drain(session(store, new ScriptedModel([done("ok")]), r).approve({ decision: "allow", parkId, principal: "user-1" }));
    expect(runs).toHaveLength(1);
    expect(result(events)?.answered).toMatchObject({ decision: "allow", by: "person", scope: "once", principal: "user-1", why: { cause: "mode", mode: "manual" } });
  });

  test("a denied park records the person's reason", async () => {
    const store = new LocalStore(join(root, "store"));
    const { r } = registry();
    await drain(session(store, new ScriptedModel([call("tu1", "Probe", {})]), r, { parkHeadless: "every_ask" }).run({ text: "a" }));
    const parkId = heldCall(effectiveEntries(await store.conversation.read("s1")))!.parkId;
    const events = await drain(session(store, new ScriptedModel([done("ok")]), r).approve({ decision: "deny", reason: "wrong host", parkId }));
    expect(result(events)?.answered).toMatchObject({ decision: "deny", by: "person", reason: "wrong host" });
  });
});

/**
 * 0.37.0: acceptance criteria in the engine. The Criteria tool checks every call whole against the session's record
 * (met only with evidence found in the session, not met only with a note, waiving only the person's, the caps), writes
 * the state on the step, draws it for a client that names the kind and gives any other display client its text. The
 * loop records a person's criteria and waivers on their turn, puts them in the model's context, offers the tool only on
 * a session with criteria, counts them on the session's record, and names the criterion an ask serves.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ConversationEntry, type CriteriaDisplay, type DisplayCaps, type EngineEvent, type SDKMessage, type TextDisplay, type ToolResultEvent, type UserEvent, HUMAN } from "@mlpal/harness-protocol";
import { z } from "zod";
import { createCriteriaTool, CRITERIA_TOOL } from "../src/criteria";
import { resolveDisplay } from "../src/display";
import { GatewayError, type ModelClient, type ModelResult } from "../src/gateway/client";
import { AgentSession, type AgentConfig, type AskContext } from "../src/loop/agent";
import { effectiveEntries, loadMessages } from "../src/loop/messages";
import { silentLogger } from "../src/obs/logger";
import { MemoryMetrics } from "../src/obs/metrics";
import { createPolicy } from "../src/permission/engine";
import { LocalStore } from "../src/store/local";
import { ToolRegistry } from "../src/tools/registry";
import { defineTool } from "../src/tools/types";

const WEB: DisplayCaps = { v: 1, client: "web", levels: ["text", "block"], catalogs: ["harness.v1/1"], viewport: "desktop", theme: "light", locale: "en-US", timeZone: "UTC" };
const CRITERIA = [
  { id: "green", text: "The suite passes" },
  { id: "readme", text: "The README says how to run it" },
];

let n = 0;
const entry = (payload: Record<string, unknown>): ConversationEntry => ({ uuid: `e${++n}`, parentUuid: null, ts: "2026-12-05T10:00:00.000Z", payload: payload as unknown as SDKMessage });
const user = (over: Partial<UserEvent> = {}) => entry({ type: "user", message: { role: "user", content: "fix it" }, author: HUMAN, ts: "2026-12-05T10:00:00.000Z", ...over });
const uses = (...calls: Array<[string, string, Record<string, unknown>]>) => entry({ type: "assistant", message: { role: "assistant", content: calls.map(([id, name, input]) => ({ type: "tool_use", id, name, input })) }, usage: {}, stopReason: "tool_use", model: "m", ts: "x" });
const done = (id: string, name: string, isError = false, extra: Record<string, unknown> = {}) => entry({ type: "tool_result", toolUseId: id, toolName: name, content: "ok", isError, ts: "x", ...extra });

/** A session where the agent wrote README.md, ran the tests (one failed run, then a passing one), then calls Criteria. */
const SESSION = () => [
  user({ criteria: CRITERIA }),
  uses(["tu_w", "Write", { file_path: "/w/README.md", content: "..." }], ["tu_t1", "Bash", { command: "bun test --bail" }]),
  done("tu_w", "Write"),
  done("tu_t1", "Bash", true),
  uses(["tu_t2", "Bash", { command: "bun test" }]),
  done("tu_t2", "Bash"),
  uses(["tu_c", CRITERIA_TOOL, {}]),
];

function tool(opts: { entries?: ConversationEntry[]; caps?: DisplayCaps | null } = {}) {
  const entries = opts.entries ?? SESSION();
  const recorded: unknown[] = [];
  const metrics = new MemoryMetrics();
  const policy = opts.caps === null ? null : resolveDisplay(opts.caps ?? { ...WEB, kinds: ["chart", "criteria"] });
  const t = createCriteriaTool({ entries: async () => entries, policy, record: async (c) => void recorded.push(c), logger: silentLogger, metrics, now: () => "2026-12-05T10:05:00.000Z" });
  return { t, recorded, metrics, call: (input: unknown) => t.call(input as never, { cwd: "/w", toolUseId: "tu_c", runId: "r1" }) };
}
const text = (r: { content: unknown }) => r.content as string;

describe("the Criteria tool", () => {
  test("met with evidence found in the session: by the file a call wrote, by the command that ran; the state rides on the step", async () => {
    const { call, recorded } = tool();
    const r = await call({
      updates: [
        { id: "green", status: "met", evidence: [{ text: "bun test: 41 pass, 0 fail", ref: { command: "bun test" } }] },
        { id: "readme", status: "met", evidence: [{ text: "Usage section added", ref: { path: "README.md" } }] },
      ],
    });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toBe("Criteria: 2 of 2 met.");
    expect(r.meta?.criteria?.items).toEqual([
      { id: "green", text: "The suite passes", status: "met", by: "agent", at: "2026-12-05T10:05:00.000Z", evidence: [{ text: "bun test: 41 pass, 0 fail", ref: { tool_use_id: "tu_t2" }, verified: true }] },
      { id: "readme", text: "The README says how to run it", status: "met", by: "agent", at: "2026-12-05T10:05:00.000Z", evidence: [{ text: "Usage section added", ref: { tool_use_id: "tu_w", path: "README.md" }, verified: true }] },
    ]);
    expect(recorded).toEqual([{ total: 2, met: 2, not_met: 0, waived: 0 }]);
  });

  test("refuses met without evidence it can find: none, words only, a failed call, a made-up id; nothing changes", async () => {
    const { call, recorded } = tool();
    for (const evidence of [undefined, [{ text: "I checked", ref: {} }], [{ text: "first run", ref: { tool_use_id: "tu_t1" } }], [{ text: "x", ref: { tool_use_id: "toolu_made_up" } }], [{ text: "x", ref: { block_id: "never-shown" } }]]) {
      const r = await call({ updates: [{ id: "green", status: "met", ...(evidence ? { evidence } : {}) }] });
      expect([r.isError, text(r).split("\n")[0]]).toEqual([true, "Nothing changed. Fix this and call Criteria again:"]);
      expect(text(r)).toContain("met needs at least one piece of evidence found in this session");
      expect(r.meta).toBeUndefined();
    }
    expect(recorded).toEqual([]);
  });

  test("a call in the same message as Criteria proves nothing: it may not have finished", async () => {
    const entries = [...SESSION().slice(0, -1), uses(["tu_x", "Bash", { command: "make check" }], ["tu_c", CRITERIA_TOOL, {}]), done("tu_x", "Bash")];
    const r = await tool({ entries }).call({ updates: [{ id: "green", status: "met", evidence: [{ text: "make check", ref: { command: "make check" } }] }] });
    expect(r.isError).toBe(true);
  });

  test("only the person waives; a waived criterion is left alone; not_met needs a note; ids must be the session's", async () => {
    const waived = [...SESSION().slice(0, 1), user({ waived: [{ id: "readme", note: "Not for a hotfix" }] }), ...SESSION().slice(1)];
    const r = await tool({ entries: waived }).call({
      updates: [
        { id: "green", status: "waived" },
        { id: "readme", status: "not_met", note: "no time" },
        { id: "lint", status: "open" },
      ],
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("only the person waives a criterion");
    expect(text(r)).toContain("the person waived readme; leave it");
    expect(text(r)).toContain("lint is not a criterion of this session; they are green, readme");
    const noNote = await tool().call({ updates: [{ id: "green", status: "not_met" }] });
    expect(text(noNote)).toContain("not_met needs a note saying why");
    const ok = await tool().call({ updates: [{ id: "green", status: "not_met", note: "A flaky network test fails one run in five" }] });
    expect(ok.meta?.criteria?.items[0]).toMatchObject({ status: "not_met", note: "A flaky network test fails one run in five" });
  });

  test("caps: at most 8 pieces of evidence, 12 updates, one-line text of at most 200 characters", async () => {
    const ev = { text: "ok", ref: { command: "bun test" } };
    expect(text(await tool().call({ updates: [{ id: "green", status: "met", evidence: Array(9).fill(ev) }] }))).toContain("at most 8 pieces of evidence");
    expect(text(await tool().call({ updates: Array.from({ length: 13 }, () => ({ id: "green", status: "open" })) }))).toContain("at most 12 updates");
    expect(text(await tool().call({ updates: [{ id: "green", status: "met", evidence: [{ text: "x".repeat(201), ref: { command: "bun test" } }] }] }))).toContain("at most 200 characters");
    expect(text(await tool().call({ updates: [{ id: "green", status: "met", evidence: [{ text: "two\nlines", ref: { command: "bun test" } }] }] }))).toContain("one plain line");
    expect(text(await tool().call({}))).toContain("give updates or working_on");
  });

  test("a session with no criteria has nothing to report", async () => {
    const r = await tool({ entries: [user(), uses(["tu_c", CRITERIA_TOOL, {}])] }).call({ updates: [{ id: "green", status: "open" }] });
    expect([r.isError, text(r)]).toEqual([true, "This session has no acceptance criteria: there is nothing to report. Carry on with the task."]);
  });

  test("drawn as the criteria block for a client that names it; its text for another display client; nothing for no display", async () => {
    const update = { updates: [{ id: "green", status: "met", evidence: [{ text: "41 pass", ref: { command: "bun test" } }] }] };
    const block = (await tool().call(update)).meta?.display?.[0] as CriteriaDisplay;
    expect(block).toMatchObject({ block_id: "criteria", revision: 1, level: "block", kind: "criteria", title: "Done when", source: { by: "engine", tool_use_ids: ["tu_c"] }, status: "ok" });
    expect(block.spec.items.map((i) => i.status)).toEqual(["met", "open"]);
    expect(block.fallback.text).toStartWith("Done when: 1 of 2 met.");
    const textOnly = (await tool({ caps: WEB }).call(update)).meta?.display?.[0] as TextDisplay;
    expect(textOnly).toMatchObject({ block_id: "criteria", level: "text", status: "fallback_only" });
    expect(textOnly.fallback.text).toContain("- [x] The suite passes (met). Evidence: 41 pass.");
    const none = await tool({ caps: null }).call(update);
    expect([none.meta?.display, none.meta?.criteria?.items[0]?.status]).toEqual([undefined, "met"]);
  });

  test("the fallback is stored inert: what anyone wrote cannot open HTML or an image", async () => {
    const entries = [user({ criteria: [{ id: "x", text: "Renders <img src=x onerror=alert(1)> and ![a](b)" }] }), ...SESSION().slice(1)];
    const r = await tool({ entries }).call({ working_on: "x" });
    const fallback = (r.meta?.display?.[0] as CriteriaDisplay).fallback.text;
    expect(fallback).not.toContain("<img");
    expect(fallback).not.toContain("![");
  });

  test("working_on names what an ask serves; closing it clears it; it cannot name a met criterion", async () => {
    const { t, call } = tool();
    expect(await t.serving()).toBeUndefined();
    const r = await call({ working_on: "green" });
    expect(r.meta?.criteria?.working_on).toBe("green");
    expect(await t.serving()).toEqual({ id: "green", text: "The suite passes" });
    const closed = await call({ updates: [{ id: "green", status: "met", evidence: [{ text: "41 pass", ref: { command: "bun test" } }] }] });
    expect(closed.meta?.criteria?.working_on).toBeUndefined();
    const metEntries = [...SESSION().slice(0, -1), done("tu_prev", CRITERIA_TOOL, false, { criteria: closed.meta?.criteria }), uses(["tu_c", CRITERIA_TOOL, {}])];
    expect(text(await tool({ entries: metEntries }).call({ working_on: "green" }))).toContain("working_on: green is met");
  });
});

class ScriptedModel implements ModelClient {
  private i = 0;
  readonly seen: Array<{ system?: unknown; tools?: Array<{ name: string }>; messages?: unknown }> = [];
  constructor(private readonly scripts: ModelResult[]) {}
  async *stream(req: { system?: unknown; tools?: Array<{ name: string }>; messages?: unknown }): AsyncGenerator<never, ModelResult, void> {
    this.seen.push(structuredClone(req));
    const r = this.scripts[this.i++];
    if (!r) throw new GatewayError("script exhausted", 500);
    return r;
  }
}
const callOf = (id: string, name: string, input: Record<string, unknown>): ModelResult => ({ model: "test", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] }, usage: { input_tokens: 10, output_tokens: 5 }, stopReason: "tool_use" });
const reply = (t: string): ModelResult => ({ model: "test", message: { role: "assistant", content: [{ type: "text", text: t }] }, usage: { input_tokens: 8, output_tokens: 4 }, stopReason: "end_turn" });

let root: string;
beforeEach(() => {
  root = join(tmpdir(), `yodex-criteria-${crypto.randomUUID()}`);
  mkdirSync(join(root, "work"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function session(store: LocalStore, model: ModelClient, extra: Partial<AgentConfig> = {}) {
  const tools = new ToolRegistry();
  tools.register(defineTool({ name: "Probe", description: "Probe", readOnly: false, executes: true, schema: z.object({ command: z.string().optional() }), call: async () => ({ content: "ran" }) }) as never);
  return new AgentSession({ agentId: "ag1", sessionId: "s1", workspace: "w", cwd: join(root, "work"), model: "test", systemPrompt: "test", tools, store, model_client: model, canUseTool: createPolicy({ mode: "manual" }), ...extra });
}
async function drain(gen: AsyncGenerator<EngineEvent, unknown, void>): Promise<EngineEvent[]> {
  const events: EngineEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

describe("the loop with criteria", () => {
  test("a person's criteria are on their turn and in the model's context; the tool and its section only on a session with criteria; counts on the record", async () => {
    const store = new LocalStore(join(root, "store"));
    const model = new ScriptedModel([reply("ok")]);
    const events = await drain(session(store, model, { criteria: true }).run({ text: "fix the flaky test", criteria: CRITERIA }));
    expect(events.find((e): e is UserEvent => e.type === "user")?.criteria).toEqual(CRITERIA);
    expect(model.seen[0]?.tools?.map((t) => t.name)).toContain(CRITERIA_TOOL);
    expect(JSON.stringify(model.seen[0]?.system)).toContain("# Acceptance criteria");
    const messages = await loadMessages(store, "s1");
    expect(messages.at(0)?.content).toEqual([
      { type: "text", text: "fix the flaky test" },
      { type: "text", text: "<acceptance-criteria>\nAcceptance criteria (the person's; done when each is met):\n- [green] The suite passes\n- [readme] The README says how to run it\n</acceptance-criteria>" },
    ]);
    expect((await store.registry.getSession("s1"))?.criteria).toEqual({ total: 2, met: 0, not_met: 0, waived: 0 });

    const plain = new ScriptedModel([reply("ok")]);
    await drain(session(new LocalStore(join(root, "store2")), plain).run({ text: "hi" }));
    expect(plain.seen[0]?.tools?.map((t) => t.name) ?? []).not.toContain(CRITERIA_TOOL);
    expect(JSON.stringify(plain.seen[0]?.system)).not.toContain("# Acceptance criteria");
  });

  test("a waiver names a criterion of the session or is dropped; the record counts it; the model is told", async () => {
    const store = new LocalStore(join(root, "store"));
    await drain(session(store, new ScriptedModel([reply("ok")]), { criteria: true }).run({ text: "go", criteria: CRITERIA }));
    const metrics = new MemoryMetrics();
    const events = await drain(session(store, new ScriptedModel([reply("ok")]), { criteria: true, metrics }).run({ text: "Skip the README", waive: [{ id: "readme", note: "Hotfix" }, { id: "nope" }] }));
    expect(events.find((e): e is UserEvent => e.type === "user")?.waived).toEqual([{ id: "readme", note: "Hotfix" }]);
    expect((await store.registry.getSession("s1"))?.criteria).toEqual({ total: 2, met: 0, not_met: 0, waived: 1 });
    expect(JSON.stringify((await loadMessages(store, "s1")).at(-2)?.content)).toContain("The person waived these criteria (no longer required):\\n- [readme] Hotfix");
    expect(metrics.counters.get("criteria.waiver_dropped")).toBeDefined();
  });

  test("a Criteria call's state is written on its step whatever the client draws, and an ask names the criterion it serves", async () => {
    const store = new LocalStore(join(root, "store"));
    const seen: AskContext[] = [];
    const model = new ScriptedModel([callOf("tu1", CRITERIA_TOOL, { working_on: "green" }), callOf("tu2", "Probe", { command: "bun test" }), reply("ok")]);
    const events = await drain(
      session(store, model, { criteria: true, onAsk: async (_r, ask) => (seen.push(ask), { behavior: "allow" }) }).run({ text: "go", criteria: CRITERIA }),
    );
    const step = events.find((e): e is ToolResultEvent => e.type === "tool_result" && e.toolName === CRITERIA_TOOL);
    expect([step?.isError, step?.criteria?.working_on, step?.display]).toEqual([false, "green", undefined]);
    expect(seen[0]?.criterion).toEqual({ id: "green", text: "The suite passes" });
    const stored = effectiveEntries(await store.conversation.read("s1")).map((e) => e.payload).find((p): p is ToolResultEvent => p.type === "tool_result" && p.toolName === CRITERIA_TOOL);
    expect(stored?.criteria?.working_on).toBe("green");
  });
});

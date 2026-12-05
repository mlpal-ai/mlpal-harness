import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { checkHomeOverlay, defaultBlockSize, type HomeBlock, type HomeOverlay, PERSONALISE_DEFAULT } from "@mlpal/harness-protocol";
import { HomeResolver } from "../src/display/home";
import type { HomeScript, HomeScriptRunner } from "../src/display/home-script";
import { createHomeToolRunner, homeRunner, hopMarksReadOnly } from "../src/display/home-tool";
import type { SafetyPolicy } from "../src/profile/types";
import { describeProfile } from "../src/profile/describe";
import { loadProfile } from "../src/profile/load";
import type { ToolResult } from "../src/tools/types";

/** 0.37.0 (protocol home-authoring.ts, W5-H): sizes, tool blocks and vocabulary in hop.yaml, the tool runner, and the
 *  person's sizes in the overlay. */

let root: string;
let hop: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hop-authoring-"));
  hop = join(root, "hop");
  mkdirSync(join(hop, "ui"), { recursive: true });
  writeFileSync(join(hop, "ui", "open.py"), "print('{}')\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const writeHop = (body: string) => writeFileSync(join(hop, "hop.yaml"), `spec: mlpal/hop-v1\nname: incidents\nversion: 2.0.0\n${body}`);
const load = () => loadProfile(hop, { cwd: root, home: join(root, "home") });
const refusal = (): string => {
  try {
    load();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("the HOP loaded");
};

const WORKED = `requires:
  mcp: [{ name: tickets }]
ui:
  starters: [What changed before the 02:10 page?]
  vocabulary:
    object: { one: incident, many: incidents }
    run: { one: investigation, many: investigations }
    verbs: { start: Start an investigation, ask: Ask about this incident }
  home:
    headline: Incidents across your services
    blocks:
      - { id: open, title: Open incidents, script: ui/open.py, kind: kpis }
      - { id: queue, title: Waiting on you, tool: { server: tickets, name: home_queue, args: { limit: 10 } }, kind: grid, size: full, refresh: 5m }
`;

describe("hop.yaml: sizes, tool blocks and vocabulary", () => {
  test("the worked example loads: a script block, a tool block with its size, and every word", () => {
    writeHop(WORKED);
    const p = load();
    const [open, queue] = p.ui!.home!.blocks;
    expect(open).toMatchObject({ id: "open", script: "ui/open.py", kind: "kpis" });
    expect(open!.size).toBeUndefined();
    expect(queue).toEqual({ id: "queue", title: "Waiting on you", tool: { server: "tickets", name: "home_queue", args: { limit: 10 } }, kind: "grid", size: "full", refresh: "5m", refreshMs: 300_000 });
    expect(p.ui!.vocabulary).toEqual({ object: { one: "incident", many: "incidents" }, run: { one: "investigation", many: "investigations" }, verbs: { start: "Start an investigation", ask: "Ask about this incident" } });
  });

  test("describe_hop shows the tool by server and name (never its arguments), the size and the vocabulary", () => {
    writeHop(WORKED);
    const ui = describeProfile(load()).ui!;
    expect(ui.home!.blocks[1]).toEqual({ id: "queue", title: "Waiting on you", tool: { server: "tickets", tool: "home_queue" }, refresh: "5m", kind: "grid", size: "full" });
    expect(ui.home!.blocks[0]!.script).toBe("ui/open.py");
    expect(ui.vocabulary?.run).toEqual({ one: "investigation", many: "investigations" });
  });

  test("vocabulary is optional part by part", () => {
    writeHop("ui:\n  vocabulary: { run: { one: analysis, many: analyses } }\n");
    expect(load().ui!.vocabulary).toEqual({ run: { one: "analysis", many: "analyses" } });
  });

  test.each([
    ["a block with neither script nor tool", "ui:\n  home:\n    blocks: [{ id: a, title: A }]\n", "at ui.home.blocks.0: home block a has neither script nor tool: give it one"],
    ["a block with both", "requires:\n  mcp: [{ name: t }]\nui:\n  home:\n    blocks: [{ id: a, title: A, script: ui/open.py, tool: { server: t, name: x } }]\n", "home block a has both script and tool"],
    ["a size that is not one", "ui:\n  home:\n    blocks: [{ id: a, title: A, script: ui/open.py, size: wide }]\n", "at ui.home.blocks.0.size: size is half or full"],
    ["a tool server the HOP does not require", "ui:\n  home:\n    blocks: [{ id: a, title: A, tool: { server: tickets, name: q } }]\n", 'ui.home.blocks[0].tool.server names "tickets", which requires.mcp does not list: add { name: tickets } to requires.mcp'],
    ["an unknown key in a tool", "requires:\n  mcp: [{ name: t }]\nui:\n  home:\n    blocks: [{ id: a, title: A, tool: { server: t, name: q, timeout: 5 } }]\n", "at ui.home.blocks.0.tool"],
    ["a noun with one form only", "ui:\n  vocabulary: { object: { one: incident } }\n", "at ui.vocabulary.object.many"],
    ["a noun over 40 characters", `ui:\n  vocabulary: { run: { one: ${"x".repeat(41)}, many: xs } }\n`, "vocabulary noun (one) is at most 40 characters"],
    ["a label with a line break", 'ui:\n  vocabulary: { verbs: { start: "Start\\nnow" } }\n', "vocabulary.verbs.start has a control or invisible character"],
    ["an unknown verb", "ui:\n  vocabulary: { verbs: { close: Close } }\n", "at ui.vocabulary.verbs"],
  ])("refused: %s", (_name, body, words) => {
    writeHop(body);
    expect(refusal()).toContain(words);
  });

  test("defaultBlockSize: a table shares its row, anything else takes it", () => {
    expect([defaultBlockSize("grid"), defaultBlockSize("kpis"), defaultBlockSize("chart"), defaultBlockSize(undefined)]).toEqual(["half", "full", "full", "full"]);
  });
});

const KPIS = JSON.stringify({ kind: "kpis", spec: { tiles: [{ id: "open", label: "Open incidents", value: 3, format: "integer" }] }, fallback: { text: "3 incidents are open, 1 of them paging the on-call team." } });
const text = (content: string, isError = false): ToolResult => ({ content, isError });

describe("createHomeToolRunner", () => {
  const call = (over: Partial<Parameters<typeof createHomeToolRunner>[0]> = {}) => {
    const calls: Array<[string, string, Record<string, unknown>]> = [];
    const run = createHomeToolRunner({
      call: async (server, tool, args) => {
        calls.push([server, tool, args]);
        return text(KPIS);
      },
      has: () => true,
      readOnly: () => true,
      cwd: root,
      ...over,
    });
    return { run, calls };
  };
  const block: HomeScript = { block: "open", tool: { server: "tickets", name: "home_open", args: { team: "infra" } } };

  test("a read-only tool is called once with the author's arguments; its text is the block's output", async () => {
    const { run, calls } = call();
    const r = await run(block);
    expect(r).toMatchObject({ ok: true, stdout: KPIS });
    expect(calls).toEqual([["tickets", "home_open", { team: "infra" }]]);
  });

  test("a tool not marked read-only is never called: denied, naming the two ways to mark it", async () => {
    const { run, calls } = call({ readOnly: () => false });
    const r = await run(block);
    expect(r).toMatchObject({ ok: false, error: "denied" });
    expect(r.ok ? "" : r.detail).toContain("readOnlyHint, or the HOP's safety.toolClasses.readOnly");
    expect(calls).toEqual([]);
  });

  test("the HOP's deny rules refuse it as they would a session's call", async () => {
    const { run, calls } = call({ deny: ["mcp__tickets__home_open"] });
    expect(await run(block)).toMatchObject({ ok: false, error: "denied" });
    expect(calls).toEqual([]);
  });

  test("a server that is not connected, or lacks the tool: not_started", async () => {
    const { run } = call({ has: () => false });
    expect(await run(block)).toMatchObject({ ok: false, error: "not_started", detail: "tickets is not connected or lists no tool home_open" });
  });

  test("an error result is tool_error; too much text is output_too_large", async () => {
    expect(await call({ call: async () => text("the queue is down", true) }).run(block)).toMatchObject({ ok: false, error: "tool_error", detail: "the queue is down" });
    expect(await call({ call: async () => text("x".repeat(300)), maxBytes: 100 }).run(block)).toMatchObject({ ok: false, error: "output_too_large" });
  });

  test("a call past the block's time: timeout; a server still connecting is waited for", async () => {
    expect(await call({ call: () => new Promise<ToolResult>(() => undefined), timeoutMs: 1000 }).run(block)).toMatchObject({ ok: false, error: "timeout" });
    let connected = false;
    const late = call({ has: () => connected, ready: () => new Promise<void>((r) => setTimeout(() => ((connected = true), r()), 20)) });
    expect(await late.run(block)).toMatchObject({ ok: true });
  });

  test("a caller that leaves: cancelled, without waiting for the call", async () => {
    const ac = new AbortController();
    const { run } = call({ call: () => new Promise<ToolResult>(() => undefined) });
    const pending = run({ ...block, signal: ac.signal });
    ac.abort();
    expect(await pending).toMatchObject({ ok: false, error: "cancelled" });
  });

  test("homeRunner sends each block to the runner of its source; without a tool runner a tool block is not_started", async () => {
    const script: HomeScriptRunner = async () => ({ ok: true, stdout: "script", ms: 1, stderrBytes: 0, stderrTail: "" });
    const tool: HomeScriptRunner = async () => ({ ok: true, stdout: "tool", ms: 1, stderrBytes: 0, stderrTail: "" });
    expect(await homeRunner(script, tool)(block)).toMatchObject({ stdout: "tool" });
    expect(await homeRunner(script, tool)({ block: "s", scriptPath: "/x.py" })).toMatchObject({ stdout: "script" });
    expect(await homeRunner(script, undefined)(block)).toMatchObject({ ok: false, error: "not_started" });
  });
});

describe("HomeResolver with a tool block, sizes and vocabulary", () => {
  test("the view carries each declared size and the vocabulary; a tool block resolves through the runner with its call", async () => {
    writeHop(WORKED);
    const p = load();
    const seen: HomeScript[] = [];
    const grid = JSON.stringify({ kind: "grid", spec: { columns: [{ key: "t", label: "Ticket", type: "text" }], rows: [{ t: "INC-12" }], row_key: "t" }, fallback: { text: "1 incident waits on you: INC-12, paging since 02:10." } });
    const run: HomeScriptRunner = async (s) => {
      seen.push(s);
      return { ok: true, stdout: s.tool ? grid : KPIS, ms: 1, stderrBytes: 0, stderrTail: "" };
    };
    const r = new HomeResolver({ scripts: "run", hop: { name: p.name, version: p.version, ui: p.ui! }, run, cacheDir: join(root, "cache") });
    const first = r.view();
    expect(first.vocabulary?.verbs?.start).toBe("Start an investigation");
    expect(first.blocks.map((b) => [b.id, b.size])).toEqual([
      ["open", undefined],
      ["queue", "full"],
    ]);
    const done: HomeBlock[] = [];
    await new Promise<void>((resolve) =>
      r.get((b) => {
        done.push(b);
        if (done.length === 2) resolve();
      }),
    );
    expect(seen.find((s) => s.block === "queue")).toMatchObject({ tool: { server: "tickets", name: "home_queue", args: { limit: 10 } } });
    expect(seen.find((s) => s.block === "queue")!.scriptPath).toBeUndefined();
    expect(done.find((b) => b.id === "queue")).toMatchObject({ size: "full", stale: false, display: { kind: "grid" } });
    r.close();
  });
});

describe("checkHomeOverlay: the person's sizes", () => {
  const ov = (sizes: Record<string, string>): HomeOverlay => ({ v: 1, hop: "incidents", based_on: "incidents@2.0.0", order: [], hidden: [], kept: [], sizes: sizes as HomeOverlay["sizes"] });
  const authorBlocks = ["open", "queue"];

  test("kept as written when the author allows arranging", () => {
    expect(checkHomeOverlay(ov({ queue: "half" }), { personalise: PERSONALISE_DEFAULT, authorBlocks })).toMatchObject({ ok: true, value: { sizes: { queue: "half" } } });
  });

  test("refused: not a size, sizes when arranging is not allowed, a locked block resized", () => {
    expect(checkHomeOverlay(ov({ queue: "wide" }), { personalise: PERSONALISE_DEFAULT, authorBlocks })).toMatchObject({ ok: false, code: "ui_state_invalid" });
    expect(checkHomeOverlay(ov({ queue: "half" }), { personalise: { allow: ["keep", "hide"], lock: [] }, authorBlocks })).toMatchObject({ ok: false, code: "locked_by_author" });
    expect(checkHomeOverlay(ov({ open: "half" }), { personalise: { allow: ["order"], lock: ["open"] }, authorBlocks })).toMatchObject({ ok: false, code: "locked_by_author", message: "open is locked by the HOP's author: it keeps the size the author gave it" });
  });

  test("an overlay without sizes reads as before", () => {
    const r = checkHomeOverlay({ v: 1, hop: "incidents", based_on: "incidents@2.0.0", order: [], hidden: [], kept: [] }, { personalise: PERSONALISE_DEFAULT, authorBlocks });
    expect(r.ok && "sizes" in r.value).toBe(false);
  });
});

describe("hopMarksReadOnly", () => {
  const safety = (readOnly: string[], mutative: string[] = []): SafetyPolicy =>
    ({ toolClasses: { readOnly, mutative, consequential: [], destructive: [] }, preApply: { requirePlanArtifact: false, hash: [] }, blastRadius: {}, approval: { destructive: "always", outOfScope: "always" }, identities: { neverSelfGrant: true } }) as SafetyPolicy;

  test("a bare mcp__ entry, exact or a server glob, marks the tool; nothing else does", () => {
    expect(hopMarksReadOnly(safety(["mcp__tickets__home_queue"]), "tickets", "home_queue")).toBe(true);
    expect(hopMarksReadOnly(safety(["mcp__tickets__*"]), "tickets", "home_queue")).toBe(true);
    expect(hopMarksReadOnly(safety(["mcp__tickets__home_queue(*)"]), "tickets", "home_queue")).toBe(false);
    expect(hopMarksReadOnly(safety([]), "tickets", "home_queue")).toBe(false);
    expect(hopMarksReadOnly(undefined, "tickets", "home_queue")).toBe(false);
  });

  test("a gating class naming it wins over the read-only list", () => {
    expect(hopMarksReadOnly(safety(["mcp__tickets__*"], ["mcp__tickets__home_queue"]), "tickets", "home_queue")).toBe(false);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type HomeBlock, type HomeBlockNeed, homeNeedSentence } from "@mlpal/harness-protocol";
import { HomeResolver, type HomePrepared } from "../src/display/home";
import { createHomeScriptRunner, type HomeScript, type HomeScriptRunner, type ScriptOutcome } from "../src/display/home-script";
import { describeProfile } from "../src/profile/describe";
import { loadProfile } from "../src/profile/load";
import type { Logger, LogFields } from "../src/obs/logger";
import { MemoryMetrics } from "../src/obs/metrics";
import type { HopUiBlock } from "../src/profile/ui";

/** 0.41.0 (protocol home-needs.ts): a home block's `needs` and `source` in hop.yaml, the resolver's calm state for an
 *  unmet need, and a source handed to the script on stdin. */

let root: string;
let hop: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "home-needs-"));
  hop = join(root, "hop");
  mkdirSync(join(hop, "ui"), { recursive: true });
  writeFileSync(join(hop, "ui", "open.py"), "print('{}')\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const writeHop = (body: string) => writeFileSync(join(hop, "hop.yaml"), `spec: mlpal/hop-v1\nname: account\nversion: 1.0.0\n${body}`);
const load = () => loadProfile(hop, { cwd: root, home: join(root, "home") });
const refusal = (): string => {
  try {
    load();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("the HOP loaded");
};

const REQUIRES = `requires:
  binaries:
    - { name: mlpal, detect: "mlpal whoami -o text", setup: "pip install mlpal-cli, then: mlpal login" }
  mcp: [{ name: tickets }]
`;

describe("hop.yaml: needs and source", () => {
  test("a block names entries of requires and one platform source; describe_hop shows both", () => {
    writeHop(`${REQUIRES}ui:
  home:
    blocks:
      - { id: hops, title: Your HOPs, script: ui/open.py, kind: kpis, needs: [binary:mlpal, mcp:tickets] }
      - { id: spend, title: Spend, script: ui/open.py, kind: chart, source: usage }
`);
    const p = load();
    expect(p.ui?.home?.blocks.map((b) => [b.id, b.needs, b.source])).toEqual([
      ["hops", ["binary:mlpal", "mcp:tickets"], undefined],
      ["spend", undefined, "usage"],
    ]);
    const blocks = describeProfile(p).ui?.home?.blocks ?? [];
    expect(blocks.map((b) => [b.needs, b.source])).toEqual([[["binary:mlpal", "mcp:tickets"], undefined], [undefined, "usage"]]);
  });

  test("a need that names no requires entry refuses the load, naming where to declare it", () => {
    writeHop(`ui:\n  home:\n    blocks:\n      - { id: hops, title: Your HOPs, script: ui/open.py, needs: [binary:mlpal] }\n`);
    expect(refusal()).toContain("needs[0] is binary:mlpal, which requires.binaries does not list");
    writeHop(`${REQUIRES}ui:\n  home:\n    blocks:\n      - { id: hops, title: Your HOPs, script: ui/open.py, needs: [mcp:gmail] }\n`);
    expect(refusal()).toContain("which requires.mcp does not list");
  });

  test.each([
    ["a need of another kind", "needs: [secret:token]", "a need is binary:<name> or mcp:<name>"],
    ["a need listed twice", "needs: [binary:mlpal, binary:mlpal]", "a need is listed twice"],
    ["an empty list", "needs: []", "needs lists at least one entry"],
    ["a source the engine does not own", "source: https://example.com/usage", "source is one of the engine's platform reads: usage"],
  ])("refused: %s", (_what, field, message) => {
    writeHop(`${REQUIRES}ui:\n  home:\n    blocks:\n      - { id: hops, title: Your HOPs, script: ui/open.py, ${field} }\n`);
    expect(refusal()).toContain(message);
  });

  test("a source with a tool block is refused: a source is handed to a script", () => {
    writeHop(`${REQUIRES}ui:\n  home:\n    blocks:\n      - { id: q, title: Queue, tool: { server: tickets, name: q }, source: usage }\n`);
    expect(refusal()).toContain("a source is handed to a script");
  });
});

class CapturingLogger implements Logger {
  readonly lines: Array<{ level: string; msg: string; fields?: LogFields }> = [];
  child(): Logger {
    return this;
  }
  log(level: string, msg: string, fields?: LogFields): void {
    this.lines.push({ level, msg, ...(fields ? { fields } : {}) });
  }
  debug(m: string, f?: LogFields) {
    this.log("debug", m, f);
  }
  info(m: string, f?: LogFields) {
    this.log("info", m, f);
  }
  warn(m: string, f?: LogFields) {
    this.log("warn", m, f);
  }
  error(m: string, f?: LogFields) {
    this.log("error", m, f);
  }
}

const KPIS = JSON.stringify({ kind: "kpis", spec: { tiles: [{ id: "n", label: "HOPs", value: 3, format: "number" }] }, fallback: "3 HOPs published on MLPal, the newest of them this week." });
const block = (id: string, extra: Partial<HopUiBlock> = {}): HopUiBlock => ({ id, title: `Title of ${id}`, script: `ui/${id}.py`, scriptPath: `/hop/ui/${id}.py`, refresh: "15m", refreshMs: 15 * 60_000, kind: "kpis", ...extra });
const MLPAL: HomeBlockNeed = { kind: "binary", name: "mlpal", state: "absent", setup: "pip install mlpal-cli, then: mlpal login" };

function resolver(blocks: HopUiBlock[], run: HomeScriptRunner, prepare?: (b: HopUiBlock, s: AbortSignal) => Promise<HomePrepared>, clock?: { t: number }) {
  const logger = new CapturingLogger();
  const metrics = new MemoryMetrics();
  const r = new HomeResolver({ hop: { name: "account", version: "1.0.0", ui: { starters: [], home: { blocks } } }, scripts: "run", run, cacheDir: join(root, "cache"), logger, metrics, ...(prepare ? { prepare } : {}), ...(clock ? { now: () => clock.t } : {}) });
  return { r, logger, metrics };
}
const ok = (stdout: string): ScriptOutcome => ({ ok: true, stdout, ms: 3, stderrBytes: 0, stderrTail: "" });

describe("HomeResolver: needs", () => {
  test("an unmet need: the script is not run, no error, the need and its setup on the block, its sentence as the text an older client draws", async () => {
    const runs: HomeScript[] = [];
    const { r, logger, metrics } = resolver([block("hops", { needs: ["binary:mlpal"] })], async (s) => (runs.push(s), ok(KPIS)), async () => ({ ok: false, needs: [MLPAL] }));
    const [b] = (await r.settled()).blocks as [HomeBlock];
    expect(runs).toEqual([]);
    expect(b.error).toBeUndefined();
    expect(b.needs).toEqual([MLPAL]);
    expect(b.stale).toBe(false);
    expect(b.display).toMatchObject({ level: "text", status: "fallback_only", fallback: { text: `${homeNeedSentence(MLPAL)} ${MLPAL.setup}` } });
    expect(metrics.counters.get("home.refresh{outcome=needs}")).toBe(1);
    expect(logger.lines.filter((l) => l.level !== "info")).toEqual([]);
    expect(logger.lines.find((l) => l.msg === "home.block.needs")?.fields).toEqual({ hop: "account@1.0.0", block: "hops", needs: ["binary:mlpal:absent"] });
  });

  test("a block that had a good display keeps it, stale, with the need; once met it runs and the need is gone", async () => {
    const clock = { t: Date.parse("2026-12-15T10:00:00Z") };
    let unmet = false;
    const { r } = resolver([block("hops", { needs: ["binary:mlpal"] })], async () => ok(KPIS), async () => (unmet ? { ok: false, needs: [MLPAL] } : { ok: true }), clock);
    const first = (await r.settled()).blocks[0]!;
    expect(first.display?.level).toBe("block");
    unmet = true;
    clock.t += 61_000;
    const second = (await r.settled()).blocks[0]!;
    expect(second).toMatchObject({ stale: true, needs: [MLPAL] });
    expect(second.display).toEqual(first.display);
    unmet = false;
    clock.t += 61_000;
    const third = (await r.settled()).blocks[0]!;
    expect(third.needs).toBeUndefined();
    expect(third.stale).toBe(false);
  });

  test("a block without needs or a source never asks the host", async () => {
    let asked = 0;
    const { r } = resolver([block("plain")], async () => ok(KPIS), async () => (asked++, { ok: true }));
    await r.settled();
    expect(asked).toBe(0);
  });

  test("a host that checks nothing: needs are taken as met, a source is not signed in", async () => {
    const runs: string[] = [];
    const { r } = resolver([block("hops", { needs: ["binary:mlpal"] }), block("spend", { source: "usage", kind: "chart" })], async (s) => (runs.push(s.block), ok(KPIS)));
    const view = await r.settled();
    expect(runs).toEqual(["hops"]);
    expect(view.blocks[1]!.needs).toEqual([{ kind: "platform", name: "usage", state: "signed_out" }]);
  });
});

describe("HomeResolver: a source", () => {
  test("the host's answer is the script's stdin", async () => {
    const runs: HomeScript[] = [];
    const stdin = JSON.stringify({ source: "usage", as_of: "2026-12-15T10:00:00Z", data: { daily: [] } });
    const { r } = resolver([block("spend", { source: "usage" })], async (s) => (runs.push(s), ok(KPIS)), async () => ({ ok: true, stdin }));
    const [b] = (await r.settled()).blocks;
    expect(runs[0]!.stdin).toBe(stdin);
    expect(b!.display?.level).toBe("block");
  });

  test("a read that failed is the block's refresh error, logged as the source's; the script is not run", async () => {
    const runs: string[] = [];
    const { r, logger } = resolver([block("spend", { source: "usage" })], async (s) => (runs.push(s.block), ok(KPIS)), async () => ({ ok: false, error: "timeout", detail: "the read ran past 8000 ms", ms: 8000 }));
    const [b] = (await r.settled()).blocks;
    expect(runs).toEqual([]);
    expect(b).toMatchObject({ error: "timeout", display: null });
    expect(b!.needs).toBeUndefined();
    expect(logger.lines.find((l) => l.msg === "home.block.refresh_failed")?.fields).toEqual({ hop: "account@1.0.0", block: "spend", error: "timeout", ms: 8000, stage: "source" });
  });

  test("a read cancelled because no one waits: nothing learnt, the next request reads again", async () => {
    let reads = 0;
    const { r } = resolver([block("spend", { source: "usage" })], async () => ok(KPIS), async () => (reads++, { ok: false, error: "cancelled", detail: "", ms: 1 }));
    await r.settled();
    await r.settled();
    expect(reads).toBe(2);
  });
});

describe("createHomeScriptRunner: stdin", () => {
  const exec = { wrap: (argv: string[]) => argv, env: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }) };

  test("a script reads what it is handed on stdin; without it, stdin is empty", async () => {
    const path = join(hop, "ui", "echo.sh");
    writeFileSync(path, "cat\n");
    const run = createHomeScriptRunner({ exec, cwd: hop });
    expect(await run({ block: "b", scriptPath: path, stdin: '{"source":"usage"}' })).toMatchObject({ ok: true, stdout: '{"source":"usage"}' });
    expect(await run({ block: "b", scriptPath: path })).toMatchObject({ ok: true, stdout: "" });
  });

  test("a script that never reads a large stdin still runs and exits cleanly", async () => {
    const path = join(hop, "ui", "ignore.sh");
    writeFileSync(path, "echo done\n");
    const run = createHomeScriptRunner({ exec, cwd: hop });
    expect(await run({ block: "b", scriptPath: path, stdin: "x".repeat(4 * 1024 * 1024) })).toMatchObject({ ok: true, stdout: "done\n" });
    expect(readFileSync(path, "utf8")).toBe("echo done\n");
  });
});

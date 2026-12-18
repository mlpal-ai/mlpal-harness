import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { displayEnvelopeSchema, type HomeBlock } from "@mlpal/harness-protocol";
import { checkHomeOutput, HomeResolver } from "../src/display/home";
import { createHomeScriptRunner, type HomeScriptRunner, type ScriptOutcome } from "../src/display/home-script";
import type { Logger, LogFields } from "../src/obs/logger";
import { MemoryMetrics } from "../src/obs/metrics";
import type { HopUi, HopUiBlock } from "../src/profile/ui";
import type { ExecPolicy } from "../src/tools/types";

/**
 * W3-1: the home resolver (WAVE-3-HOP-SHAPED-HOME §3, §6 W3-1's tests): a script that times out, prints junk, prints
 * too much or prints a block the Show checks refuse keeps the last good block, stale; two concurrent requests share one
 * run; the disk cache survives a restart; nothing calls a model.
 */

const OUTPUTS = join(import.meta.dir, "fixtures", "home", "outputs");
const output = (name: string): string => readFileSync(join(OUTPUTS, `${name}.json`), "utf8");
const T0 = Date.parse("2026-11-28T09:00:30Z");

let dir: string;
let cache: string;
let clock: number;
const now = () => clock;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "home-"));
  cache = join(dir, "cache");
  clock = T0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function block(id: string, refresh = 15): HopUiBlock {
  return { id, title: `Title of ${id}`, script: `ui/home/${id}.py`, scriptPath: `/hop/ui/home/${id}.py`, refresh: `${refresh}m`, refreshMs: refresh * 60_000 };
}
const UI: HopUi = { starters: ["Publish my HOP", "What did my agents do today?"], home: { blocks: ["spend", "agents", "sites", "hops"].map((id) => block(id)) } };
const HOP = { name: "mlpal", version: "0.3.0", ui: UI };

const ok = (stdout: string): ScriptOutcome => ({ ok: true, stdout, ms: 5, stderrBytes: 0, stderrTail: "" });
const failed = (error: Extract<ScriptOutcome, { ok: false }>["error"]): ScriptOutcome => ({ ok: false, error, detail: error, ms: 5, stderrBytes: 0, stderrTail: "" });

/** A runner answering from a table by block id; `calls` counts runs per block. */
function tableRunner(table: Record<string, () => ScriptOutcome | Promise<ScriptOutcome>>): HomeScriptRunner & { calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const run = (async (s) => {
    calls.set(s.block, (calls.get(s.block) ?? 0) + 1);
    return table[s.block]!();
  }) as HomeScriptRunner & { calls: Map<string, number> };
  run.calls = calls;
  return run;
}
const goodRunner = () => tableRunner(Object.fromEntries(["spend", "agents", "sites", "hops"].map((id) => [id, () => ok(output(id))])));

/** Collect `n` updates. */
function updates(n: number): { list: HomeBlock[]; done: Promise<HomeBlock[]>; push: (b: HomeBlock) => void } {
  const list: HomeBlock[] = [];
  const d = Promise.withResolvers<HomeBlock[]>();
  return {
    list,
    done: d.promise,
    push: (b) => {
      list.push(b);
      if (list.length === n) d.resolve(list);
    },
  };
}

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

describe("checkHomeOutput: a script's output is checked as a Show", () => {
  test("the four MLPal-shaped outputs are valid blocks; the chart's fallback gets its table, neutralised", () => {
    for (const id of ["spend", "agents", "sites", "hops"]) expect(checkHomeOutput(block(id), output(id)).ok).toBe(true);
    const r = checkHomeOutput(block("spend"), output("spend"));
    expect(r.ok && r.fallback).toContain("| 2026-11-26 | 90.5 |");
  });

  test("junk, a JSON non-object, unknown fields, a missing fallback, a chart over the cost budget, an expression", () => {
    expect(checkHomeOutput(block("a"), "hello")).toMatchObject({ ok: false, error: "not_json" });
    expect(checkHomeOutput(block("a"), "[1,2]")).toMatchObject({ ok: false, error: "not_json" });
    expect(checkHomeOutput(block("a"), '{"a":1}\n{"b":2}')).toMatchObject({ ok: false, error: "not_json" });
    expect(checkHomeOutput(block("a"), JSON.stringify({ ...JSON.parse(output("hops")), block_id: "x", caption: "c" }))).toMatchObject({ ok: false, error: "invalid_block", detail: expect.stringContaining('"block_id", "caption"') });
    expect(checkHomeOutput(block("a"), JSON.stringify({ kind: "kpis", spec: JSON.parse(output("hops")).spec }))).toMatchObject({ ok: false, error: "invalid_block", detail: expect.stringContaining("FALLBACK_MISSING") });
    const costly = { kind: "chart", spec: { vl: { data: { values: Array.from({ length: 5000 }, (_, i) => ({ i, v: (i * 7919) % 1000 })) }, mark: "bar", encoding: { x: { field: "i", type: "ordinal" }, y: { field: "v", type: "quantitative" } } } }, fallback: { text: "5,000 bars, one per row, which no one can read at once." } };
    const r = checkHomeOutput(block("a"), JSON.stringify(costly));
    expect(r).toMatchObject({ ok: false, error: "invalid_block", detail: expect.stringContaining("TOO_COSTLY at spec.vl") });
    // the fallback passed on its own, so a block that never resolved can show it
    expect(!r.ok && r.fallback).toContain("5,000 bars");
    const expr = { kind: "chart", spec: { vl: { data: { values: [{ a: 1 }] }, transform: [{ calculate: "datum.a * 2", as: "b" }], mark: "bar", encoding: { x: { field: "a", type: "ordinal" }, y: { field: "b", type: "quantitative" } } } }, fallback: { text: "One bar of value 2, computed from a in the chart itself." } };
    expect(checkHomeOutput(block("a"), JSON.stringify(expr))).toMatchObject({ ok: false, error: "invalid_block", detail: expect.stringContaining("EXPRESSION_NOT_ALLOWED") });
  });

  test("the block's id and its declared title are the HOP's, never the script's", () => {
    const r = checkHomeOutput(block("hops"), JSON.stringify({ ...JSON.parse(output("hops")), title: "Hijacked" }));
    expect(r).toMatchObject({ ok: false, error: "invalid_block" });
  });
});

describe("HomeResolver", () => {
  test("first get: the view at once (nothing known yet), then one update per block, each a host-drawn block envelope", async () => {
    const run = goodRunner();
    const r = new HomeResolver({ scripts: "run", hop: HOP, run, cacheDir: cache, now });
    const u = updates(4);
    const view = r.get(u.push);
    expect(view).toEqual({
      hop: "mlpal@0.3.0",
      starters: ["Publish my HOP", "What did my agents do today?"],
      blocks: ["spend", "agents", "sites", "hops"].map((id) => ({ id, title: `Title of ${id}`, as_of: null, stale: false, display: null })),
    });
    const got = await u.done;
    expect(got.map((b) => b.id).sort()).toEqual(["agents", "hops", "sites", "spend"]);
    for (const b of got) {
      expect(b).toMatchObject({ stale: false, as_of: "2026-11-28T09:00:00Z" });
      expect(b.error).toBeUndefined();
      expect(displayEnvelopeSchema.safeParse(b.display).success).toBe(true);
      expect(b.display).toMatchObject({ level: "block", block_id: b.id, title: `Title of ${b.id}`, revision: 1, source: { by: "host", origin: "home" }, status: "ok" });
    }
    expect(r.view().blocks.every((b) => b.display?.level === "block")).toBe(true);
  });

  test("round 2: the headline and each block's declared kind are in the first view, before any script ran", () => {
    const ui: HopUi = { starters: ["Hi"], home: { headline: "Your MLPal at a glance", blocks: [{ ...block("hops"), kind: "kpis" }, block("spend")] } };
    const view = new HomeResolver({ scripts: "run", hop: { ...HOP, ui }, run: tableRunner({ hops: () => new Promise(() => {}), spend: () => new Promise(() => {}) }), cacheDir: cache, now }).get();
    expect(view).toEqual({
      hop: "mlpal@0.3.0",
      starters: ["Hi"],
      headline: "Your MLPal at a glance",
      blocks: [
        { id: "hops", title: "Title of hops", kind: "kpis", as_of: null, stale: false, display: null },
        { id: "spend", title: "Title of spend", as_of: null, stale: false, display: null },
      ],
    });
    // starters and headline only, when scripts do not run
    expect(new HomeResolver({ scripts: "not_trusted", hop: { ...HOP, ui }, run: goodRunner(), cacheDir: cache, now }).view()).toEqual({ hop: "mlpal@0.3.0", starters: ["Hi"], headline: "Your MLPal at a glance", blocks: [], scripts: "not_trusted" });
  });

  test("W3-C: the author's personalise rules ride on the view, with scripts or without", () => {
    const ui: HopUi = { starters: ["Hi"], home: { blocks: [block("hops")] }, personalise: { allow: ["keep"], lock: ["hops"] } };
    const run = tableRunner({ hops: () => new Promise(() => {}) });
    expect(new HomeResolver({ scripts: "run", hop: { ...HOP, ui }, run, cacheDir: cache, now }).get().personalise).toEqual({ allow: ["keep"], lock: ["hops"] });
    expect(new HomeResolver({ scripts: "off", hop: { ...HOP, ui: { ...ui, personalise: false } }, run, cacheDir: cache, now }).view().personalise).toBe(false);
    expect("personalise" in new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops")] } } }, run, cacheDir: cache, now }).get()).toBe(false);
  });

  test("round 2: a script printing another kind than declared: kind_mismatch, its last good block kept, stale; a cached one dropped", async () => {
    let next = () => ok(output("hops"));
    const kinded = { ...block("hops"), kind: "kpis" as const };
    const ui: HopUi = { starters: [], home: { blocks: [kinded] } };
    const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui }, run: tableRunner({ hops: () => next() }), cacheDir: cache, now });
    const first = updates(1);
    r.get(first.push);
    const good = (await first.done)[0]!;
    expect(good.display?.level).toBe("block");
    next = () => ok(output("agents")); // a grid
    clock += 61_000;
    const second = updates(1);
    r.get(second.push);
    expect((await second.done)[0]).toEqual({ ...good, stale: true, error: "kind_mismatch" });
    // never resolved: nothing shown, the reason given
    const r2 = new HomeResolver({ scripts: "run", hop: { ...HOP, ui }, run: tableRunner({ hops: () => ok(output("agents")) }), cacheDir: join(dir, "c2"), now });
    const u2 = updates(1);
    r2.get(u2.push);
    expect((await u2.done)[0]).toEqual({ id: "hops", title: "Title of hops", kind: "kpis", as_of: null, stale: false, display: null, error: "kind_mismatch" });
    // a cache written before the author declared grid: refused at load, removed
    const log = new CapturingLogger();
    const regrid = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [{ ...kinded, kind: "grid" }] } } }, run: goodRunner(), cacheDir: cache, now, logger: log });
    expect(regrid.view().blocks[0]!.display).toBeNull();
    expect(log.lines.some((l) => l.msg === "home.cache.unreadable" && l.fields?.block === "hops")).toBe(true);
    expect(checkHomeOutput({ ...kinded }, output("agents"))).toMatchObject({ ok: false, error: "kind_mismatch", detail: "the block declares kind kpis and the script printed grid" });
  });

  test("a script's own as_of is kept; without one, as_of is when it ran", async () => {
    const { as_of: _drop, ...rest } = JSON.parse(output("hops"));
    const run = tableRunner({ hops: () => ok(JSON.stringify(rest)) });
    const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops")] } } }, run, cacheDir: cache, now });
    const u = updates(1);
    r.get(u.push);
    expect((await u.done)[0]!.as_of).toBe(new Date(T0).toISOString());
  });

  for (const [why, outcome, error] of [
    ["times out", () => failed("timeout"), "timeout"],
    ["exits non-zero", () => failed("exit_nonzero"), "exit_nonzero"],
    ["prints over 256 KiB", () => failed("output_too_large"), "output_too_large"],
    ["prints junk", () => ok("Traceback (most recent call last): ..."), "not_json"],
    ["prints a block that fails validation", () => ok(JSON.stringify({ kind: "grid", spec: { columns: [{ key: "a", label: "A", type: "num" }], rows: [{ a: "not a number" }], row_key: "a" }, fallback: { text: "One row whose a is 1, shown as a grid." } })), "invalid_block"],
    ["is refused by the HOP's rules", () => failed("denied"), "denied"],
  ] as const) {
    test(`a block whose script ${why} keeps its last good block and time, marked stale with the reason`, async () => {
      let next: () => ScriptOutcome = () => ok(output("agents"));
      const run = tableRunner({ agents: () => next() });
      const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("agents")] } } }, run, cacheDir: cache, now });
      const first = updates(1);
      r.get(first.push);
      const good = (await first.done)[0]!;
      next = outcome;
      clock += 61_000;
      const second = updates(1);
      r.get(second.push);
      const after = (await second.done)[0]!;
      expect(after).toEqual({ ...good, stale: true, error });
      expect(r.view().blocks[0]).toEqual(after);
    });
  }

  test("a block that never resolved and whose block fails, but whose fallback passes, shows the fallback alone", async () => {
    const bad = { kind: "chart", spec: { vl: { data: { url: "https://example.com/data.json" }, mark: "bar" } }, fallback: { text: "Spend was 365 compute units over the last 7 days." } };
    const run = tableRunner({ spend: () => ok(JSON.stringify(bad)) });
    const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("spend")] } } }, run, cacheDir: cache, now });
    const u = updates(1);
    r.get(u.push);
    const b = (await u.done)[0]!;
    expect(b).toMatchObject({ stale: false, error: "invalid_block", display: { level: "text", status: "fallback_only", source: { by: "host", origin: "home" }, fallback: { text: "Spend was 365 compute units over the last 7 days." } } });
    expect(displayEnvelopeSchema.safeParse(b.display).success).toBe(true);
    // nothing to show at all: display null, with the reason
    const r2 = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("spend")] } } }, run: tableRunner({ spend: () => failed("timeout") }), cacheDir: join(dir, "c2"), now });
    const u2 = updates(1);
    r2.get(u2.push);
    expect((await u2.done)[0]).toEqual({ id: "spend", title: "Title of spend", as_of: null, stale: false, display: null, error: "timeout" });
  });

  test("a runner that throws is a failure of that block alone, never of get", async () => {
    const run = tableRunner({ spend: () => Promise.reject(new Error("boom")), agents: () => ok(output("agents")) });
    const log = new CapturingLogger();
    const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("spend"), block("agents")] } } }, run, cacheDir: cache, now, logger: log });
    const u = updates(2);
    expect(() => r.get(u.push)).not.toThrow();
    const got = await u.done;
    expect(got.find((b) => b.id === "spend")).toMatchObject({ display: null, error: "not_started" });
    expect(got.find((b) => b.id === "agents")?.display?.level).toBe("block");
    expect(log.lines.some((l) => l.msg === "home.block.internal" && l.fields?.error === "Error")).toBe(true);
  });

  test("two concurrent get_home share one run per block, and both hear every block", async () => {
    const gate = Promise.withResolvers<void>();
    const run = tableRunner(Object.fromEntries(["spend", "agents", "sites", "hops"].map((id) => [id, async () => (await gate.promise, ok(output(id)))])));
    const r = new HomeResolver({ scripts: "run", hop: HOP, run, cacheDir: cache, now });
    const a = updates(4);
    const b = updates(4);
    r.get(a.push);
    clock += 61_000; // even past the rerun window, a block already running is joined, not run again
    r.get(b.push);
    gate.resolve();
    const [ga, gb] = await Promise.all([a.done, b.done]);
    expect([...run.calls.values()]).toEqual([1, 1, 1, 1]);
    expect(ga.map((x) => x.id).sort()).toEqual(gb.map((x) => x.id).sort());
  });

  test("at most two scripts run at once", async () => {
    let live = 0;
    let peak = 0;
    const slow = (id: string) => async () => {
      live++;
      peak = Math.max(peak, live);
      await Bun.sleep(20);
      live--;
      return ok(output(id));
    };
    const r = new HomeResolver({ scripts: "run", hop: HOP, run: tableRunner(Object.fromEntries(["spend", "agents", "sites", "hops"].map((id) => [id, slow(id)]))), cacheDir: cache, now });
    const u = updates(4);
    r.get(u.push);
    await u.done;
    expect(peak).toBe(2);
  });

  test("a block attempted under 60 s ago is not run again; after 60 s it is", async () => {
    const run = goodRunner();
    const r = new HomeResolver({ scripts: "run", hop: HOP, run, cacheDir: cache, now });
    const u = updates(4);
    r.get(u.push);
    await u.done;
    clock += 59_000;
    let heard = 0;
    r.get(() => heard++);
    await Bun.sleep(10);
    expect(heard).toBe(0);
    expect([...run.calls.values()]).toEqual([1, 1, 1, 1]);
    clock += 1_000;
    const again = updates(4);
    r.get(again.push);
    await again.done;
    expect([...run.calls.values()]).toEqual([2, 2, 2, 2]);
    expect(again.list.every((b) => b.display?.revision === 2)).toBe(true);
  });

  describe("a cold first run (Mac S6, 16 Dec: a new CLI copy's first panel hit its 8 s limit and stayed failed)", () => {
    const slow = (error: "timeout" | "exit_nonzero" | "denied", ms: number): ScriptOutcome => ({ ok: false, error, detail: error, ms, stderrBytes: 0, stderrTail: "" });
    const one = (run: HomeScriptRunner, logger?: Logger) => new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops")] } } }, run, cacheDir: cache, now, ...(logger ? { logger } : {}) });

    test("a first run that fails slowly runs once more at once, and the page hears the second run's block", async () => {
      let n = 0;
      const run = tableRunner({ hops: () => (++n === 1 ? slow("exit_nonzero", 8_300) : ok(output("hops"))) });
      const log = new CapturingLogger();
      const u = updates(1);
      one(run, log).get(u.push);
      const got = (await u.done)[0]!;
      expect(got.error).toBeUndefined();
      expect(got.display?.level).toBe("block");
      expect(run.calls.get("hops")).toBe(2);
      expect(log.lines.some((l) => l.msg === "home.block.first_run_again" && l.fields?.ms === 8_300)).toBe(true);
    });

    test("bounded: a script that always hangs runs twice on the first look, then only as any block does", async () => {
      const run = tableRunner({ hops: () => slow("timeout", 10_000) });
      const r = one(run);
      const u = updates(1);
      r.get(u.push);
      expect((await u.done)[0]!.error).toBe("timeout");
      expect(run.calls.get("hops")).toBe(2);
      clock += 61_000;
      const again = updates(1);
      r.get(again.push);
      await again.done;
      expect(run.calls.get("hops")).toBe(3);
    });

    test("a quick failure, or a refusal that is no cold start, is not run again", async () => {
      for (const outcome of [slow("exit_nonzero", 300), slow("denied", 0)]) {
        const run = tableRunner({ hops: () => outcome });
        const u = updates(1);
        new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops")] } } }, run, cacheDir: join(dir, `c-${outcome.ms}`), now }).get(u.push);
        await u.done;
        expect(run.calls.get("hops")).toBe(1);
      }
    });
  });

  describe("a need the host found on a failed run (Windows, 17 Dec: exit 49 from the Store's python3, said nowhere)", () => {
    const need = { kind: "binary" as const, name: "mlpal", state: "absent" as const, setup: "yodex tools install mlpal" };
    const lacking: ScriptOutcome = { ok: false, error: "exit_nonzero", detail: "exited with code 49; no Python", ms: 40, exitCode: 49, stderrBytes: 153, stderrTail: "", needs: [need] };

    test("the block carries the need, not an error; the log line names it beside the exit code", async () => {
      const log = new CapturingLogger();
      const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops")] } } }, run: tableRunner({ hops: () => lacking }), cacheDir: cache, now, logger: log });
      const u = updates(1);
      r.get(u.push);
      const got = (await u.done)[0]!;
      expect(got.error).toBeUndefined();
      expect(got.needs).toEqual([need]);
      expect(got.display).toMatchObject({ level: "text", status: "fallback_only", fallback: { text: "Needs mlpal on this computer. yodex tools install mlpal" } });
      expect(log.lines.find((l) => l.msg === "home.block.refresh_failed")?.fields).toMatchObject({ error: "exit_nonzero", exit_code: 49, needs: ["binary:mlpal:absent"] });
      expect(log.lines.some((l) => l.msg === "home.block.needs")).toBe(true);
    });

    test("on a refresh, the last good block stays (stale) under the need; Try again runs it at once", async () => {
      let n = 0;
      const run = tableRunner({ hops: () => (++n === 1 ? ok(output("hops")) : lacking) });
      const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops")] } } }, run, cacheDir: cache, now });
      const first = updates(1);
      r.get(first.push);
      await first.done;
      clock += 60_000;
      const again = updates(1);
      r.get(again.push);
      const got = (await again.done)[0]!;
      expect(got).toMatchObject({ stale: true, needs: [need], display: { level: "block" } });
      expect(got.error).toBeUndefined();
      const retried = updates(1);
      expect(r.get(retried.push, undefined, { retry: "hops" }).retry?.outcome).toBe("started");
      await retried.done;
    });
  });

  describe("a person's Try again (get_home.retry, HomeRetry)", () => {
    test("on a failed block it runs now, inside the 60 s floor; the answer says started and the update follows", async () => {
      let next: () => ScriptOutcome = () => failed("exit_nonzero");
      const run = tableRunner({ hops: () => next() });
      const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops")] } } }, run, cacheDir: cache, now });
      const first = updates(1);
      r.get(first.push);
      expect((await first.done)[0]!.error).toBe("exit_nonzero");
      clock += 5_000;
      // a get_home without a retry (the page coming back) still waits for the floor
      let heard = 0;
      expect(r.get(() => heard++).retry).toBeUndefined();
      await Bun.sleep(10);
      expect(heard).toBe(0);
      next = () => ok(output("hops"));
      const again = updates(1);
      expect(r.get(again.push, undefined, { retry: "hops" }).retry).toEqual({ block: "hops", outcome: "started" });
      const got = (await again.done)[0]!;
      expect(got.error).toBeUndefined();
      expect(got.display?.level).toBe("block");
      expect(run.calls.get("hops")).toBe(2);
    });

    test("on a block that succeeded inside the floor nothing runs, and the answer says when it will (never silent)", async () => {
      const run = goodRunner();
      const r = new HomeResolver({ scripts: "run", hop: HOP, run, cacheDir: cache, now });
      const u = updates(4);
      r.get(u.push);
      await u.done;
      const at = clock;
      clock += 20_000;
      expect(r.get(() => {}, undefined, { retry: "spend" }).retry).toEqual({ block: "spend", outcome: "fresh", next_at: new Date(at + 60_000).toISOString() });
      await Bun.sleep(10);
      expect(run.calls.get("spend")).toBe(1);
    });

    test("a run under way is joined (running); an id the home does not have is unknown; with scripts off, unknown", async () => {
      const gate = Promise.withResolvers<void>();
      const run = tableRunner({ hops: async () => (await gate.promise, ok(output("hops"))) });
      const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops")] } } }, run, cacheDir: cache, now });
      r.get();
      const u = updates(1);
      expect(r.get(u.push, undefined, { retry: "hops" }).retry).toEqual({ block: "hops", outcome: "running" });
      expect(r.get(undefined, undefined, { retry: "nope" }).retry).toEqual({ block: "nope", outcome: "unknown" });
      gate.resolve();
      await u.done;
      expect(run.calls.get("hops")).toBe(1);
      const off = new HomeResolver({ scripts: "not_trusted", hop: HOP, run, cacheDir: cache, now });
      expect(off.get(undefined, undefined, { retry: "hops" }).retry).toEqual({ block: "hops", outcome: "unknown" });
    });
  });

  test("a block older than its refresh is stale until a refresh lands", async () => {
    let fail = false;
    const r = new HomeResolver({ scripts: "run", hop: { ...HOP, ui: { starters: [], home: { blocks: [block("hops", 5)] } } }, run: tableRunner({ hops: () => (fail ? new Promise<ScriptOutcome>(() => {}) : ok(output("hops"))) }), cacheDir: cache, now });
    const u = updates(1);
    r.get(u.push);
    await u.done;
    clock += 5 * 60_000 + 1;
    fail = true; // the next refresh hangs: the view is served stale meanwhile
    expect(r.get().blocks[0]).toMatchObject({ stale: true, display: { level: "block" } });
    expect(r.view().blocks[0]!.error).toBeUndefined();
  });

  test("the disk cache survives a restart: a new resolver shows the last good block at once, fresh within its refresh", async () => {
    const first = new HomeResolver({ scripts: "run", hop: HOP, run: goodRunner(), cacheDir: cache, now });
    const u = updates(4);
    first.get(u.push);
    const good = await u.done;
    expect(existsSync(join(cache, "mlpal@0.3.0", "spend.json"))).toBe(true);
    clock += 60_000;
    // the restarted engine's scripts all fail: the cached blocks are served, and stay, now stale with the reason
    const run = tableRunner(Object.fromEntries(["spend", "agents", "sites", "hops"].map((id) => [id, () => failed("timeout")])));
    const second = new HomeResolver({ scripts: "run", hop: HOP, run, cacheDir: cache, now });
    const view = second.view();
    expect(view.blocks.map((b) => [b.id, b.stale, b.display?.revision])).toEqual([
      ["spend", false, 1],
      ["agents", false, 1],
      ["sites", false, 1],
      ["hops", false, 1],
    ]);
    for (const b of view.blocks) expect(b).toEqual(good.find((g) => g.id === b.id)!);
    const after = updates(4);
    second.get(after.push);
    for (const b of await after.done) expect(b).toMatchObject({ stale: true, error: "timeout", display: { level: "block", revision: 1 } });
  });

  test("R2: the cache keeps the script's stdout, mode 0600 in a 0700 directory, and every read checks it as a fresh run", async () => {
    const first = new HomeResolver({ scripts: "run", hop: HOP, run: goodRunner(), cacheDir: cache, now });
    const u = updates(4);
    first.get(u.push);
    await u.done;
    const at = (id: string) => join(cache, "mlpal@0.3.0", `${id}.json`);
    expect(JSON.parse(readFileSync(at("hops"), "utf8"))).toEqual({ v: 2, stdout: output("hops"), ran_at: new Date(T0).toISOString(), revision: 1 });
    expect(statSync(at("hops")).mode & 0o777).toBe(0o600);
    expect(statSync(join(cache, "mlpal@0.3.0")).mode & 0o777).toBe(0o700);
    // what no script and no model could show: a chart expression, and markup in the fallback
    const hostile = { kind: "chart", spec: { vl: { data: { values: [{ a: 1 }] }, transform: [{ calculate: "datum.a * 2", as: "b" }], mark: "bar", encoding: { x: { field: "a", type: "ordinal" }, y: { field: "b", type: "quantitative" } } } }, fallback: { text: '<img src=x onerror="alert(1)"> ![x](http://evil/x.png) [r]: http://evil and 1 number' } };
    writeFileSync(at("spend"), JSON.stringify({ v: 2, stdout: JSON.stringify(hostile), ran_at: new Date(T0).toISOString(), revision: 3 }));
    writeFileSync(at("agents"), "{not json");
    // the first version's shape (a stored display, never re-checked) is dropped too
    writeFileSync(at("sites"), JSON.stringify({ v: 1, display: { level: "block" }, as_of: "2026-11-28T09:00:00Z", good_at: "2026-11-28T09:00:00Z", revision: 1 }));
    const log = new CapturingLogger();
    const view = new HomeResolver({ scripts: "run", hop: HOP, run: goodRunner(), cacheDir: cache, now, logger: log }).view();
    expect(view.blocks.map((b) => [b.id, b.display?.level ?? null])).toEqual([
      ["spend", null],
      ["agents", null],
      ["sites", null],
      ["hops", "block"],
    ]);
    expect(log.lines.filter((l) => l.msg === "home.cache.unreadable").map((l) => [l.fields?.block, l.fields?.error, l.fields?.code ?? null])).toEqual([
      ["spend", "refused", "VALIDATION_FAILED"], // the first fault: the markup in the fallback (the expression is refused too)
      ["agents", "invalid", null],
      ["sites", "invalid", null],
    ]);
    for (const id of ["spend", "agents", "sites"]) expect(existsSync(at(id))).toBe(false);
    expect(checkHomeOutput(block("spend"), JSON.stringify(hostile))).toMatchObject({ ok: false, faults: expect.arrayContaining([expect.objectContaining({ code: "EXPRESSION_NOT_ALLOWED" })]) });
    expect(view.blocks[3]!.display).toEqual(u.list.find((b) => b.id === "hops")!.display);
    expect(new HomeResolver({ scripts: "run", hop: { ...HOP, version: "0.4.0" }, run: goodRunner(), cacheDir: cache, now }).view().blocks.every((b) => b.display === null)).toBe(true);
  });

  test("an unwritable cache is logged and the home still resolves", async () => {
    writeFileSync(join(dir, "file"), "x");
    const log = new CapturingLogger();
    const r = new HomeResolver({ scripts: "run", hop: HOP, run: goodRunner(), cacheDir: join(dir, "file", "cache"), now, logger: log });
    const u = updates(4);
    r.get(u.push);
    expect((await u.done).every((b) => b.display?.level === "block")).toBe(true);
    expect(log.lines.filter((l) => l.msg === "home.cache.write_failed")).toHaveLength(4);
  });

  test("a HOP without ui answers empty starters and blocks, running nothing", () => {
    const run = goodRunner();
    expect(new HomeResolver({ scripts: "run", hop: { name: "coding", version: "1.1.0" }, run, cacheDir: cache, now }).get()).toEqual({ hop: "coding@1.1.0", starters: [], blocks: [] });
    expect(new HomeResolver({ scripts: "run", hop: { name: "x", version: "1.0.0", ui: { starters: ["Hi"] } }, run, cacheDir: cache, now }).get()).toEqual({ hop: "x@1.0.0", starters: ["Hi"], blocks: [] });
    expect(run.calls.size).toBe(0);
  });

  test("counters by outcome; logs carry ids, codes and sizes, never what a script printed", async () => {
    const SECRET = "sk-live-do-not-log-4242";
    const run = tableRunner({ spend: () => ok(`junk ${SECRET}`), agents: () => ({ ...failed("exit_nonzero"), stderrTail: SECRET, stderrBytes: SECRET.length, exitCode: 3 }), sites: () => ok(output("sites")), hops: () => ok(JSON.stringify({ kind: "kpis", spec: { tiles: [] }, fallback: { text: `${SECRET} is in the fallback, with 1 number.` } })) });
    const log = new CapturingLogger();
    const metrics = new MemoryMetrics();
    const r = new HomeResolver({ scripts: "run", hop: HOP, run, cacheDir: cache, now, logger: log, metrics });
    const u = updates(4);
    r.get(u.push);
    await u.done;
    expect(JSON.stringify(log.lines)).not.toContain(SECRET);
    expect(log.lines.find((l) => l.fields?.block === "agents")?.fields).toMatchObject({ error: "exit_nonzero", exit_code: 3, stderr_bytes: SECRET.length });
    expect(metrics.counters.get("home.refresh{outcome=ok}")).toBe(1);
    expect(metrics.counters.get("home.refresh{outcome=not_json}")).toBe(1);
    expect(metrics.counters.get("home.refresh{outcome=exit_nonzero}")).toBe(1);
    expect(metrics.counters.get("home.refresh{outcome=invalid_block}")).toBe(1);
  });
});

describe("createHomeScriptRunner: real scripts, through the ExecPolicy", () => {
  let hop: string;
  /** An ExecPolicy as a session's: nothing confines, and the environment is exactly what env() gives. */
  const exec = (env: Record<string, string>, seen: string[][] = []): ExecPolicy => ({
    wrap: (argv) => (seen.push(argv), argv),
    env: () => env,
  });
  const PATHONLY = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  const script = (name: string, body: string, exe = false): string => {
    const p = join(hop, name);
    writeFileSync(p, body);
    if (exe) chmodSync(p, 0o755);
    return p;
  };
  beforeEach(() => {
    hop = join(dir, "hop");
    mkdirSync(hop, { recursive: true });
  });

  test("a script that runs past the timeout is killed, with its children, whatever the sandbox asks (always its own group)", async () => {
    const marker = join(dir, "survived");
    const p = script("slow.sh", `(sleep 1; touch '${marker}') &\nsleep 30\n`);
    const run = createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, timeoutMs: 300 });
    const started = Date.now();
    expect(await run({ block: "slow", scriptPath: p })).toMatchObject({ ok: false, error: "timeout" });
    expect(Date.now() - started).toBeLessThan(5_000);
    await Bun.sleep(1_300);
    expect(existsSync(marker)).toBe(false);
  });

  test("O3: a descendant that left the group (setsid) and holds stdout does not hold the run past its bound", async () => {
    const p = script("daemon.py", "import os, sys, time\nif os.fork() == 0:\n    os.setsid()\n    time.sleep(30)\nelse:\n    time.sleep(30)\n");
    const started = Date.now();
    expect(await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, timeoutMs: 500 })({ block: "d", scriptPath: p })).toMatchObject({ ok: false, error: "timeout" });
    expect(Date.now() - started).toBeLessThan(3_000);
    const q = script("leaves.py", "import os, sys, time\nprint('{}')\nsys.stdout.flush()\nif os.fork() == 0:\n    os.setsid()\n    time.sleep(30)\n");
    const t = Date.now();
    const r = await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, timeoutMs: 10_000 })({ block: "l", scriptPath: q });
    expect(r.ok && r.stdout.trim()).toBe("{}");
    expect(Date.now() - t).toBeLessThan(3_000);
  });

  test("a script that prints over 256 KiB is stopped", async () => {
    const p = script("big.py", "import sys\nsys.stdout.write('x' * (300 * 1024))\n");
    expect(await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir })({ block: "big", scriptPath: p })).toMatchObject({ ok: false, error: "output_too_large" });
    const fits = script("fits.py", "import sys\nsys.stdout.write('x' * (256 * 1024))\n");
    const r = await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir })({ block: "fits", scriptPath: fits });
    expect(r.ok && r.stdout.length).toBe(256 * 1024);
  });

  test("exit codes, stderr kept apart (its tail for lint, its size for the log), and a file that cannot start", async () => {
    const p = script("fail.sh", "echo partial\necho 'why it broke' >&2\nexit 3\n");
    expect(await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir })({ block: "f", scriptPath: p })).toMatchObject({ ok: false, error: "exit_nonzero", exitCode: 3, stderrTail: "why it broke\n", stderrBytes: 13 });
    const gone = await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir })({ block: "g", scriptPath: join(hop, "gone.sh") });
    expect(gone).toMatchObject({ ok: false, error: "exit_nonzero", exitCode: 127 });
  });

  test("the command goes through exec.wrap as /bin/bash -c, and sees only exec's environment", async () => {
    process.env.HOME_TEST_LEAK_TOKEN = "leaked";
    try {
      const p = script("env.py", 'import json, os\nprint(json.dumps(sorted(k for k in os.environ if k in ("HOME_TEST_LEAK_TOKEN", "KEPT"))))\n');
      const seen: string[][] = [];
      const r = await createHomeScriptRunner({ exec: exec({ ...PATHONLY, KEPT: "1" }, seen), cwd: dir })({ block: "e", scriptPath: p });
      expect(r.ok && JSON.parse(r.stdout)).toEqual(["KEPT"]);
      expect(seen).toEqual([["/bin/bash", "-c", `python3 '${p}'`]]);
    } finally {
      delete process.env.HOME_TEST_LEAK_TOKEN;
    }
  });

  test("the HOP's deny rules and the hard denials judge the command before anything runs", async () => {
    const marker = join(dir, "ran");
    const p = script("home.py", `open('${marker}', 'w').write('x')\nprint('{}')\n`);
    const denied = await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, deny: ["Bash(python3 *)"] })({ block: "h", scriptPath: p });
    expect(denied).toMatchObject({ ok: false, error: "denied", detail: expect.stringContaining('denied by rule "Bash(python3 *)"') });
    expect(existsSync(marker)).toBe(false);
    const allowed = await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, deny: ["Bash(rm *)"] })({ block: "h", scriptPath: p });
    expect(allowed.ok).toBe(true);
  });

  describe("a host's Python for .py scripts (HomePython: Windows, where python3 is the Store's stub)", () => {
    /** A stand-in interpreter that records its argv and runs the script with the real python3. */
    function fakePython(): { path: string; argvFile: string } {
      const argvFile = join(dir, "py-argv");
      const path = join(dir, "host python");
      writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvFile}'\nshift 3\nexec python3 "$@"\n`);
      chmodSync(path, 0o755);
      return { path, argvFile };
    }

    test("argv: the .py script runs with the host's interpreter and its flags; .sh and an executable keep theirs", async () => {
      const { path, argvFile } = fakePython();
      const p = script("it's here.py", "print('{}')\n");
      const seen: string[][] = [];
      let asked = 0;
      const python = () => (asked++, { argv: [path, "-I", "-B", "-X"] as const });
      const r = await createHomeScriptRunner({ exec: exec(PATHONLY, seen), cwd: dir, python })({ block: "p", scriptPath: p });
      expect(r.ok && r.stdout.trim()).toBe("{}");
      expect(readFileSync(argvFile, "utf8").split("\n").slice(0, -1)).toEqual(["-I", "-B", "-X", p]);
      expect(seen).toEqual([["/bin/bash", "-c", `'${path}' '-I' '-B' '-X' '${p.replace(/'/g, `'\\''`)}'`]]);
      const sh = script("a.sh", "echo '{}'\n");
      expect((await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, python })({ block: "s", scriptPath: sh })).ok).toBe(true);
      expect(asked).toBe(1);
    });

    test("argv: the HOP's rules still judge the line as the author wrote it (python3 '<path>')", async () => {
      const { path, argvFile } = fakePython();
      const p = script("home.py", "print('{}')\n");
      const denied = await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, deny: ["Bash(python3 *)"], python: () => ({ argv: [path, "-I", "-B", "-X"] }) })({ block: "h", scriptPath: p });
      expect(denied).toMatchObject({ ok: false, error: "denied", detail: expect.stringContaining('denied by rule "Bash(python3 *)"') });
      expect(existsSync(argvFile)).toBe(false);
    });

    test("missing: python3 runs as before, and a failure says what is missing; a success says nothing more", async () => {
      const hint = "no Python for home scripts here: needs the mlpal CLI: yodex tools install mlpal";
      const seen: string[][] = [];
      const fails = script("fails.py", "raise SystemExit(9)\n");
      const r = await createHomeScriptRunner({ exec: exec(PATHONLY, seen), cwd: dir, python: () => ({ missing: hint }) })({ block: "f", scriptPath: fails });
      expect(r).toMatchObject({ ok: false, error: "exit_nonzero", exitCode: 9, detail: `exited with code 9; ${hint}` });
      expect(seen).toEqual([["/bin/bash", "-c", `python3 '${fails}'`]]);
      const works = script("works.py", "print('{}')\n");
      expect(await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, python: () => ({ missing: hint }) })({ block: "w", scriptPath: works })).toMatchObject({ ok: true });
      const sh = script("fails.sh", "exit 4\n");
      expect(await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, python: () => ({ missing: hint }) })({ block: "s", scriptPath: sh })).toMatchObject({ detail: "exited with code 4" });
    });

    test("missing with a need: a failure carries it as needs; a success and a .sh script do not", async () => {
      const need = { kind: "binary" as const, name: "mlpal", state: "absent" as const, setup: "yodex tools install mlpal" };
      const python = () => ({ missing: "no Python for home scripts here", need });
      const fails = script("stub.py", "raise SystemExit(49)\n");
      const r = await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, python })({ block: "f", scriptPath: fails });
      expect(r).toMatchObject({ ok: false, error: "exit_nonzero", exitCode: 49, needs: [need] });
      expect(await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, python })({ block: "w", scriptPath: script("ok.py", "print('{}')\n") })).not.toHaveProperty("needs");
      expect(await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir, python })({ block: "s", scriptPath: script("no.sh", "exit 4\n") })).not.toHaveProperty("needs");
    });

    test("undefined from the call, or no option: python3, byte for byte as before", async () => {
      const p = script("same.py", "print('{}')\n");
      for (const python of [undefined, () => undefined]) {
        const seen: string[][] = [];
        await createHomeScriptRunner({ exec: exec(PATHONLY, seen), cwd: dir, ...(python ? { python } : {}) })({ block: "s", scriptPath: p });
        expect(seen).toEqual([["/bin/bash", "-c", `python3 '${p}'`]]);
      }
    });
  });

  test("a lease's release that removed something fails the script (the sandbox's R22d)", async () => {
    const p = script("ok.sh", "echo '{}'\n");
    const reverting: ExecPolicy = { ...exec(PATHONLY), lease: () => ({ env: PATHONLY, release: () => [".git/hooks/pre-commit"] }) };
    expect(await createHomeScriptRunner({ exec: reverting, cwd: dir })({ block: "s", scriptPath: p })).toMatchObject({ ok: false, error: "sandbox" });
  });

  test("an executable without an interpreter extension runs itself", async () => {
    const p = script("bin", "#!/bin/sh\necho '{\"x\":1}'\n", true);
    const r = await createHomeScriptRunner({ exec: exec(PATHONLY), cwd: dir })({ block: "b", scriptPath: p });
    expect(r.ok && r.stdout.trim()).toBe('{"x":1}');
  });

  test("no model is called: a fake gateway in the scripts' environment hears nothing while a home of real scripts resolves", async () => {
    let hits = 0;
    const gw = Bun.serve({ port: 0, fetch: () => (hits++, new Response("{}")) });
    try {
      const ui: HopUi = { starters: [], home: { blocks: ["spend", "agents", "sites", "hops"].map((id) => ({ ...block(id), scriptPath: script(`${id}.py`, `import sys\nsys.stdout.write(open(${JSON.stringify(join(OUTPUTS, `${id}.json`))}).read())\n`) })) } };
      const run = createHomeScriptRunner({ exec: exec({ ...PATHONLY, YODEX_GATEWAY_URL: `http://127.0.0.1:${gw.port}` }), cwd: dir });
      const r = new HomeResolver({ scripts: "run", hop: { name: "mlpal", version: "0.3.0", ui }, run, cacheDir: cache });
      const u = updates(4);
      r.get(u.push);
      expect((await u.done).every((b) => b.display?.level === "block" && !b.error)).toBe(true);
      expect(hits).toBe(0);
    } finally {
      gw.stop(true);
    }
  });
});

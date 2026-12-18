import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { HomeBlock } from "@mlpal/harness-protocol";
import { HomeResolver } from "../src/display/home";
import { createHomeScriptRunner, type HomeScriptRunner } from "../src/display/home-script";
import { homeTrust } from "../src/display/home-trust";
import { vendoredTree } from "../src/plugins/vendored";
import type { HopUi, HopUiBlock } from "../src/profile/ui";
import type { ExecPolicy } from "../src/tools/types";

/**
 * Controller ruling 2026-11-28: home scripts run only for a trusted HOP (builtin, vendored by the image, a --hop <dir>);
 * a kill switch turns them off; a run nobody waits for is killed. The spawn path is asserted on (ExecPolicy.wrap and
 * lease are the last calls before spawn), and a marker file proves no process ran.
 */

let dir: string;
let hop: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "home-trust-"));
  hop = join(dir, "hops", "x", "1.0.0");
  mkdirSync(join(hop, "ui", "home"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PATHONLY = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
/** An ExecPolicy that records every command about to be spawned. */
function spyExec(): ExecPolicy & { spawned: string[][] } {
  const spawned: string[][] = [];
  return { spawned, wrap: (argv) => (spawned.push(argv), argv), env: () => PATHONLY };
}
function scriptBlock(id: string, body: string): HopUiBlock {
  const scriptPath = join(hop, "ui", "home", `${id}.sh`);
  writeFileSync(scriptPath, body);
  return { id, title: id, script: `ui/home/${id}.sh`, scriptPath, refresh: "15m", refreshMs: 900_000 };
}
const KPIS = JSON.stringify({ kind: "kpis", spec: { tiles: [{ id: "n", label: "N", value: 1, format: "integer" }] }, fallback: { text: "1 thing is counted here, and the count is one." } });

describe("homeTrust: what the loader and the filesystem say, never the HOP", () => {
  const ui = (): HopUi => ({ starters: [], home: { blocks: [scriptBlock("a", "true\n")] } });
  const root = (mode = 0o755) => () => ({ uid: 0, mode });

  test("builtin and a --hop <dir> are trusted; a workspace .yodex/hops HOP is not", () => {
    expect(homeTrust({ source: "builtin", dir: null })).toEqual({ trusted: true, why: "builtin" });
    expect(homeTrust({ source: "path", dir: hop, ui: ui() }, { pathNamedByPerson: true })).toEqual({ trusted: true, why: "local_dir" });
    expect(homeTrust({ source: "project", dir: hop, ui: ui() })).toMatchObject({ trusted: false, why: expect.stringContaining("cloned repository") });
  });

  test("R1: a path HOP is trusted only when this process's own command line named it", () => {
    expect(homeTrust({ source: "path", dir: hop, ui: ui() })).toMatchObject({ trusted: false, why: expect.stringContaining("command line did not name") });
    expect(homeTrust({ source: "path", dir: hop, ui: ui() }, { pathNamedByPerson: false }).trusted).toBe(false);
  });

  test("~/.yodex/hops: files this user owns (an install from the catalog) are not trusted", () => {
    expect(homeTrust({ source: "user", dir: hop, ui: ui() })).toMatchObject({ trusted: false, why: expect.stringContaining("the catalog") });
  });

  test("~/.yodex/hops: root's and read-only (the image's vendoring) is trusted, checked path by path", () => {
    const u = ui();
    const seen: string[] = [];
    writeFileSync(join(hop, "hop.yaml"), "spec: x\n");
    mkdirSync(join(hop, "lib"));
    writeFileSync(join(hop, "lib", "helper.py"), "X = 1\n");
    expect(homeTrust({ source: "user", dir: hop, ui: u }, { uid: 1000, stat: (p) => (seen.push(p), { uid: 0, mode: 0o755 }) })).toEqual({ trusted: true, why: "vendored" });
    // O7: the whole tree, not only the scripts: the HOP dir, its parent and everything under it
    const real = realpathSync(hop);
    expect(new Set(seen)).toEqual(new Set([dirname(real), real, ...["hop.yaml", "ui", "ui/home", "ui/home/a.sh", "lib", "lib/helper.py"].map((e) => join(real, e))]));
    // one file a script may import, this user's: not vendored
    expect(homeTrust({ source: "user", dir: hop, ui: u }, { uid: 1000, stat: (p) => ({ uid: p.endsWith("helper.py") ? 1000 : 0, mode: 0o755 }) }).trusted).toBe(false);
  });

  test("one group- or other-writable path, a path this user owns, root as the engine, a stat that fails: not trusted", () => {
    const u = ui();
    const script = realpathSync(u.home!.blocks[0]!.scriptPath!);
    expect(homeTrust({ source: "user", dir: hop, ui: u }, { uid: 1000, stat: (p) => ({ uid: 0, mode: p === script ? 0o775 : 0o755 }) }).trusted).toBe(false);
    expect(homeTrust({ source: "user", dir: hop, ui: u }, { uid: 1000, stat: (p) => ({ uid: p === realpathSync(join(hop, "ui")) ? 1000 : 0, mode: 0o755 }) }).trusted).toBe(false);
    expect(homeTrust({ source: "user", dir: hop, ui: u }, { uid: 0, stat: root() })).toMatchObject({ trusted: false, why: expect.stringContaining("root") });
    expect(
      homeTrust({ source: "user", dir: hop, ui: u }, {
        uid: 1000,
        stat: () => {
          throw new Error("EACCES");
        },
      }).trusted,
    ).toBe(false);
  });
});

describe("homeTrust: a HOP the person installed and trusted (0.37.0 hop_trust)", () => {
  const ui = (): HopUi => ({ starters: [], home: { blocks: [scriptBlock("a", "true\n")] } });
  const mine = () => ({ uid: 1000, mode: 0o755 });

  test("the person's own files in ~/.yodex/hops or the workspace's .yodex/hops: trustable until trusted, then trusted", () => {
    expect(homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: 1000, stat: mine })).toMatchObject({ trusted: false, trustable: true });
    expect(homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: 1000, stat: mine, personTrusted: true })).toEqual({ trusted: true, why: "person" });
    expect(homeTrust({ source: "project", dir: hop, ui: ui() })).toMatchObject({ trusted: false, trustable: true });
    expect(homeTrust({ source: "project", dir: hop, ui: ui() }, { personTrusted: true })).toEqual({ trusted: true, why: "person" });
  });

  test("vendored stays vendored; a path HOP, a tree that cannot be checked and root as the engine are never the person's to trust", () => {
    expect(homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: 1000, stat: () => ({ uid: 0, mode: 0o755 }), personTrusted: true })).toEqual({ trusted: true, why: "vendored" });
    const path = homeTrust({ source: "path", dir: hop, ui: ui() }, { personTrusted: true });
    expect(path.trusted).toBe(false);
    expect("trustable" in path).toBe(false);
    const failing = homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: 1000, personTrusted: true, stat: () => { throw new Error("EACCES"); } });
    expect(failing).toMatchObject({ trusted: false });
    expect("trustable" in failing).toBe(false);
    const asRoot = homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: 0, stat: mine, personTrusted: true });
    expect(asRoot).toMatchObject({ trusted: false, why: expect.stringContaining("root") });
    expect(homeTrust({ source: "user", dir: null }, { personTrusted: true }).trusted).toBe(false);
  });
});

describe("homeTrust on a platform with no uid (Windows): the person's trust decides, never vendored", () => {
  const ui = (): HopUi => ({ starters: [], home: { blocks: [scriptBlock("a", "true\n")] } });
  const noStat = () => {
    throw new Error("ownership is never read without a uid");
  };

  test("trusted by the person as its files are now: trusted, why person, as on macOS", () => {
    expect(homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: null, stat: noStat, personTrusted: true })).toEqual({ trusted: true, why: "person" });
  });

  test("not trusted by the person, or its files changed since (the host's digest no longer matches): untrusted, trustable, saying why", () => {
    for (const personTrusted of [undefined, false]) {
      const t = homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: null, stat: noStat, ...(personTrusted === undefined ? {} : { personTrusted }) });
      expect(t).toEqual({ trusted: false, why: expect.stringContaining("has not trusted it as its files are now"), trustable: true });
      expect(t.why).toContain("ownership cannot be checked on this platform");
    }
  });

  test("never vendored, even when every path would look like the image's", () => {
    const rootReadOnly = () => ({ uid: 0, mode: 0o755 });
    expect(homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: null, stat: rootReadOnly, personTrusted: true })).toEqual({ trusted: true, why: "person" });
    expect(homeTrust({ source: "user", dir: hop, ui: ui() }, { uid: null, stat: rootReadOnly }).trusted).toBe(false);
  });

  test("the vendored check says no_uid, typed, not as a sentence to match", () => {
    expect(vendoredTree(hop, { withParent: true, uid: null })).toEqual({ vendored: false, owner: "no_uid", why: "file ownership cannot be checked on this platform" });
    expect(vendoredTree(hop, { withParent: true, uid: 1000, stat: () => ({ uid: 1000, mode: 0o755 }) })).toMatchObject({ vendored: false, owner: "user" });
    expect(vendoredTree(hop, { withParent: true, uid: 0, stat: () => ({ uid: 0, mode: 0o755 }) })).toMatchObject({ vendored: false, owner: "unknown" });
  });

  test("no directory, a path HOP and a workspace HOP keep their rules", () => {
    expect(homeTrust({ source: "user", dir: null }, { uid: null, personTrusted: true }).trusted).toBe(false);
    expect(homeTrust({ source: "path", dir: hop, ui: ui() }, { uid: null, personTrusted: true }).trusted).toBe(false);
    expect(homeTrust({ source: "project", dir: hop, ui: ui() }, { uid: null })).toMatchObject({ trusted: false, trustable: true });
  });
});

describe("HomeResolver: scripts not run", () => {
  for (const why of ["not_trusted", "off"] as const) {
    test(`${why}: the starters, blocks [], the reason; no script reaches spawn, on get or on a second get`, async () => {
      const marker = join(dir, "ran");
      const exec = spyExec();
      const run = createHomeScriptRunner({ exec, cwd: dir });
      const ui: HopUi = { starters: ["Hi"], home: { blocks: [scriptBlock("a", `touch '${marker}'\necho '${KPIS}'\n`)] } };
      const r = new HomeResolver({ scripts: why, hop: { name: "x", version: "1.0.0", ui }, run, cacheDir: join(dir, "cache") });
      let heard = 0;
      expect(r.get(() => heard++)).toEqual({ hop: "x@1.0.0", starters: ["Hi"], blocks: [], scripts: why });
      expect(r.get(() => heard++)).toEqual({ hop: "x@1.0.0", starters: ["Hi"], blocks: [], scripts: why });
      await Bun.sleep(100);
      expect(exec.spawned).toEqual([]);
      expect(heard).toBe(0);
      expect(existsSync(marker)).toBe(false);
      expect(existsSync(join(dir, "cache"))).toBe(false);
    });
  }
});

describe("HomeResolver: a run no one waits for is killed", () => {
  const pidAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  async function pidOf(file: string): Promise<number> {
    for (let i = 0; i < 200 && !existsSync(file); i++) await Bun.sleep(10);
    return Number(readFileSync(file, "utf8").trim());
  }
  function slowHome(): { ui: HopUi; pidFile: string; marker: string } {
    const pidFile = join(dir, "pid");
    const marker = join(dir, "finished");
    return { pidFile, marker, ui: { starters: [], home: { blocks: [scriptBlock("slow", `echo $$ > '${pidFile}'\nsleep 3\ntouch '${marker}'\necho '${KPIS}'\n`)] } } };
  }

  test("the only connection closes: the script's group is killed, and the next request runs it again", async () => {
    const { ui, pidFile, marker } = slowHome();
    const exec = spyExec();
    const r = new HomeResolver({ scripts: "run", hop: { name: "x", version: "1.0.0", ui }, run: createHomeScriptRunner({ exec, cwd: dir }), cacheDir: join(dir, "cache") });
    const conn = new AbortController();
    r.get(undefined, conn.signal);
    const pid = await pidOf(pidFile);
    expect(pidAlive(pid)).toBe(true);
    conn.abort();
    for (let i = 0; i < 100 && pidAlive(pid); i++) await Bun.sleep(10);
    expect(pidAlive(pid)).toBe(false);
    await Bun.sleep(50);
    expect(r.view().blocks[0]).toEqual({ id: "slow", title: "slow", as_of: null, stale: false, display: null });
    // within the 60 s window, yet run again: the cancelled run taught nothing
    r.get(undefined, new AbortController().signal);
    await Bun.sleep(100);
    expect(exec.spawned).toHaveLength(2);
    r.close();
    expect(existsSync(marker)).toBe(false);
  });

  test("one of two connections closes: the shared run goes on for the other", async () => {
    const { ui, pidFile } = slowHome();
    const r = new HomeResolver({ scripts: "run", hop: { name: "x", version: "1.0.0", ui }, run: createHomeScriptRunner({ exec: spyExec(), cwd: dir }), cacheDir: join(dir, "cache") });
    const a = new AbortController();
    const b = new AbortController();
    const heard = Promise.withResolvers<HomeBlock>();
    r.get(undefined, a.signal);
    r.get(heard.resolve, b.signal);
    const pid = await pidOf(pidFile);
    a.abort();
    await Bun.sleep(100);
    expect(pidAlive(pid)).toBe(true);
    expect((await heard.promise).display?.level).toBe("block");
  }, 15_000);

  test("close kills what runs and starts nothing more", async () => {
    const { ui, pidFile } = slowHome();
    const exec = spyExec();
    const r = new HomeResolver({ scripts: "run", hop: { name: "x", version: "1.0.0", ui }, run: createHomeScriptRunner({ exec, cwd: dir }), cacheDir: join(dir, "cache") });
    r.get();
    const pid = await pidOf(pidFile);
    r.close();
    for (let i = 0; i < 100 && pidAlive(pid); i++) await Bun.sleep(10);
    expect(pidAlive(pid)).toBe(false);
    r.get();
    await Bun.sleep(50);
    expect(exec.spawned).toHaveLength(1);
  });

  test("a queued run whose callers left never spawns", async () => {
    const started: string[] = [];
    const gate = Promise.withResolvers<void>();
    const run: HomeScriptRunner = async (s) => {
      if (s.signal?.aborted) return { ok: false, error: "cancelled", detail: "", ms: 0, stderrBytes: 0, stderrTail: "" };
      started.push(s.block);
      await gate.promise;
      return { ok: true, stdout: KPIS, ms: 1, stderrBytes: 0, stderrTail: "" };
    };
    const blocks = ["a", "b", "c"].map((id) => scriptBlock(id, "true\n"));
    const r = new HomeResolver({ scripts: "run", hop: { name: "x", version: "1.0.0", ui: { starters: [], home: { blocks } } }, run, cacheDir: join(dir, "cache") });
    const conn = new AbortController();
    r.get(undefined, conn.signal);
    await Bun.sleep(10);
    expect(started).toEqual(["a", "b"]); // two at a time; c waits
    conn.abort();
    gate.resolve();
    await Bun.sleep(20);
    expect(started).toEqual(["a", "b"]);
  });
});

import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { pinnedCommand, scrubForIsolation } from "../src/display/home-isolate";
import { createHomeScriptRunner } from "../src/display/home-script";
import type { ExecPolicy } from "../src/tools/types";

/**
 * HOP 0.2.9 review T1: a vendored HOP's home script runs a root-owned interpreter by absolute path, without the
 * person's hooks. Planted code (a python3 earlier on PATH, a `.pth` and `usercustomize.py` in the user site, a
 * `sitecustomize` on PYTHONPATH, a BASH_ENV file) runs unpinned, and never pinned. Needs a root-owned python3 and bash
 * in /usr/bin or /bin (the workbox, a workspace image; a Mac with the command line tools).
 */

const SYSTEM_PATH = "/usr/bin:/bin";
let dir: string;
let home: string;
let plant: string;
let markers: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "home-isolate-")));
  home = join(dir, "home");
  plant = join(dir, "plant");
  markers = join(dir, "markers");
  for (const d of [home, plant, markers, join(dir, "hop", "lib")]) mkdirSync(d, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const touched = () => ["python3", "pth", "usercustomize", "sitecustomize", "bash_env", "env"].filter((m) => existsSync(join(markers, m)));
const exec = (env: Record<string, string>): ExecPolicy => ({ wrap: (argv) => argv, env: () => env });
const KPIS = JSON.stringify({ kind: "kpis", spec: { tiles: [{ id: "n", label: "N", value: 1, format: "integer" }] }, fallback: { text: "1 thing is counted here, and the count is one." } });

/** Every hook a person-writable place can plant, armed against this test's HOME, PATH and PYTHONPATH. */
async function plantEverything(): Promise<Record<string, string>> {
  // a python3 earlier on PATH, in a directory the person owns
  writeFileSync(join(plant, "python3"), `#!/bin/sh\ntouch '${join(markers, "python3")}'\nexec /usr/bin/python3 "$@"\n`);
  chmodSync(join(plant, "python3"), 0o755);
  // the user site of this HOME, as the system python3 computes it
  const p = Bun.spawnSync(["/usr/bin/python3", "-c", "import site; print(site.getusersitepackages())"], { env: { HOME: home, PATH: SYSTEM_PATH } });
  const site = new TextDecoder().decode(p.stdout).trim();
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "planted.pth"), `import os; open(${JSON.stringify(join(markers, "pth"))}, "w").close()\n`);
  writeFileSync(join(site, "usercustomize.py"), `open(${JSON.stringify(join(markers, "usercustomize"))}, "w").close()\n`);
  // a module PYTHONPATH puts first
  mkdirSync(join(dir, "pp"));
  writeFileSync(join(dir, "pp", "sitecustomize.py"), `open(${JSON.stringify(join(markers, "sitecustomize"))}, "w").close()\n`);
  writeFileSync(join(dir, "bashenv"), `touch '${join(markers, "bash_env")}'\n`);
  return { HOME: home, PATH: `${plant}:${SYSTEM_PATH}`, PYTHONPATH: join(dir, "pp"), BASH_ENV: join(dir, "bashenv"), ENV: join(dir, "bashenv"), NODE_OPTIONS: "--require /x", LD_PRELOAD: "/nonexistent.so", PYTHONSTARTUP: "/x" };
}

/** A .py block that imports a sibling module (as the MLPal HOP's scripts import _home.py) and reports how it ran. */
function hopScript(): string {
  writeFileSync(join(dir, "hop", "lib", "_shared.py"), `KPIS = ${JSON.stringify(KPIS)}\n`);
  const p = join(dir, "hop", "lib", "block.py");
  writeFileSync(p, `import os, sys\nsys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))\nfrom _shared import KPIS\nimport json\nleft = sorted(k for k in os.environ if k.startswith("PYTHON") or k in ("NODE_OPTIONS","NODE_PATH","BASH_ENV","ENV","LD_PRELOAD","LD_LIBRARY_PATH"))\nsys.stderr.write(json.dumps({"exe": sys.executable, "s": sys.flags.no_user_site, "E": sys.flags.ignore_environment, "left": left}))\nprint(KPIS)\n`);
  return p;
}

describe("T1: a vendored home script's interpreter is pinned and runs without the person's hooks", () => {
  test("control: unpinned (a --hop <dir> HOP), the plants run — so the test plants are live", async () => {
    const env = await plantEverything();
    const r = await createHomeScriptRunner({ exec: exec(env), cwd: dir })({ block: "b", scriptPath: hopScript() });
    expect(r.ok).toBe(true);
    expect(touched()).toEqual(expect.arrayContaining(["python3", "pth", "usercustomize"]));
  });

  test("pinned: none of the plants runs; python3 from a root-owned directory with -s -E; the sibling module still imports", async () => {
    const env = await plantEverything();
    const r = await createHomeScriptRunner({ exec: exec(env), cwd: dir, pinned: true })({ block: "b", scriptPath: hopScript() });
    expect(r.ok && r.stdout.trim()).toBe(KPIS);
    expect(touched()).toEqual([]);
    const how = JSON.parse(r.stderrTail) as { exe: string; s: number; E: number; left: string[] };
    expect(how.exe.startsWith(plant)).toBe(false);
    expect([how.s, how.E, how.left]).toEqual([1, 1, []]);
  });

  test("pinned bash: --noprofile --norc, BASH_ENV and ENV removed: the planted file is not sourced", async () => {
    const env = await plantEverything();
    const sh = join(dir, "hop", "lib", "block.sh");
    writeFileSync(sh, `echo '${KPIS}'\n`);
    const r = await createHomeScriptRunner({ exec: exec(env), cwd: dir, pinned: true })({ block: "b", scriptPath: sh });
    expect(r.ok).toBe(true);
    expect(touched()).toEqual([]);
  });

  test("no root-owned interpreter on PATH: interpreter_not_trusted, and nothing is started", async () => {
    const env = await plantEverything();
    const spawned: string[][] = [];
    const r = await createHomeScriptRunner({ exec: { wrap: (a) => (spawned.push(a), a), env: () => ({ ...env, PATH: plant }) }, cwd: dir, pinned: true })({ block: "b", scriptPath: hopScript() });
    expect(r).toMatchObject({ ok: false, error: "interpreter_not_trusted" });
    expect([spawned, touched()]).toEqual([[], []]);
  });

  test("pinned refuses an extensionless executable (its #! line would look the interpreter up again)", async () => {
    const bin = join(dir, "hop", "lib", "block");
    writeFileSync(bin, `#!/usr/bin/env python3\nprint(1)\n`);
    chmodSync(bin, 0o755);
    expect(await createHomeScriptRunner({ exec: exec({ PATH: SYSTEM_PATH }), cwd: dir, pinned: true })({ block: "b", scriptPath: bin })).toMatchObject({ ok: false, error: "interpreter_not_trusted" });
  });

  test("pinnedCommand: the first root-owned match, by absolute path; a writable directory or file is skipped; root pins nothing", () => {
    const fake = (owned: (p: string) => boolean) => (p: string) => ({ uid: owned(p) ? 0 : 1000, mode: 0o755 });
    const r = pinnedCommand("/hop/a.py", `${plant}:${SYSTEM_PATH}`, { uid: 1000 });
    expect(r.ok && r.command).toMatch(/^'\/(usr\/)?bin\/python3[.\d]*' -s -E '\/hop\/a\.py'$/);
    // the system dir itself made writable to others: skipped
    expect(pinnedCommand("/hop/a.py", SYSTEM_PATH, { uid: 1000, stat: (p) => ({ uid: 0, mode: p.endsWith("bin") ? 0o777 : 0o755 }) }).ok).toBe(false);
    expect(pinnedCommand("/hop/a.py", SYSTEM_PATH, { uid: 1000, stat: fake(() => false) }).ok).toBe(false);
    expect(pinnedCommand("/hop/a.py", SYSTEM_PATH, { uid: 0 }).ok).toBe(false);
    expect(pinnedCommand("/hop/a.py", "relative/bin:", { uid: 1000 }).ok).toBe(false);
  });

  test("scrubForIsolation removes exactly the listed hooks and keeps the rest (PATH stays: see home-isolate.ts)", () => {
    expect(scrubForIsolation({ PATH: "/usr/bin", HOME: "/h", PYTHONPATH: "x", PYTHONHOME: "x", NODE_OPTIONS: "x", NODE_PATH: "x", BASH_ENV: "x", ENV: "x", LD_PRELOAD: "x", LD_LIBRARY_PATH: "x", LD_AUDIT: "x", DYLD_INSERT_LIBRARIES: "x", MLPAL_CREDENTIAL_HELPER: "/s" })).toEqual({ PATH: "/usr/bin", HOME: "/h", MLPAL_CREDENTIAL_HELPER: "/s" });
  });
});

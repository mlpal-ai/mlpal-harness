import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The reaper (process-tree.ts): a host killed outright still ends the commands it started in their own process groups,
 * and only those it had not seen exit; a command meant to outlive it does.
 */
const groupAlive = (pgid: number) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const childrenOf = (pid: number) =>
  Bun.spawnSync(["ps", "-A", "-o", "pid=", "-o", "ppid="])
    .stdout.toString()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter(([, ppid]) => ppid === pid)
    .map(([p]) => p!);
const settle = async (pred: () => boolean, ms: number) => {
  const t0 = Date.now();
  while (!pred() && Date.now() - t0 < ms) await Bun.sleep(50);
  return pred();
};

describe.skipIf(process.platform === "win32")("the reaper", () => {
  test("a SIGKILLed host's commands end: own-group ones by group (TERM, then KILL for one that ignores it), a plain one with everything under it; an outliving one stays", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yodex-reaper-"));
    const script = join(dir, "host.ts");
    writeFileSync(
      script,
      `import { spawnTree } from ${JSON.stringify(join(import.meta.dir, "..", "src", "tools", "process-tree.ts"))};
       const own = spawnTree(["/bin/sh", "-c", "sleep 300 & sleep 300"], { stdio: "ignore" }, "ownGroup");
       const deaf = spawnTree(["/bin/sh", "-c", "trap '' TERM; sleep 300 & wait"], { stdio: "ignore" }, "ownGroup");
       const outlives = spawnTree(["/bin/sh", "-c", "sleep 300"], { stdio: "ignore" }, "outlives");
       const plain = spawnTree(["/bin/sh", "-c", "sleep 300; :"], { stdio: "ignore" }, "plain");
       const done = spawnTree(["/bin/sh", "-c", "exit 0"], { stdio: "ignore" }, "ownGroup");
       await new Promise((r) => done.once("exit", r));
       console.log(JSON.stringify({ own: own.pid, deaf: deaf.pid, outlives: outlives.pid, plain: plain.pid }));
       setInterval(() => {}, 1000);`,
    );
    const host = Bun.spawn(["bun", script], { stdout: "pipe", stderr: "inherit" });
    const { value } = await host.stdout.getReader().read();
    const pids = JSON.parse(new TextDecoder().decode(value!).trim()) as { own: number; deaf: number; outlives: number; plain: number };
    let plainTree: number[] = [];
    try {
      await Bun.sleep(200);
      // the shell and its sleep, in the host's own group
      plainTree = [pids.plain, ...childrenOf(pids.plain)];
      expect(plainTree.length).toBe(2);
      expect([groupAlive(pids.own), groupAlive(pids.deaf), groupAlive(pids.outlives)]).toEqual([true, true, true]);
      host.kill("SIGKILL");
      await host.exited;
      expect(await settle(() => !groupAlive(pids.own), 1500)).toBe(true);
      expect(await settle(() => !plainTree.some(alive), 1500)).toBe(true);
      // TERM is ignored, so it lasts the grace (2 s) and goes with the KILL
      expect(groupAlive(pids.deaf)).toBe(true);
      expect(await settle(() => !groupAlive(pids.deaf), 5000)).toBe(true);
      expect(groupAlive(pids.outlives)).toBe(true);
    } finally {
      for (const p of plainTree) {
        try {
          process.kill(p, "SIGKILL");
        } catch {
          // gone, as it should be
        }
      }
      for (const g of [pids.own, pids.deaf, pids.outlives]) {
        try {
          process.kill(-g, "SIGKILL");
        } catch {
          // gone, as it should be (but the outliving one)
        }
      }
    }
  }, 20_000);

  test("a host that listens starts the reaper before it listens: the first command starts none, and a restart is told", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yodex-reaper-eager-"));
    const script = join(dir, "host.ts");
    writeFileSync(
      script,
      `import { spawnTree, startProcessReaper } from ${JSON.stringify(join(import.meta.dir, "..", "src", "tools", "process-tree.ts"))};
       const reapers = () => Bun.spawnSync(["ps", "-A", "-ww", "-o", "pid=", "-o", "ppid=", "-o", "args="]).stdout.toString().split("\\n")
         .map((l) => l.trim().split(/\\s+/)).filter((f) => Number(f[1]) === process.pid && f.includes("yodex-reaper")).map((f) => Number(f[0]));
       const run = async () => { const c = spawnTree(["/bin/sh", "-c", "exit 0"], { stdio: "ignore" }, "ownGroup"); await new Promise((r) => c.once("exit", r)); };
       let restarts = 0;
       const before = reapers();
       const runs = startProcessReaper({ restarted: () => void restarts++ });
       const eager = reapers();
       await run();
       const afterCommand = reapers();
       const restartsBeforeKill = restarts;
       for (const p of eager) process.kill(p, "SIGKILL");
       const t0 = Date.now();
       while (reapers().length && Date.now() - t0 < 3000) await Bun.sleep(20);
       await Bun.sleep(50);
       await run();
       console.log(JSON.stringify({ runs, before, eager, afterCommand, restartsBeforeKill, restarts, afterRestart: reapers() }));
       for (const p of reapers()) process.kill(p, "SIGKILL");`,
    );
    const host = Bun.spawn(["bun", script], { stdout: "pipe", stderr: "inherit" });
    const out = JSON.parse((await new Response(host.stdout).text()).trim()) as { runs: boolean; before: number[]; eager: number[]; afterCommand: number[]; restartsBeforeKill: number; restarts: number; afterRestart: number[] };
    await host.exited;
    expect(out.runs).toBe(true);
    expect(out.before).toEqual([]);
    expect(out.eager.length).toBe(1);
    expect(out.afterCommand).toEqual(out.eager);
    expect(out.restartsBeforeKill).toBe(0);
    expect(out.restarts).toBe(1);
    expect(out.afterRestart.length).toBe(1);
    expect(out.afterRestart[0]).not.toBe(out.eager[0]);
  }, 20_000);
});

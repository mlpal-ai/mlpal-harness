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
const settle = async (pred: () => boolean, ms: number) => {
  const t0 = Date.now();
  while (!pred() && Date.now() - t0 < ms) await Bun.sleep(50);
  return pred();
};

describe.skipIf(process.platform === "win32")("the reaper", () => {
  test("a SIGKILLed host's own-group commands end (TERM, then KILL for one that ignores it); an outliving one stays", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yodex-reaper-"));
    const script = join(dir, "host.ts");
    writeFileSync(
      script,
      `import { spawnTree } from ${JSON.stringify(join(import.meta.dir, "..", "src", "tools", "process-tree.ts"))};
       const own = spawnTree(["/bin/sh", "-c", "sleep 300 & sleep 300"], { stdio: "ignore" }, "ownGroup");
       const deaf = spawnTree(["/bin/sh", "-c", "trap '' TERM; sleep 300 & wait"], { stdio: "ignore" }, "ownGroup");
       const outlives = spawnTree(["/bin/sh", "-c", "sleep 300"], { stdio: "ignore" }, "outlives");
       const done = spawnTree(["/bin/sh", "-c", "exit 0"], { stdio: "ignore" }, "ownGroup");
       await new Promise((r) => done.once("exit", r));
       console.log(JSON.stringify({ own: own.pid, deaf: deaf.pid, outlives: outlives.pid }));
       setInterval(() => {}, 1000);`,
    );
    const host = Bun.spawn(["bun", script], { stdout: "pipe", stderr: "inherit" });
    const { value } = await host.stdout.getReader().read();
    const pids = JSON.parse(new TextDecoder().decode(value!).trim()) as { own: number; deaf: number; outlives: number };
    try {
      await Bun.sleep(200);
      expect([groupAlive(pids.own), groupAlive(pids.deaf), groupAlive(pids.outlives)]).toEqual([true, true, true]);
      host.kill("SIGKILL");
      await host.exited;
      expect(await settle(() => !groupAlive(pids.own), 1500)).toBe(true);
      // TERM is ignored, so it lasts the grace (2 s) and goes with the KILL
      expect(groupAlive(pids.deaf)).toBe(true);
      expect(await settle(() => !groupAlive(pids.deaf), 5000)).toBe(true);
      expect(groupAlive(pids.outlives)).toBe(true);
    } finally {
      for (const g of [pids.own, pids.deaf, pids.outlives]) {
        try {
          process.kill(-g, "SIGKILL");
        } catch {
          // gone, as it should be (but the outliving one)
        }
      }
    }
  }, 20_000);
});

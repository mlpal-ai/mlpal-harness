import { spawnSync } from "node:child_process";
import { win32 } from "node:path";

/**
 * Stopping a command together with everything it started. POSIX: the command runs as its own process group and the
 * group is signalled. Windows has neither process groups nor signals (Node's and Bun's `kill` there is
 * TerminateProcess on one pid, whatever the signal), so the tree is ended with `taskkill /T /F`, which walks it by
 * parent pid. A process whose parent already exited is no longer in that tree; a job object would hold it, and is
 * the follow-up if verification on Windows shows strays.
 */
export interface ProcessHost {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  kill(pid: number, signal: NodeJS.Signals): void;
  runSync(file: string, args: string[]): void;
}

const systemHost: ProcessHost = {
  platform: process.platform,
  env: process.env,
  kill: (pid, signal) => void process.kill(pid, signal),
  runSync: (file, args) => void spawnSync(file, args, { stdio: "ignore", windowsHide: true, timeout: 10_000 }),
};

/** By full path: a `taskkill` on PATH could be a file the agent wrote into the workspace. */
function taskkillPath(env: ProcessHost["env"]): string {
  return win32.join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32", "taskkill.exe");
}

/** Stop `pid`, a live child not yet reaped, and its descendants. POSIX sends `signal` to its group, else to the pid
 *  alone; Windows always ends them at once, since a console process cannot be asked to stop from outside its console.
 *  No-op when already gone. */
export function killTree(pid: number, signal: "SIGTERM" | "SIGKILL", h: ProcessHost = systemHost): void {
  if (h.platform === "win32") {
    try {
      h.runSync(taskkillPath(h.env), ["/PID", String(pid), "/T", "/F"]);
    } catch {
      // taskkill could not start; the pid alone is still ended below
    }
  } else {
    try {
      h.kill(-pid, signal);
      return;
    } catch {
      // no group: the pid alone
    }
  }
  try {
    h.kill(pid, signal);
  } catch {
    // already gone
  }
}

/** Kill a command's own process group (R22i: what it left in the background must not outlive it). No-op without a
 *  pid, or when the group is already gone. POSIX never falls back to the pid: this runs after the child was reaped,
 *  when its pid may already be someone else's. Windows has no group; the tree is ended while the child still runs. */
export function killProcessGroup(pid: number | undefined, h: ProcessHost = systemHost): void {
  if (pid === undefined) return;
  if (h.platform === "win32") return killTree(pid, "SIGKILL", h);
  try {
    h.kill(-pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** How a spawned command relates to the engine: `plain` dies with it; `ownGroup` is stopped whole by `killTree`;
 *  `outlives` keeps running after the engine exits (a durable monitor) and is stopped whole too. */
export type SpawnTie = "plain" | "ownGroup" | "outlives";

/** Spawn options for `tie`. POSIX: its own process group, so `killTree` reaches what it started. Windows has no group
 *  (the tree is walked instead) and `detached` there takes the child out of the engine's kill-on-close job, so only a
 *  child meant to outlive the engine has it; every child is hidden, since an engine started without a console would
 *  otherwise open a console window for each command. */
export function treeSpawnOptions(tie: SpawnTie, platform: NodeJS.Platform = process.platform): { detached?: true; windowsHide?: true } {
  if (platform === "win32") return tie === "outlives" ? { detached: true, windowsHide: true } : { windowsHide: true };
  return tie === "plain" ? {} : { detached: true };
}

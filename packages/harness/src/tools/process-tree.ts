import { type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptions, type SpawnOptionsWithoutStdio, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { win32 } from "node:path";
import { commandShell } from "./shell";

/**
 * Stopping a command together with everything it started. POSIX: the command runs as its own process group and the
 * group is signalled. Windows has neither process groups nor signals (Node's and Bun's `kill` there is
 * TerminateProcess on one pid, whatever the signal), so the tree is ended with `taskkill /T /F`, which walks it by
 * parent pid. A process whose parent already exited is no longer in that tree, and under Git Bash that is the usual
 * case, not a race: a foreground command (`sleep 600` after `server &`) runs through an exec whose Windows parent is
 * gone at once (measured on Windows Server 2025 with Git 2.56, 2026-12-15). So every command spawned on Windows
 * carries a mark in its environment (TREE_MARK), which every Git Bash process it starts inherits, and the kill ends
 * the marked ones through Git Bash's own process table after taskkill has ended the native tree.
 */
export interface ProcessHost {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  kill(pid: number, signal: NodeJS.Signals): void;
  runSync(file: string, args: string[]): void;
  /** Git Bash's bash.exe, or null when there is none (then nothing marked can be running). */
  gitBash(): string | null;
}

const systemHost: ProcessHost = {
  platform: process.platform,
  env: process.env,
  kill: (pid, signal) => void process.kill(pid, signal),
  runSync: (file, args) => void spawnSync(file, args, { stdio: "ignore", windowsHide: true, timeout: 10_000 }),
  gitBash: () => {
    const shell = commandShell();
    return shell.ok ? shell.path : null;
  },
};

/** The environment variable that marks a command's processes on Windows; its value is unique per spawn. */
export const TREE_MARK = "YODEX_TREE_MARK";
/** Each live Windows command's mark, by the pid spawn returned. */
const marks = new Map<number, string>();
/** Ends every Git Bash process whose environment holds `TREE_MARK=$1` (an exec'd process keeps its MSYS pid). */
const SWEEP = `for d in /proc/[0-9]*; do grep -qxz "${TREE_MARK}=$1" "$d/environ" 2>/dev/null && kill -9 "\${d#/proc/}" 2>/dev/null; done; exit 0`;

function sweepMarked(pid: number, h: ProcessHost): void {
  const mark = marks.get(pid);
  if (mark === undefined) return;
  const bash = h.gitBash();
  if (bash === null) return;
  try {
    h.runSync(bash, ["-c", SWEEP, "yodex-tree-sweep", mark]);
  } catch {
    // Git Bash could not start; taskkill has already ended what it could reach
  }
}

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
    // after taskkill, which reaches native children only while their parents live
    sweepMarked(pid, h);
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

/** End a live command spawned by spawnTree. POSIX: the command's own process (its group, if it has one, is the
 *  caller's to end). Windows: always the tree and its marked Git Bash processes, since the process spawned is Git's
 *  bash.exe wrapper and ending it alone leaves the shell and all it started running (measured 2026-12-15). */
export function stopCommand(child: ChildProcess, h: ProcessHost = systemHost): void {
  if (h.platform === "win32" && child.pid !== undefined) killTree(child.pid, "SIGKILL", h);
  else child.kill("SIGKILL");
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

/** Spawn a command so `killTree` can stop it whole: `treeSpawnOptions(tie)`, and on Windows the command's mark in its
 *  environment (`options.env`, else this process's). The mark is forgotten once the command has exited and its own
 *  exit handlers have run. */
export function spawnTree(argv: readonly string[], options: SpawnOptionsWithoutStdio, tie: SpawnTie, platform?: NodeJS.Platform): ChildProcessWithoutNullStreams;
export function spawnTree(argv: readonly string[], options: SpawnOptions, tie: SpawnTie, platform?: NodeJS.Platform): ChildProcess;
export function spawnTree(argv: readonly string[], options: SpawnOptions, tie: SpawnTie, platform: NodeJS.Platform = process.platform): ChildProcess {
  const opts = { ...options, ...treeSpawnOptions(tie, platform) };
  if (platform !== "win32") return spawn(argv[0]!, argv.slice(1), opts);
  const mark = randomUUID();
  const child = spawn(argv[0]!, argv.slice(1), { ...opts, env: { ...(options.env ?? process.env), [TREE_MARK]: mark } });
  const pid = child.pid;
  if (pid !== undefined) {
    marks.set(pid, mark);
    child.once("exit", () => setImmediate(() => marks.delete(pid)));
  }
  return child;
}

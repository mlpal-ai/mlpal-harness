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

/**
 * The engine's stand-in for after it is gone. Its exit path ends the commands it started (BackgroundTasks.killAll), but
 * nothing in-process runs after a SIGKILL or the OOM killer, and a command in its own process group is out of reach of
 * whatever ends the engine's group (Ctrl-C, a desktop app's group kill): it ran on with no one left to stop it. So one
 * small shell per engine, in a group of its own so that whatever ends the engine's group does not end it first, reads a
 * register on its stdin: "+ <id>" when a command starts, "- <id>" when it exits. Only this process holds the write end,
 * and never closes it; the system closes it when this process ends, however it ends, and the shell then stops what is
 * still registered, TERM first and KILL `REAP_GRACE_S` later: on POSIX a command in its own group (`g<pgid>`) by its
 * group, and a `plain` one (`p<pid>`: a foreground Bash call, kept in the engine's group so Ctrl-C and a prompt on
 * /dev/tty reach it as in a shell) with every process under it, read from `ps` at that moment; on Windows `taskkill /T
 * /F` and the marked Git Bash processes, as killTree does (no job object holds a command under a terminal's `npx yodex`).
 * A plain command needs it as much: whatever ends only the engine (SIGKILL, the OOM killer) leaves it running, and the
 * engine's exit path ends background work only.
 *
 * It acts within milliseconds of the death, while each id still names the command (POSIX does not reuse a group's id
 * while any member lives, nor a pid before its parent has reaped it), so no record outlives the engine and no start time
 * needs checking, as a record on disk swept at the next start would. A command meant to outlive the engine (`outlives`)
 * is never registered.
 */
const REAP_GRACE_S = 2;
const REAP_REGISTER = `live=" "
while read -r op id; do
  case $op in
    +) live="$live$id " ;;
    -) case $live in *" $id "*) live="\${live%% $id *} \${live#* $id }" ;; esac ;;
  esac
done
[ "$live" = " " ] && exit 0
`;
// dash's kill takes a group only as `-s SIG -- -id` (measured: `kill -TERM -- -id` is "Illegal number"). A plain
// command's tree is read once, before the TERM: a process the TERM ends takes its children's parent link with it.
const REAP_POSIX = `${REAP_REGISTER}snap=$(ps -A -o pid= -o ppid= 2>/dev/null)
tree() { echo "$1"; for c in $(printf '%s\n' "$snap" | awk -v p="$1" '$2 == p { print $1 }'); do tree "$c"; done; }
groups=""; pids=""
for e in $live; do case $e in g*) groups="$groups \${e#g}" ;; p*) pids="$pids $(tree "\${e#p}")" ;; esac; done
for g in $groups; do kill -s TERM -- "-$g" 2>/dev/null; done
[ -n "$pids" ] && kill -s TERM $pids 2>/dev/null
sleep ${REAP_GRACE_S}
for g in $groups; do kill -s KILL -- "-$g" 2>/dev/null; done
[ -n "$pids" ] && kill -s KILL $pids 2>/dev/null
exit 0`;
/** Each id is `<pid>:<mark>`; $1 is taskkill's full path. */
const REAP_WIN32 = `${REAP_REGISTER}for e in $live; do
  "$1" /PID "\${e%%:*}" /T /F >/dev/null 2>&1
  m=\${e#*:}
  for d in /proc/[0-9]*; do grep -qxz "${TREE_MARK}=$m" "$d/environ" 2>/dev/null && kill -9 "\${d#/proc/}" 2>/dev/null; done
done
exit 0`;

/** The ids the reaper holds, so a reaper started again (the first one was ended) is given them all. */
const reaped = new Set<string>();
type Reaper = { write(line: string): void };
let reaper: Reaper | null | undefined;
/** Reapers started in this process; a second one is a restart. */
let reapersStarted = 0;

export interface ReaperHooks {
  /** A reaper is about to start again after the one before it ended. On Windows it inherits every socket this process
   *  has open at that moment (see startProcessReaper), so a host that listens says how many it had. */
  restarted?: () => void;
}
let reaperHooks: ReaperHooks = {};

/**
 * Start the reaper now rather than at the first command. A host that listens calls this before it listens: on Windows a
 * child inherits every inheritable handle of its parent (CreateProcess with bInheritHandles), and Bun before 1.4 makes
 * its sockets inheritable (oven-sh/bun#36936), so a reaper started by the first command, which runs for the engine's
 * life, kept every connection open at that moment. The browser went on reusing those after Bun's idle close, which never
 * reached it, until its six connections to the engine all hung (measured on Windows, 0.12.4). Lazy start stays the
 * default for a host that never listens. `hooks`, when given, replace the ones before. Returns whether a reaper runs
 * (false: no shell to run it in).
 */
export function startProcessReaper(hooks?: ReaperHooks): boolean {
  if (hooks) reaperHooks = hooks;
  if (reaper === undefined) reaper = startReaper();
  return reaper !== null;
}

function reaperWrite(line: string): void {
  // a reaper started now is given the whole register, this change included
  if (reaper === undefined) reaper = startReaper();
  else reaper?.write(line);
}

/** Bun's own spawn: its pipe takes a write at once (flush), where node:child_process's queues it for a later turn of
 *  the event loop, so a SIGKILL in between would leave the command unregistered (measured with a kill right after the
 *  spawn: leaked in two of three tries). */
function startReaper(): Reaper | null {
  if (reapersStarted++ > 0) reaperHooks.restarted?.();
  const win = process.platform === "win32";
  const shell = win ? systemHost.gitBash() : "/bin/sh";
  if (shell === null) return null;
  let proc: Bun.Subprocess<"pipe", "ignore", "ignore">;
  try {
    proc = Bun.spawn([shell, "-c", win ? REAP_WIN32 : REAP_POSIX, "yodex-reaper", ...(win ? [taskkillPath(process.env).replaceAll("\\", "/")] : [])], {
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
      windowsHide: true,
      // Git Bash would rewrite taskkill's /PID, /T and /F as paths
      ...(win ? { env: { ...process.env, MSYS2_ARG_CONV_EXCL: "*" } } : { cwd: "/" }),
    });
  } catch {
    return null;
  }
  const self: Reaper = {
    write(line) {
      try {
        proc.stdin.write(line);
        void proc.stdin.flush();
      } catch {
        // ended; its exit below starts the next one at the next change
      }
    },
  };
  void proc.exited.then(() => {
    if (reaper === self) reaper = undefined;
  });
  proc.unref();
  proc.stdin.unref();
  for (const id of reaped) self.write(`+ ${id}\n`);
  return self;
}

function reap(id: string): void {
  reaped.add(id);
  reaperWrite(`+ ${id}\n`);
}

function unreap(id: string): void {
  if (!reaped.delete(id)) return;
  reaperWrite(`- ${id}\n`);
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
  if (platform !== "win32") return reaping(spawn(argv[0]!, argv.slice(1), opts), tie);
  const mark = randomUUID();
  const child = spawn(argv[0]!, argv.slice(1), { ...opts, env: { ...(options.env ?? process.env), [TREE_MARK]: mark } });
  const pid = child.pid;
  if (pid !== undefined) {
    marks.set(pid, mark);
    child.once("exit", () => setImmediate(() => marks.delete(pid)));
  }
  return reaping(child, tie, mark);
}

/** Registers `child` with the reaper until it exits, when the engine's death would otherwise leave it running. */
function reaping<C extends ChildProcess>(child: C, tie: SpawnTie, mark?: string): C {
  const pid = child.pid;
  const win = process.platform === "win32";
  if (pid === undefined || tie === "outlives") return child;
  const id = win ? `${pid}:${mark ?? ""}` : `${tie === "plain" ? "p" : "g"}${pid}`;
  reap(id);
  child.once("exit", () => unreap(id));
  return child;
}

/**
 * The shell and stopping commands on Windows, tested on Linux by injecting the platform: a fake file system for
 * finding the shell and a fake process runner. None of this has run on Windows; what it cannot prove is in
 * mlpal-tracker curated/programs/desktop-apps/WINDOWS-VERIFY-2026-12-14.md.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { killProcessGroup, killTree, type ProcessHost, spawnTree, stopCommand, TREE_MARK, treeSpawnOptions } from "../src/tools/process-tree";
import { resolveShell, type ShellHost, useShellHost } from "../src/tools/shell";

const WIN_ENV = { ProgramFiles: "C:\\Program Files", ProgramW6432: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\Ana\\AppData\\Local", SystemRoot: "C:\\Windows" };

function winShellHost(files: string[], opts: { env?: Record<string, string>; git?: string } = {}): ShellHost & { whiches: string[] } {
  const whiches: string[] = [];
  return {
    platform: "win32",
    env: { ...WIN_ENV, ...opts.env },
    isFile: (p) => files.includes(p),
    which: (name) => {
      whiches.push(name);
      return name === "git" ? (opts.git ?? null) : name === "bash" ? "C:\\Windows\\System32\\bash.exe" : null;
    },
    whiches,
  };
}

describe("the shell for commands", () => {
  test("POSIX keeps /bin/bash", () => {
    expect(resolveShell({ platform: "linux", env: {}, isFile: () => false, which: () => null })).toEqual({ ok: true, path: "/bin/bash" });
    expect(resolveShell({ platform: "darwin", env: {}, isFile: () => false, which: () => null })).toEqual({ ok: true, path: "/bin/bash" });
  });

  test("Windows finds Git for Windows' bash: machine-wide, then per-user", () => {
    expect(resolveShell(winShellHost(["C:\\Program Files\\Git\\bin\\bash.exe"]))).toEqual({ ok: true, path: "C:\\Program Files\\Git\\bin\\bash.exe" });
    expect(resolveShell(winShellHost(["C:\\Users\\Ana\\AppData\\Local\\Programs\\Git\\bin\\bash.exe"]))).toEqual({ ok: true, path: "C:\\Users\\Ana\\AppData\\Local\\Programs\\Git\\bin\\bash.exe" });
  });

  test("Windows finds Git Bash beside a git on PATH (cmd\\git.exe or mingw64\\bin\\git.exe)", () => {
    expect(resolveShell(winShellHost(["D:\\tools\\Git\\bin\\bash.exe"], { git: "D:\\tools\\Git\\cmd\\git.exe" }))).toEqual({ ok: true, path: "D:\\tools\\Git\\bin\\bash.exe" });
    expect(resolveShell(winShellHost(["D:\\tools\\Git\\bin\\bash.exe"], { git: "D:\\tools\\Git\\mingw64\\bin\\git.exe" }))).toEqual({ ok: true, path: "D:\\tools\\Git\\bin\\bash.exe" });
  });

  test("never WSL's bash.exe from PATH, even when it is the only bash; the error says what to install", () => {
    const h = winShellHost(["C:\\Windows\\System32\\bash.exe"]);
    const r = resolveShell(h);
    expect(r.ok).toBe(false);
    expect(h.whiches).not.toContain("bash");
    if (!r.ok) {
      expect(r.error).toContain("Install Git for Windows from https://git-scm.com/download/win");
      expect(r.error).toContain("YODEX_GIT_BASH");
      expect(r.error).toContain("C:\\Program Files\\Git\\bin\\bash.exe");
    }
  });

  test("YODEX_GIT_BASH wins when it names a file, and is refused when it names nothing or WSL's launcher", () => {
    expect(resolveShell(winShellHost(["E:\\msys64\\usr\\bin\\bash.exe", "C:\\Program Files\\Git\\bin\\bash.exe"], { env: { YODEX_GIT_BASH: "E:\\msys64\\usr\\bin\\bash.exe" } }))).toEqual({ ok: true, path: "E:\\msys64\\usr\\bin\\bash.exe" });
    const missing = resolveShell(winShellHost(["C:\\Program Files\\Git\\bin\\bash.exe"], { env: { YODEX_GIT_BASH: "E:\\nope\\bash.exe" } }));
    expect(missing).toEqual({ ok: false, error: expect.stringContaining("E:\\nope\\bash.exe, which is not a file") });
    const wsl = resolveShell(winShellHost(["C:\\Windows\\System32\\bash.exe"], { env: { YODEX_GIT_BASH: "c:\\windows\\system32\\bash.exe" } }));
    expect(wsl).toEqual({ ok: false, error: expect.stringContaining("WSL's launcher") });
  });

  describe("every command path refuses with the same message when there is no shell", () => {
    let restore: () => void = () => {};
    afterEach(() => restore());

    test("Bash, Bash in the background and Monitor return the error; nothing is spawned", async () => {
      restore = useShellHost(winShellHost([]));
      const { bashTool, monitorTool } = await import("../src/tools/builtin/bash");
      const ctx = { cwd: tmpdir(), sessionId: "s-win" } as never;
      for (const r of [
        await bashTool.call({ command: "echo hi" }, ctx),
        await bashTool.call({ command: "sleep 1", run_in_background: true }, ctx),
        await monitorTool.call({ command: "echo hi" }, ctx),
      ]) {
        expect(r.isError).toBe(true);
        expect(String(r.content)).toContain("Shell commands need Git Bash on Windows");
      }
    });

    test("a verifier fails with it; a hook is skipped and says why in the log", async () => {
      restore = useShellHost(winShellHost([]));
      const { commandVerifier } = await import("../src/verifiers/command");
      const { CommandHook } = await import("../src/hooks/engine");
      const verdict = await commandVerifier({ command: "true" }).run({ event: "Stop" } as never, { cwd: tmpdir(), sessionId: "s" } as never);
      expect(JSON.stringify(verdict)).toContain("Shell commands need Git Bash on Windows");
      const warned: unknown[] = [];
      const logger = { warn: (...a: unknown[]) => warned.push(a), info: () => {}, error: () => {}, debug: () => {}, child: () => logger } as never;
      expect(await new CommandHook("h", ["PreToolUse"], "exit 2", { logger }).run({ event: "PreToolUse" } as never, { cwd: tmpdir(), sessionId: "s" } as never)).toEqual({});
      expect(JSON.stringify(warned)).toContain("command hook not run: no shell");
    });
  });
});

function fakeProcesses(platform: NodeJS.Platform, opts: { groupGone?: boolean; gitBash?: string | null } = {}): ProcessHost & { calls: string[] } {
  const calls: string[] = [];
  return {
    platform,
    env: { SystemRoot: "C:\\Windows" },
    kill: (pid, signal) => {
      calls.push(`kill ${pid} ${signal}`);
      if (pid < 0 && opts.groupGone) throw new Error("ESRCH");
    },
    runSync: (file, args) => void calls.push([file, ...args].join(" ")),
    gitBash: () => (opts.gitBash === undefined ? "C:\\Program Files\\Git\\bin\\bash.exe" : opts.gitBash),
    calls,
  };
}

/** A live command spawned as on Windows, and the mark it was given (it prints it, then waits to be ended). */
async function markedChild(): Promise<{ child: ReturnType<typeof spawnTree>; pid: number; mark: string }> {
  const child = spawnTree(["/bin/sh", "-c", `printf %s "$${TREE_MARK}"; exec sleep 10`], {}, "ownGroup", "win32");
  const mark = await new Promise<string>((r) => child.stdout.once("data", (d: Buffer) => r(d.toString())));
  return { child, pid: child.pid!, mark };
}

describe("stopping a command and what it started", () => {
  test("POSIX signals the group, and the pid only when the group is gone", () => {
    const h = fakeProcesses("linux");
    killTree(42, "SIGTERM", h);
    expect(h.calls).toEqual(["kill -42 SIGTERM"]);
    const gone = fakeProcesses("darwin", { groupGone: true });
    killTree(42, "SIGKILL", gone);
    expect(gone.calls).toEqual(["kill -42 SIGKILL", "kill 42 SIGKILL"]);
  });

  test("Windows ends the tree with System32's taskkill by full path, then the pid", () => {
    const h = fakeProcesses("win32");
    killTree(42, "SIGTERM", h);
    expect(h.calls).toEqual(["C:\\Windows\\System32\\taskkill.exe /PID 42 /T /F", "kill 42 SIGTERM"]);
  });

  test.skipIf(process.platform === "win32")("Windows: a command carries a fresh mark, and the kill sweeps Git Bash's processes for it after taskkill", async () => {
    const a = await markedChild();
    const b = await markedChild();
    expect(a.mark).toMatch(/^[0-9a-f-]{36}$/);
    expect(b.mark).not.toBe(a.mark);
    const h = fakeProcesses("win32");
    killTree(a.pid, "SIGKILL", h);
    expect(h.calls[0]).toBe(`C:\\Windows\\System32\\taskkill.exe /PID ${a.pid} /T /F`);
    expect(h.calls[1]).toStartWith("C:\\Program Files\\Git\\bin\\bash.exe -c for d in /proc/[0-9]*;");
    expect(h.calls[1]).toContain(`grep -qxz "${TREE_MARK}=$1"`);
    expect(h.calls[1]).toEndWith(` yodex-tree-sweep ${a.mark}`);
    expect(h.calls[2]).toBe(`kill ${a.pid} SIGKILL`);
    // the mark is forgotten once the command has exited and its exit handlers have run
    for (const { child } of [a, b]) {
      child.kill("SIGKILL");
      await new Promise((r) => child.once("close", r));
    }
    await new Promise((r) => setImmediate(r));
    const later = fakeProcesses("win32");
    killTree(a.pid, "SIGKILL", later);
    expect(later.calls).toHaveLength(2);
  });

  test("Windows: no sweep without a mark (a pid we did not spawn) or without Git Bash", () => {
    const h = fakeProcesses("win32");
    killTree(99_999_999, "SIGKILL", h);
    expect(h.calls.map((c) => c.split(" ")[0])).toEqual(["C:\\Windows\\System32\\taskkill.exe", "kill"]);
  });

  test("stopCommand: Windows ends the tree, not Git's wrapper alone; POSIX ends the command's process", () => {
    const killed: string[] = [];
    const child = { pid: 42, kill: (sig: string) => void killed.push(sig) } as unknown as Parameters<typeof stopCommand>[0];
    const win = fakeProcesses("win32");
    stopCommand(child, win);
    expect(win.calls).toEqual(["C:\\Windows\\System32\\taskkill.exe /PID 42 /T /F", "kill 42 SIGKILL"]);
    expect(killed).toEqual([]);
    const posix = fakeProcesses("linux");
    stopCommand(child, posix);
    expect(posix.calls).toEqual([]);
    expect(killed).toEqual(["SIGKILL"]);
  });

  test.skipIf(process.platform === "win32")("POSIX: spawnTree adds no mark and keeps the group options", async () => {
    const child = spawnTree(["/bin/sh", "-c", `printf %s "\${${TREE_MARK}-unset}"`], {}, "ownGroup", "linux");
    let out = "";
    child.stdout.on("data", (d: Buffer) => void (out += d.toString()));
    await new Promise((r) => child.once("close", r));
    expect(out).toBe("unset");
  });

  test("killProcessGroup never falls back to a reaped pid on POSIX; on Windows it ends the tree", () => {
    const posixGone = fakeProcesses("linux", { groupGone: true });
    killProcessGroup(42, posixGone);
    expect(posixGone.calls).toEqual(["kill -42 SIGKILL"]);
    const win = fakeProcesses("win32");
    killProcessGroup(42, win);
    expect(win.calls[0]).toBe("C:\\Windows\\System32\\taskkill.exe /PID 42 /T /F");
    killProcessGroup(undefined, win);
    expect(win.calls).toHaveLength(2);
  });

  test("spawn options: a process group on POSIX; hidden on Windows, detached only to outlive the engine", () => {
    expect(treeSpawnOptions("plain", "linux")).toEqual({});
    expect(treeSpawnOptions("ownGroup", "linux")).toEqual({ detached: true });
    expect(treeSpawnOptions("outlives", "darwin")).toEqual({ detached: true });
    expect(treeSpawnOptions("plain", "win32")).toEqual({ windowsHide: true });
    expect(treeSpawnOptions("ownGroup", "win32")).toEqual({ windowsHide: true });
    expect(treeSpawnOptions("outlives", "win32")).toEqual({ detached: true, windowsHide: true });
  });
});

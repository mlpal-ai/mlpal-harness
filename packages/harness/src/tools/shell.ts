import { statSync } from "node:fs";
import { win32 } from "node:path";
import { hostEnvName } from "../host";

/**
 * The shell every command runs in: Bash, background tasks and monitors, hooks, verifiers, home scripts. The tools,
 * the prompts and the permission rules are written for bash, so on Windows the engine runs Git for Windows' bash and
 * nothing else. `bash.exe` from PATH is never taken: on most Windows machines that is WSL's launcher in System32,
 * which runs the command in a Linux distribution with other paths, other files and other quoting. A person with a
 * bash elsewhere (MSYS2, a portable Git) names it in YODEX_GIT_BASH.
 */
export interface ShellHost {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  isFile(path: string): boolean;
  /** The first `name` on PATH, as the OS would run it, or null. */
  which(name: string): string | null;
}

export type ShellResolution = { ok: true; path: string } | { ok: false; error: string };

const POSIX_BASH = "/bin/bash";

const systemHost: ShellHost = {
  platform: process.platform,
  env: process.env,
  isFile: (p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
  which: (name) => Bun.which(name),
};

/** The Git for Windows roots to look in, in order: the machine-wide installs, then the per-user one. */
function gitRoots(env: ShellHost["env"]): string[] {
  const roots = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"]].filter((d): d is string => Boolean(d)).map((d) => win32.join(d, "Git"));
  if (env.LOCALAPPDATA) roots.push(win32.join(env.LOCALAPPDATA, "Programs", "Git"));
  return [...new Set(roots)];
}

/** A Git for Windows root from the `git` on PATH: `<root>\cmd\git.exe`, or `<root>\mingw64\bin\git.exe`. */
function rootsFromGit(git: string): string[] {
  const dir = win32.dirname(git);
  return [win32.dirname(dir), win32.dirname(win32.dirname(dir))];
}

function isSystem32(path: string, env: ShellHost["env"]): boolean {
  const systemRoot = (env.SystemRoot ?? env.windir ?? "C:\\Windows").toLowerCase();
  return win32.resolve(path).toLowerCase().startsWith(`${win32.join(systemRoot, "System32").toLowerCase()}\\`);
}

export function resolveShell(host: ShellHost = systemHost): ShellResolution {
  if (host.platform !== "win32") return { ok: true, path: POSIX_BASH };
  const envName = hostEnvName("GIT_BASH");
  const named = host.env[envName];
  if (named) {
    if (isSystem32(named, host.env)) return { ok: false, error: `${envName} names ${named}, which is WSL's launcher, not Git Bash. Point it at Git for Windows' bin\\bash.exe.` };
    return host.isFile(named) ? { ok: true, path: named } : { ok: false, error: `${envName} names ${named}, which is not a file. Point it at Git for Windows' bin\\bash.exe.` };
  }
  const git = host.which("git");
  const roots = [...gitRoots(host.env), ...(git ? rootsFromGit(git) : [])];
  const candidates = [...new Set(roots.map((r) => win32.join(r, "bin", "bash.exe")))];
  const found = candidates.find((c) => host.isFile(c));
  if (found) return { ok: true, path: found };
  return {
    ok: false,
    error:
      "Shell commands need Git Bash on Windows, and it was not found. Install Git for Windows from https://git-scm.com/download/win " +
      `(the default options are fine) and start again, or set ${envName} to the full path of its bin\\bash.exe. ` +
      `Looked in: ${candidates.join(", ")}.`,
  };
}

let host: ShellHost = systemHost;
let resolved: ShellResolution | undefined;

/** The shell for this process, resolved once: an install made while the engine runs is seen at its next start. */
export function commandShell(): ShellResolution {
  resolved ??= resolveShell(host);
  return resolved;
}

/** Test seam: resolve against `h` until the returned function restores the system's host. */
export function useShellHost(h: ShellHost): () => void {
  host = h;
  resolved = undefined;
  return () => {
    host = systemHost;
    resolved = undefined;
  };
}

export class ShellUnavailableError extends Error {}

/** `bash -c <script>` for the resolved shell. Throws ShellUnavailableError, whose message says what to install. */
export function shellArgv(script: string): string[] {
  const shell = commandShell();
  if (!shell.ok) throw new ShellUnavailableError(shell.error);
  return [shell.path, "-c", script];
}

import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { rootOwnedReadOnly } from "./home-trust";

/**
 * W3-1, HOP 0.2.9 review T1: a vendored HOP is trusted because its files are root's, so the code a vendored home script
 * starts with must be root's too. Its interpreter is looked up only in PATH entries that are root-owned and not group-
 * or other-writable, the resolved file passing the same test, and run by absolute path; no such interpreter is a
 * refusal (`interpreter_not_trusted`), never a fallback. The interpreter runs without the person's hooks: Python with
 * `-s -E` (no user site-packages, no `PYTHON*` variable: a `.pth`, `usercustomize.py` or `PYTHONPATH` module never
 * runs; the script's own directory stays importable, and it is root's), bash with `--noprofile --norc`, and the
 * variables below are removed from the script's environment.
 *
 * NOT CLOSED HERE: the commands a vendored script itself starts (the MLPal HOP's `mlpal`) still resolve from the
 * session's PATH. In the workspace image that is a person-writable CLI (`~/.venv/bin/mlpal`), the same exposure every
 * CLI call the agent makes already has. The closure is a root-owned CLI in the image and a pinned PATH for vendored
 * scripts (a recorded follow-up). A `--hop <dir>` HOP (the person's own) runs as it did, unpinned.
 */

/** The interpreters a pinned home script may name, by extension, with the flags that keep the person's hooks out. An
 *  extensionless executable is not run pinned: its `#!` line (often `/usr/bin/env python3`) would look the interpreter
 *  up on PATH again. */
const PINNED: Readonly<Record<string, { name: string; flags: readonly string[] }>> = {
  ".py": { name: "python3", flags: ["-s", "-E"] },
  ".sh": { name: "bash", flags: ["--noprofile", "--norc"] },
};

/** Removed from a pinned script's environment: what makes an interpreter, the dynamic loader or a shell run code the
 *  person or the agent can write, before or around the script. */
export const ISOLATION_SCRUB: readonly (string | RegExp)[] = [/^PYTHON/, "NODE_OPTIONS", "NODE_PATH", "BASH_ENV", "ENV", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", /^DYLD_/];

export function scrubForIsolation(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (!ISOLATION_SCRUB.some((r) => (typeof r === "string" ? r === k : r.test(k)))) out[k] = v;
  return out;
}

export interface PinOptions {
  /** This process's uid; default process.getuid(). As root, ownership says nothing: nothing is pinned. */
  uid?: number;
  stat?: (path: string) => { uid: number; mode: number };
}

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The shell line that runs `scriptPath` with a pinned interpreter found on `path`, or why there is none. */
export function pinnedCommand(scriptPath: string, path: string | undefined, opts: PinOptions = {}): { ok: true; command: string; interpreter: string } | { ok: false; detail: string } {
  const pin = PINNED[extname(scriptPath)];
  if (!pin) return { ok: false, detail: "a vendored home script runs pinned only as a .py or a .sh file" };
  const uid = opts.uid ?? process.getuid?.();
  if (uid === undefined || uid === 0) return { ok: false, detail: "ownership cannot pin an interpreter here (no uid, or running as root)" };
  const stat = opts.stat ?? ((p: string) => statSync(p));
  for (const dir of (path ?? "").split(":")) {
    if (!isAbsolute(dir)) continue;
    let real: string;
    try {
      real = realpathSync(join(dir, pin.name));
      accessSync(real, constants.X_OK);
      if (!rootOwnedReadOnly(stat(dir)) || !rootOwnedReadOnly(stat(real))) continue;
    } catch {
      continue;
    }
    return { ok: true, interpreter: real, command: [quote(real), ...pin.flags, quote(scriptPath)].join(" ") };
  }
  return { ok: false, detail: `no ${pin.name} on PATH in a root-owned, read-only directory` };
}

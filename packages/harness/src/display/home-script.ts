import type { ChildProcess } from "node:child_process";
import { extname } from "node:path";
import { HOME_LIMITS, SYSTEM, type HomeBlockNeed, type HomeRefreshError } from "@mlpal/harness-protocol";
import { createPolicy } from "../permission/engine";
import { type HomeToolCall, scriptCommand } from "../profile/ui";
import { type PinOptions, pinnedCommand, scrubForIsolation } from "./home-isolate";
import { spawnTree } from "../tools/process-tree";
import { shellArgv } from "../tools/shell";
import { type ExecPolicy, killProcessGroup, leaseFor } from "../tools/types";

/**
 * W3-1: running one home script (WAVE-3-HOP-SHAPED-HOME §2, "Scripts are author code, like hooks"). A script is the
 * HOP author's code running in the person's workspace, so it takes the path every command of a session takes: the
 * session's ExecPolicy (the OS sandbox's wrap, when one confines, and the environment a command gets, through a lease),
 * `bash -c` as Bash, hooks and verifiers spawn, always in its own process group (so a kill reaches what it left
 * in the background, under any sandbox). Before it starts,
 * the HOP's deny rules and the engine's hard denials judge its command line exactly as they judge a Bash call; there is
 * no one to ask, so anything short of an allow-or-run is a refusal (`denied`).
 *
 * Bounded: 10 s of wall time and 256 KiB of stdout, past either the process group is killed; so is it when `signal`
 * aborts (no one waits for it any more: its connections closed, or the serve stops). Never throws.
 */

export interface HomeScript {
  /** The block id, for the log. */
  block: string;
  /** Absolute path inside the HOP's directory (the loader checked it); absent for a tool block. */
  scriptPath?: string;
  /** 0.37.0: a tool block's call (home-tool.ts); a script runner refuses it as `not_started`. */
  tool?: HomeToolCall;
  /** Aborting it kills the script's process group; the outcome is `cancelled`. */
  signal?: AbortSignal;
  /** 0.41.0 (protocol home-needs.ts): what the script reads on stdin, the block's platform source as the engine read
   *  it; absent: stdin is closed (/dev/null). */
  stdin?: string;
}

export type ScriptOutcome =
  | { ok: true; stdout: string; ms: number; stderrBytes: number; stderrTail: string }
  | {
      ok: false;
      error: Exclude<HomeRefreshError, "not_json" | "invalid_block"> | "cancelled";
      detail: string;
      ms: number;
      exitCode?: number;
      stderrBytes: number;
      stderrTail: string;
      /** With `trust_lost` (0.39.0): the digest of what changed. */
      trustDigest?: string;
      /** What the host found missing for this run (HomePython's `need`): the resolver shows the block's `needs`, not a
       *  bare exit code. */
      needs?: HomeBlockNeed[];
    };

export type HomeScriptRunner = (script: HomeScript) => Promise<ScriptOutcome>;

/**
 * How the host starts a `.py` script where `python3` on PATH is not a Python (on Windows it is usually the Store's
 * stub, which opens the Store or prints a hint and exits non-zero):
 * - `argv`: an interpreter the host vouches for, with its leading arguments, runs the script instead;
 * - `missing`: the host has none; `python3` runs as before, and a run that fails to start or exits non-zero says this
 *   too, so the failure names what is missing rather than only an exit code. With `need`, what would meet it (a CLI the
 *   host can install): such a failure carries it as `needs`, which the home draws as the block's need (Windows, 17 Dec:
 *   "exit_code 49" was all the log and the page said, the Store's stub's exit).
 */
export type HomePython = { argv: readonly [string, ...string[]] } | { missing: string; need?: HomeBlockNeed };

export interface HomeScriptRunnerOptions {
  /** Required: without it a child would inherit the engine's own environment, which no HOP code may see. */
  exec: ExecPolicy;
  /** Where the script runs: the workspace root, as a session's commands. */
  cwd: string;
  /** The session's folders (the hard denials' rm -rf guard reads them). */
  roots?: readonly string[];
  /** The deny rules a session of this HOP enforces (the HOP's, then settings', lockedDenyUnion). */
  deny?: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  /** A vendored HOP's scripts (home-isolate.ts): the interpreter pinned to a root-owned one and run without the
   *  person's hooks. Off for a `--hop <dir>` HOP, the person's own. */
  pinned?: boolean;
  /** Test seam for the pin's ownership checks. */
  pin?: PinOptions;
  /** Asked before each `.py` script that is not pinned (so a Python installed meanwhile is found without a restart);
   *  absent, or undefined from the call: `python3` from PATH, as the author wrote it. */
  python?: () => HomePython | undefined;
}

/** How long a script's pipes stay open after it exited or was killed. */
const PIPE_GRACE_MS = 500;

/** What `lint --home` shows the author of a failing script's stderr: its end, at most this. Never logged. */
const STDERR_TAIL = 4 * 1024;

export function createHomeScriptRunner(opts: HomeScriptRunnerOptions): HomeScriptRunner {
  const timeoutMs = opts.timeoutMs ?? HOME_LIMITS.scriptTimeoutMs;
  const maxBytes = opts.maxBytes ?? HOME_LIMITS.scriptOutputBytes;
  // autopilot: the mode default allows, so only the hard denials, the containment routes and the deny rules can refuse
  const policy = createPolicy({ mode: "autopilot", deny: [...(opts.deny ?? [])] });
  return async (script) => {
    const started = Date.now();
    if (!script.scriptPath) return { ok: false, error: "not_started", detail: "the block has no script", ms: 0, stderrBytes: 0, stderrTail: "" };
    let command = scriptCommand(script.scriptPath);
    // the rules judge the line as the author wrote it (`python3 '<path>'`), and, pinned, the line that runs too
    const lines = [command];
    const python = !opts.pinned && extname(script.scriptPath) === ".py" ? opts.python?.() : undefined;
    if (opts.pinned) {
      const pin = pinnedCommand(script.scriptPath, opts.exec.env().PATH, opts.pin);
      if (!pin.ok) return { ok: false, error: "interpreter_not_trusted", detail: pin.detail, ms: 0, stderrBytes: 0, stderrTail: "" };
      command = pin.command;
      lines.push(command);
    } else if (python && "argv" in python) {
      // Not judged: the host's interpreter is not the author's code, and one the host installed under its own
      // configuration directory would be asked as a write there (safety.ts PROTECTED_CONFIG), refusing every block.
      command = scriptCommand(script.scriptPath, python.argv);
    }
    for (const line of lines) {
      const verdict = await policy({ toolName: "Bash", input: { command: line }, readOnly: true, isEdit: false, principal: SYSTEM, cwd: opts.cwd, ...(opts.roots ? { roots: opts.roots } : {}) });
      if (verdict.behavior !== "allow") {
        return { ok: false, error: "denied", detail: verdict.behavior === "deny" ? verdict.reason : "the HOP's rules would ask, and no one is asked", ms: 0, stderrBytes: 0, stderrTail: "" };
      }
    }
    if (script.signal?.aborted) return { ok: false, error: "cancelled", detail: "no one waits for it", ms: 0, stderrBytes: 0, stderrTail: "" };
    const outcome = await spawnScript(command, opts.exec, opts.cwd, timeoutMs, maxBytes, started, script.signal, opts.pinned === true, script.stdin);
    if (python && "missing" in python && !outcome.ok && (outcome.error === "exit_nonzero" || outcome.error === "not_started")) {
      return { ...outcome, detail: `${outcome.detail}; ${python.missing}`, ...(python.need ? { needs: [{ ...python.need }] } : {}) };
    }
    return outcome;
  };
}

function spawnScript(command: string, exec: ExecPolicy, cwd: string, timeoutMs: number, maxBytes: number, started: number, signal: AbortSignal | undefined, pinned: boolean, stdin: string | undefined): Promise<ScriptOutcome> {
  return new Promise((resolve) => {
    const leased = leaseFor(exec, command);
    const lease = pinned ? { ...leased, env: scrubForIsolation(leased.env) } : leased;
    let settled = false;
    let killedFor: "timeout" | "output_too_large" | "cancelled" | undefined;
    const out: Buffer[] = [];
    let outBytes = 0;
    let errTail = "";
    let errBytes = 0;
    const finish = (o: ScriptOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener("abort", onAbort);
      resolve(o);
    };
    let child: ChildProcess;
    try {
      const argv = exec.wrap(shellArgv(command));
      child = spawnTree(argv, { cwd, env: lease.env, stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"] }, "ownGroup");
    } catch (e) {
      void lease.release();
      return resolve({ ok: false, error: "not_started", detail: (e as Error).message, ms: Date.now() - started, stderrBytes: 0, stderrTail: "" });
    }
    // A descendant that left the group (setsid) can hold stdout open past the script's own exit: once the script has
    // exited or been killed, its pipes are closed after a short grace, so "close" comes and the bounds hold.
    let grace: ReturnType<typeof setTimeout> | undefined;
    const closePipesSoon = () => {
      grace ??= setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, PIPE_GRACE_MS);
    };
    const kill = (why: "timeout" | "output_too_large" | "cancelled") => {
      killedFor ??= why;
      killProcessGroup(child.pid);
      child.kill("SIGKILL");
      closePipesSoon();
    };
    if (stdin !== undefined && child.stdin) {
      // a script that never reads its stdin, or exits first, closes the pipe: that is its business, not a failure
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
    }
    const onAbort = () => kill("cancelled");
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => kill("timeout"), timeoutMs);
    child.stdout!.on("data", (d: Buffer) => {
      outBytes += d.length;
      if (outBytes > maxBytes) return kill("output_too_large");
      out.push(d);
    });
    child.stderr!.on("data", (d: Buffer) => {
      errBytes += d.length;
      errTail = (errTail + d.toString()).slice(-STDERR_TAIL);
    });
    // what the script left in the background must not outlive it
    child.once("exit", () => {
      killProcessGroup(child.pid);
      closePipesSoon();
    });
    child.once("error", (e) => {
      void lease.release();
      finish({ ok: false, error: "not_started", detail: e.message, ms: Date.now() - started, stderrBytes: errBytes, stderrTail: errTail });
    });
    child.once("close", (code) => {
      const reverted = lease.release() ?? [];
      const ms = Date.now() - started;
      const base = { ms, stderrBytes: errBytes, stderrTail: errTail };
      if (killedFor === "cancelled") return finish({ ok: false, error: "cancelled", detail: "stopped: no one waits for it", ...base });
      if (killedFor === "timeout") return finish({ ok: false, error: "timeout", detail: `ran past ${timeoutMs} ms and was stopped`, ...base });
      if (killedFor === "output_too_large") return finish({ ok: false, error: "output_too_large", detail: `printed over ${maxBytes} bytes and was stopped`, ...base });
      if (reverted.length) return finish({ ok: false, error: "sandbox", detail: `the sandbox removed what it wrote where a command may not write: ${reverted.join(", ")}`, ...base });
      if (code !== 0) return finish({ ok: false, error: "exit_nonzero", detail: `exited with code ${code ?? "none (killed)"}`, ...(code !== null ? { exitCode: code } : {}), ...base });
      finish({ ok: true, stdout: Buffer.concat(out).toString("utf8"), ...base });
    });
  });
}

import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { SandboxNoneReason, SandboxRecord } from "@mlpal/harness-protocol";
import { registerSecrets } from "../obs/redact";
import type { ExecPolicy } from "../tools/types";
import { bwrapArgv } from "./bwrap";
import { scrubEnv } from "./env";
import { type AllowlistProxy, proxyEnv, startAllowlistProxy } from "./proxy";
import { SANDBOX_EXEC, seatbeltArgv } from "./seatbelt";
import { type ProtectedSnapshot, protectedBy, protectedWriteHint, revertCreated, type SandboxSpec, snapshotProtected, unenforcedDeny } from "./spec";
import { realResolve } from "../tools/types";
import { type GitRun, indexDigest, scrubIndex } from "./git-index";

export * from "./spec";
export { isSecretName, scrubEnv } from "./env";
export { seatbeltProfile } from "./seatbelt";
export { bwrapArgv } from "./bwrap";
export { startAllowlistProxy, type AllowlistProxy } from "./proxy";

/**
 * The sandbox a run hands its command-running tools (Bash, background tasks, monitors) as
 * their ExecPolicy. `wrap` adds the OS confinement, `env` returns the scrubbed environment
 * plus the proxy variables. When the platform cannot confine (no bwrap, an unsupported OS)
 * the sandbox is `available: false` with a reason: the host decides whether that fails the
 * run (`spec.required`) or degrades to scrub + redaction with a visible notice.
 */
export interface Sandbox extends ExecPolicy {
  spec: SandboxSpec;
  /** Which OS mechanism confines commands; null when none could. */
  platform: "seatbelt" | "bwrap" | null;
  available: boolean;
  /** Why `available` is false, for a person (the notice, a refusal). */
  reason?: string;
  /** The same as a code, for the records (E-17: content-free). */
  unavailable?: Exclude<SandboxNoneReason, "off">;
  /** Environment variable names removed from every command's environment. */
  scrubbed: string[];
  /** Hosts the allowlist proxy refused, in order. Empty unless network.mode is "allowlist". */
  deniedHosts: string[];
  /** One line for the session notice. */
  describe(): string;
  close(): void;
}

export interface CreateSandboxOptions {
  platform?: NodeJS.Platform;
  /** Path to bubblewrap; null forces "unavailable" on Linux. Default: `bwrap` on PATH. */
  bwrapPath?: string | null;
  /** Prove bubblewrap can actually confine here, not only that the binary exists. Default: spawn
   *  one trivial command under the same namespaces the real wrap uses. Ubuntu 24.04 ships bwrap
   *  but blocks unprivileged user namespaces (apparmor_restrict_unprivileged_userns=1), so the
   *  binary is present, every wrapped command dies with "setting up uid map: Permission denied",
   *  and a check on PATH alone reported the sandbox active (memory v13 experiment, F1). */
  bwrapProbe?: (bwrap: string) => { ok: boolean; detail?: string };
  /** Whether the refusal may offer an AppArmor profile for that bwrap. Default: `bwrapTrust`. */
  bwrapTrust?: (bwrap: string) => BwrapTrust;
  /** The environment to scrub; default process.env. */
  baseEnv?: NodeJS.ProcessEnv;
  onDeniedHost?: (host: string) => void;
  /** Called with what the sandbox took back (R22d, R22g) whenever a check finds something: the host's log line. */
  onReverted?: (removed: string[]) => void;
  /**
   * The mlpal CLI's credential helper settings (`CREDENTIAL_HELPER_ENV`) in a confined command's environment.
   * `withhold` (default): dropped, so a command the sandbox exists to contain is not pointed at a helper that hands out
   * a session for the whole account (one-signin review H2); its `mlpal` uses its own login. `pass`: kept, for a host
   * whose helper is built for its commands (a workspace pod's credential broker, f850816).
   */
  credentialHelper?: "withhold" | "pass";
}

/** The variables that point a command at the mlpal CLI's credential helper (mlpal-cli `core/credential_helper.py`). */
export const CREDENTIAL_HELPER_ENV = ["MLPAL_CREDENTIAL_HELPER", "MLPAL_CREDENTIAL_HELPER_UID", "MLPAL_CREDENTIAL_HELPER_TOKEN"] as const;

/** Run one trivial command under bubblewrap with the namespaces the real wrap needs. A kernel or
 *  policy that forbids them fails here, once, instead of on every Bash call of the run. */
export function probeBwrap(bwrap: string): { ok: boolean; detail?: string } {
  try {
    const r = Bun.spawnSync([bwrap, "--unshare-user", "--unshare-pid", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "/bin/true"], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    });
    if (r.exitCode === 0) return { ok: true };
    const err = new TextDecoder().decode(r.stderr).trim().split("\n")[0] ?? "";
    return { ok: false, detail: err || `exit ${r.exitCode}` };
  } catch (e) {
    return { ok: false, detail: String((e as Error)?.message ?? e) };
  }
}

const BWRAP_APPARMOR_NAME = "yodex-bwrap";

/** An AppArmor profile that lets `bwrapPath` alone create the unprivileged user namespace it confines commands in,
 *  where the kernel restricts them (Ubuntu 24.04+: kernel.apparmor_restrict_unprivileged_userns=1). The restriction
 *  stays on for every other program, which turning the sysctl off would not (E-15; the harness-e2e workbox runs this
 *  profile as /etc/apparmor.d/bwrap-e2e). */
export function bwrapAppArmorProfile(bwrapPath: string): string {
  // AppArmor globs (`*`, `?`, `[…]`, `{…}`, `^`) and its escape and quote are taken literally in the path
  const escaped = bwrapPath.replace(/[*?[\]{}^\\"]/g, "\\$&");
  const attach = /\s/.test(bwrapPath) ? `"${escaped}"` : escaped;
  return [
    "abi <abi/4.0>,",
    "include <tunables/global>",
    "",
    `profile ${BWRAP_APPARMOR_NAME} ${attach} flags=(unconfined) {`,
    "  userns,",
    `  include if exists <local/${BWRAP_APPARMOR_NAME}>`,
    "}",
    "",
  ].join("\n");
}

/** One shell line that writes that profile and loads it. Undo: `sudo apparmor_parser -R <file> && sudo rm <file>`. */
export function bwrapAppArmorInstall(bwrapPath: string): string {
  const file = `/etc/apparmor.d/${BWRAP_APPARMOR_NAME}`;
  const lines = bwrapAppArmorProfile(bwrapPath).trimEnd().split("\n").map((l) => `'${l.replace(/'/g, "'\\''")}'`);
  return `printf '%s\\n' ${lines.join(" ")} | sudo tee ${file} >/dev/null && sudo apparmor_parser -r ${file}`;
}

export type BwrapTrust = { trusted: true; real: string } | { trusted: false; why: string };

/** Whether a profile for the bwrap at `path` grants user namespaces to bwrap alone: its real file and that file's
 *  directory are owned by root, writable by no group or other, and not writable by this process. Otherwise whoever can
 *  replace the binary inherits the grant, so no profile is offered. Never throws. */
export function bwrapTrust(path: string): BwrapTrust {
  try {
    const real = realpathSync(path);
    for (const p of [real, dirname(real)]) {
      const st = statSync(p);
      if (st.uid !== 0) return { trusted: false, why: `${p} is not owned by root` };
      if ((st.mode & 0o022) !== 0) return { trusted: false, why: `${p} is writable by its group or others` };
      let writable = true;
      try {
        accessSync(p, constants.W_OK);
      } catch {
        writable = false;
      }
      if (writable) return { trusted: false, why: `${p} is writable by this user` };
    }
    return { trusted: true, real };
  } catch (e) {
    return { trusted: false, why: `${path} cannot be checked (${(e as Error).message})` };
  }
}

/** The known cause and its fix, when the probe's error names it. The AppArmor profile is offered only for a bwrap
 *  `trust` accepts, and names its real path. */
export function bwrapHint(detail: string | undefined, bwrapPath = "/usr/bin/bwrap", trust: (path: string) => BwrapTrust = bwrapTrust): string {
  if (!detail || !/uid map|user namespace|unshare/i.test(detail)) return "";
  const cause = " — the kernel refuses bwrap an unprivileged user namespace (Ubuntu 24.04+: kernel.apparmor_restrict_unprivileged_userns=1)";
  const t = trust(bwrapPath);
  if (!t.trusted) return `${cause}; no AppArmor profile is offered for this bwrap, since ${t.why}: install the distribution's bwrap (root-owned) and run again`;
  return `${cause}. Keep that restriction and allow ${t.real} alone with an AppArmor profile: ${bwrapAppArmorInstall(t.real)}`;
}

/**
 * Which sandbox confines a session's commands (E-17), for `system/init`, hop-run-result-v1 and run.completed: the
 * host's `local` sandbox (undefined when it made none) and its remote hands (null when commands run here). Remote
 * hands run the commands wherever a local sandbox also exists; the local spec's modes are claimed only when it
 * confines, and a `none` says why.
 */
export function sandboxRecord(local: Pick<Sandbox, "platform" | "unavailable" | "spec"> | undefined, remote: { template: string } | null): SandboxRecord {
  const required = local?.spec.required ?? false;
  if (remote) return { platform: "remote", filesystem: null, network: null, required, template: remote.template };
  if (local?.platform) return { platform: local.platform, filesystem: local.spec.filesystem.mode, network: local.spec.network.mode, required };
  return { platform: "none", filesystem: null, network: null, required, reason: local ? (local.unavailable ?? "cannot_confine") : "off" };
}

/** Whether the engine has an OS sandbox for commands run on `platform`: seatbelt on macOS, bubblewrap on Linux. None
 *  on Windows yet, so there nothing but the permission mode stands between a command and the person's files. */
export function localSandboxSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" || platform === "linux";
}

/** Whether createSandbox would confine commands here, with none of its side effects (no proxy, no scrub): the probe a
 *  host decides its default mode by (local-first 0.11), as createSandbox decides `available`. */
export function localSandboxStarts(platform: NodeJS.Platform = process.platform, bwrapPath: string | null = Bun.which("bwrap"), probe: (bwrap: string) => { ok: boolean } = probeBwrap): boolean {
  if (platform === "darwin") return existsSync(SANDBOX_EXEC);
  return platform === "linux" && bwrapPath !== null && probe(bwrapPath).ok;
}

const platformName = (platform: NodeJS.Platform): string => (platform === "win32" ? "Windows" : platform);

export function createSandbox(spec: SandboxSpec, opts: CreateSandboxOptions = {}): Sandbox {
  const platform = opts.platform ?? process.platform;
  const scrub = scrubEnv(opts.baseEnv ?? process.env, spec.env.keep);
  // Whatever was scrubbed is also masked if it surfaces through any other path.
  registerSecrets(scrub.removed);

  let proxy: AllowlistProxy | undefined;
  if (spec.network.mode === "allowlist") proxy = startAllowlistProxy(spec.network.allow, { deny: spec.network.deny, ...(opts.onDeniedHost ? { onDeny: opts.onDeniedHost } : {}) });
  const env = { ...scrub.env, ...(proxy ? proxyEnv(proxy) : {}) };
  if ((opts.credentialHelper ?? "withhold") === "withhold") for (const name of CREDENTIAL_HELPER_ENV) delete env[name];

  let wrap: (argv: string[]) => string[] = (argv) => argv;
  let confined: "seatbelt" | "bwrap" | null = null;
  let reason: string | undefined;
  let unavailable: Sandbox["unavailable"];
  if (platform === "darwin") {
    if (existsSync(SANDBOX_EXEC)) {
      confined = "seatbelt";
      wrap = (argv) => seatbeltArgv(spec, argv);
    } else [reason, unavailable] = [`${SANDBOX_EXEC} is missing`, "missing"];
  } else if (platform === "linux") {
    const bwrap = opts.bwrapPath === undefined ? Bun.which("bwrap") : opts.bwrapPath;
    if (bwrap) {
      const probe = (opts.bwrapProbe ?? probeBwrap)(bwrap);
      if (probe.ok) {
        confined = "bwrap";
        wrap = (argv) => bwrapArgv(bwrap, spec, argv);
      } else [reason, unavailable] = [`bubblewrap is installed but cannot confine here: ${probe.detail ?? "the probe command failed"}${bwrapHint(probe.detail, bwrap, opts.bwrapTrust)}`, "cannot_confine"];
    } else [reason, unavailable] = ["bubblewrap (bwrap) is not installed", "missing"];
  } else {
    [reason, unavailable] = [`no sandbox for ${platform}`, "unsupported"];
  }

  /** git, run inside this sandbox with its scrubbed environment (the index is one of the files it may write). */
  const gitRun: GitRun = (args, o) => {
    try {
      const r = Bun.spawnSync(wrap(["git", ...args]), { env: { ...env, ...o?.env }, stdin: o?.stdin ?? "ignore", stdout: "pipe", stderr: "ignore" });
      return { code: r.exitCode, stdout: Buffer.from(r.stdout) };
    } catch {
      return { code: 127, stdout: Buffer.alloc(0) }; // no git, or the wrapper is gone: nothing was read
    }
  };
  /** Per `.git`, the digest of its index when it was last found clean: the scan runs only when the index changed. */
  const cleanIndex = new Map<string, string | null>();
  const scrubIndexes = (): string[] =>
    spec.filesystem.gitDirs.flatMap((g) => {
      const now = indexDigest(g);
      if (now === null || cleanIndex.get(g) === now) return [];
      const removed = scrubIndex(g, gitRun);
      cleanIndex.set(g, removed.length ? indexDigest(g) : now);
      return removed;
    });

  // What a confined command may leave behind is taken back, and the command reported as failed:
  // - R22d, bubblewrap only: a protected path it created (bubblewrap cannot stop one that did not exist; seatbelt
  //   refuses the creation itself). Attributed to what was running: each watch compares with its own snapshot, so a
  //   path that appears while nothing of ours runs is never touched.
  // - R22g, both: an index entry naming a path inside `.git`.
  // R22i: a background task outlives the command that started it, so besides each watch's end the checks run for
  // every watch still open whenever the host asks (`check`: before its own git, on a task read, at close).
  const watches = new Set<{ before: ProtectedSnapshot | null }>();
  const scan = (w: { before: ProtectedSnapshot | null }): string[] => {
    if (!w.before) return [];
    const removed = revertCreated(spec, w.before);
    w.before = snapshotProtected(spec);
    return removed;
  };
  const report = (removed: string[]): string[] => {
    if (removed.length) opts.onReverted?.(removed);
    return removed;
  };
  const check = (): string[] => report([...[...watches].flatMap(scan), ...scrubIndexes()]);
  const watch = (): { settle(): string[] } => {
    const w = { before: confined === "bwrap" ? snapshotProtected(spec) : null };
    watches.add(w);
    return {
      settle: () => {
        if (!watches.delete(w)) return [];
        return report([...scan(w), ...scrubIndexes()]);
      },
    };
  };

  const describe = () => {
    const envs = scrub.scrubbed.length ? `${scrub.scrubbed.length} secret env vars scrubbed` : "no secret env vars";
    // Nothing here confines: the filesystem, network and credential lines below would describe rules no one enforces.
    if (unavailable === "unsupported") return `sandbox: none on ${platformName(platform)}, so commands run as you; ${envs}`;
    const fs = spec.filesystem.mode === "readOnly" ? "read-only filesystem" : "writes inside the workspace";
    const net =
      spec.network.mode === "none"
        ? "no network"
        : spec.network.mode === "allowlist"
          ? `network to ${spec.network.allow.join(", ") || "nothing"}${confined === "bwrap" || !confined ? " (proxy env only)" : ""}`
          : "network open";
    const gaps = unenforcedDeny(spec, confined);
    const denied = spec.network.deny.length
      ? `, ${spec.network.deny.length} governed endpoint(s) refused${gaps.length ? ` (NOT enforced here: ${gaps.join(", ")})` : ""}`
      : "";
    const paths = spec.filesystem.protected.length + spec.filesystem.gitDirs.length;
    const kept = confined && paths ? `, ${paths} harness and git paths read-only${confined === "bwrap" ? " (one a command creates is removed when it ends)" : ""}` : "";
    const creds = `${spec.filesystem.unreadable.length} credential paths unreadable`;
    const how = confined ? confined : `NOT confined: ${reason}`;
    return `sandbox: ${how}; ${fs}${kept}, ${net}${denied}, ${creds}, ${envs}`;
  };

  return {
    spec,
    platform: confined,
    available: confined !== null,
    reason,
    ...(unavailable ? { unavailable } : {}),
    scrubbed: scrub.scrubbed,
    deniedHosts: proxy?.denied ?? [],
    wrap,
    env: () => env,
    // R22 for the file tools: only where the OS confines too, so a run nothing confines is unchanged
    writeDenied: (path) => {
      const held = confined ? protectedBy(spec, realResolve(path)) : null;
      return held ? `this sandboxed session cannot write ${path}: ${held} is loaded or run with your authority by the harness, git or one of your tools, so it stays read-only here. The change has to be made outside the sandbox: ask the user to make it, or to start the session with --no-sandbox.` : null;
    },
    explain: (output) => (confined ? protectedWriteHint(spec, output) : null),
    ...(confined ? { ownGroup: true, watch, check, lease: () => ((w) => ({ env, release: () => w.settle() }))(watch()) } : {}),
    describe,
    close: () => {
      // R22i: a last check for whatever is still running under the sandbox when the session ends
      if (confined) check();
      proxy?.close();
    },
  };
}

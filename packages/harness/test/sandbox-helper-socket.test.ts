import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox, CREDENTIAL_HELPER_ENV, probeBwrap, resolveSandboxSpec, seatbeltProfile } from "../src/sandbox";
import { bwrapArgv } from "../src/sandbox/bwrap";

/**
 * One-signin review H2: a confined command must not get a session for the person's account from the mlpal CLI's
 * credential helper. Three paths: the helper's variables, the socket itself on macOS (seatbelt), and on Linux
 * (bubblewrap). Each fails on the code before the fix.
 */

const HELPER = { MLPAL_CREDENTIAL_HELPER: "/h/.yodex/run/h1-abcdef/s", MLPAL_CREDENTIAL_HELPER_UID: "501", MLPAL_CREDENTIAL_HELPER_TOKEN: "f".repeat(64) };
const bwrapOk = { platform: "linux" as const, bwrapPath: "/usr/bin/bwrap", bwrapProbe: () => ({ ok: true }) };

describe("the helper's variables in a confined command's environment", () => {
  test("withheld by default, on every platform and whether or not the OS confines", () => {
    for (const opts of [bwrapOk, { platform: "darwin" as const }, { platform: "win32" as const }]) {
      const sb = createSandbox(resolveSandboxSpec(undefined, { roots: ["/w"], home: "/h", realHome: null }), { ...opts, baseEnv: { PATH: "/bin", ...HELPER } });
      try {
        for (const name of CREDENTIAL_HELPER_ENV) expect(sb.env()[name]).toBeUndefined();
        expect(sb.env().PATH).toBe("/bin");
        // The path and uid are not secrets (env.ts NOT_SECRETS): withheld, not listed as scrubbed. The Windows launch
        // token is named like one and was always scrubbed by name.
        expect(sb.scrubbed).toEqual(["MLPAL_CREDENTIAL_HELPER_TOKEN"]);
      } finally {
        sb.close();
      }
    }
  });

  test("kept with credentialHelper: pass (a workspace pod's broker, built for its commands)", () => {
    const sb = createSandbox(resolveSandboxSpec(undefined, { roots: ["/w"], home: "/h", realHome: null }), { ...bwrapOk, baseEnv: { PATH: "/bin", ...HELPER }, credentialHelper: "pass" });
    try {
      expect(sb.env()).toMatchObject({ MLPAL_CREDENTIAL_HELPER: HELPER.MLPAL_CREDENTIAL_HELPER, MLPAL_CREDENTIAL_HELPER_UID: HELPER.MLPAL_CREDENTIAL_HELPER_UID });
    } finally {
      sb.close();
    }
  });

  test("a HOP's env.keep does not bring them back", () => {
    const spec = resolveSandboxSpec({ env: { keep: [...CREDENTIAL_HELPER_ENV] } }, { roots: ["/w"], home: "/h", realHome: null });
    const sb = createSandbox(spec, { ...bwrapOk, baseEnv: { PATH: "/bin", ...HELPER } });
    try {
      for (const name of CREDENTIAL_HELPER_ENV) expect(sb.env()[name]).toBeUndefined();
    } finally {
      sb.close();
    }
  });
});

describe("the helper's socket directories in the spec", () => {
  test("~/.yodex/run is unreadable by default; a host's paths stay unreadable whatever the HOP's allowRead says", () => {
    expect(resolveSandboxSpec(undefined, { roots: ["/w"], home: "/h", realHome: null }).filesystem.unreadable).toContain("/h/.yodex/run");
    const lifted = resolveSandboxSpec({ filesystem: { allowRead: ["~/.yodex/run", "/tmp/yodex-run-501"] } }, { roots: ["/w"], home: "/h", realHome: null, hostUnreadable: ["/h/.yodex/run", "/tmp/yodex-run-501"] });
    expect(lifted.filesystem.unreadable).toContain("/h/.yodex/run");
    expect(lifted.filesystem.unreadable).toContain("/tmp/yodex-run-501");
  });

  test("seatbelt refuses connect(2) under every unreadable path, after the network modes' unix-socket allows", () => {
    for (const mode of ["all", "none", "allowlist"] as const) {
      const profile = seatbeltProfile(resolveSandboxSpec({ network: { mode } }, { roots: ["/w"], home: "/h", realHome: null, hostUnreadable: ["/private/tmp/yodex-run-501"] }));
      const deny = profile.indexOf('(deny network-outbound (remote unix-socket (subpath "/h/.yodex/run")))');
      expect(deny).toBeGreaterThan(-1);
      expect(profile).toContain('(deny network-outbound (remote unix-socket (subpath "/private/tmp/yodex-run-501")))');
      const allow = profile.lastIndexOf("(allow network* (local unix-socket) (remote unix-socket))");
      expect(allow).toBeLessThan(deny);
    }
  });

  test("bubblewrap shadows the directory with an empty tmpfs", () => {
    const home = mkdtempSync(join(tmpdir(), "sb-h2-"));
    try {
      mkdirSync(join(home, ".yodex", "run"), { recursive: true });
      const argv = bwrapArgv("/usr/bin/bwrap", resolveSandboxSpec(undefined, { roots: [join(home, "w")], home, realHome: null }), ["/bin/true"]).join(" ");
      expect(argv).toContain(`--tmpfs ${join(home, ".yodex", "run")}`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

/** A helper stand-in: a unix socket that answers every connection with one line. */
function helperAt(path: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((c) => c.end('{"v":1,"access_token":"mlpal_at_stand-in"}\n'));
    server.once("error", reject);
    server.listen(path, () => resolve(server));
  });
}

async function sh(argv: string[], env: Record<string, string>): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(argv, { env, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out: out + err };
}

// perl is on every macOS and Ubuntu image; the client is the attack from the review, in another language.
const CONNECT = `use IO::Socket::UNIX; my $c = IO::Socket::UNIX->new(Type => SOCK_STREAM, Peer => $ARGV[0]) or do { print "refused: $!\\n"; exit 3 }; print scalar <$c>;`;

const bwrap = Bun.which("bwrap");
const confines =
  process.platform === "darwin" ? true : process.platform === "linux" && bwrap !== null && probeBwrap(bwrap).ok;

describe.if(confines)("a confined command cannot reach the helper's socket (real OS sandbox)", () => {
  // Under the real home on macOS: /var/folders is scratch and writable by design. A unix socket path is short there.
  const base = realpathSync(process.platform === "darwin" ? homedir() : tmpdir());
  const root = mkdtempSync(join(base, ".sbh2-"));
  const home = join(root, "h");
  const work = join(root, "w");
  const dir = join(home, ".yodex", "run", "h1-abcdef");
  const socket = join(dir, "s");
  let server: Server;
  beforeAll(async () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    mkdirSync(work, { recursive: true });
    server = await helperAt(socket);
  });
  afterAll(() => {
    server?.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("unconfined, the stand-in answers (the probe works)", async () => {
    const r = await sh(["perl", "-e", CONNECT, socket], { PATH: process.env.PATH ?? "/usr/bin:/bin" });
    expect(r.out).toContain("mlpal_at_stand-in");
  });

  test("confined, connect(2) is refused and nothing comes back, in every network mode", async () => {
    for (const mode of ["all", "allowlist", "none"] as const) {
      const sb = createSandbox(resolveSandboxSpec({ network: { mode } }, { roots: [work], home, realHome: null }), { baseEnv: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, MLPAL_CREDENTIAL_HELPER: socket } });
      try {
        expect(sb.available).toBe(true);
        const r = await sh(sb.wrap(["perl", "-e", CONNECT, socket]), sb.env());
        expect(r.out).not.toContain("mlpal_at_");
        expect(r.code).toBe(3);
      } finally {
        sb.close();
      }
    }
  });
});

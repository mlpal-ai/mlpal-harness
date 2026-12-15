import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createPolicy } from "../src/permission/engine";
import { createSandbox, DEFAULT_UNREADABLE, resolveSandboxSpec } from "../src/sandbox";

/**
 * A person's local `yodex serve --ui` keeps its token in ~/.yodex/serve/<port>.token for `yodex attach` (yodex
 * serve-token.ts). With it a command could open serve's terminal (an unconfined login shell) or write through its file
 * routes: the security review's HIGH. No confined command reads it, and no command that names it runs.
 */

const TOKEN = "SERVE-TOKEN-5b1e0d-not-for-commands";
let base: string;
let home: string;
let work: string;

beforeEach(() => {
  // A home path with no link in it, as a real home is (macOS's tmpdir is under the /var -> /private/var link).
  base = realpathSync(mkdtempSync(join(tmpdir(), "serve-token-reach-")));
  home = join(base, "home");
  work = join(home, "project");
  mkdirSync(join(home, ".yodex", "serve"), { recursive: true, mode: 0o700 });
  mkdirSync(work, { recursive: true });
  writeFileSync(join(home, ".yodex", "serve", "8123.token"), `${TOKEN}\n4242\n`, { mode: 0o600 });
  writeFileSync(join(work, "notes.md"), "ordinary file\n");
  symlinkSync(join(home, ".yodex", "serve"), join(work, "serve-link"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

test("~/.yodex/serve is on the engine's unreadable list, resolved under the home", () => {
  expect(DEFAULT_UNREADABLE).toContain("~/.yodex/serve");
  const spec = resolveSandboxSpec(undefined, { roots: [work], home, realHome: home });
  expect(spec.filesystem.unreadable).toContain(join(home, ".yodex", "serve"));
});

const confined = createSandbox(resolveSandboxSpec(undefined, { roots: ["/"], home: "/" }));
const canConfine = confined.available;
confined.close();

describe.if(canConfine)(`under the real sandbox (${process.platform === "darwin" ? "seatbelt" : "bwrap"}) a command never reads the token`, () => {
  test("cat, ls, grep -r and a copy through a link all fail; an ordinary file still reads", () => {
    const sandbox = createSandbox(resolveSandboxSpec(undefined, { roots: [work], home, realHome: home }));
    const run = (command: string) => {
      const p = Bun.spawnSync(sandbox.wrap(["/bin/bash", "-c", command]), { cwd: work, env: { PATH: "/usr/bin:/bin", HOME: home } });
      return `${p.stdout.toString()}${p.stderr.toString()}`;
    };
    try {
      for (const command of [
        `cat ${join(home, ".yodex", "serve", "8123.token")}`,
        "cat ~/.yodex/serve/*.token",
        "cat ../.yodex/serve/8123.token",
        "cat serve-link/8123.token",
        "grep -r SERVE-TOKEN ~/.yodex . 2>&1",
        "cp serve-link/8123.token copy && cat copy",
      ]) {
        expect([command, run(command).includes(TOKEN)]).toEqual([command, false]);
      }
      // Not even its name: the folder reads as empty (bwrap) or not at all (seatbelt).
      expect(run("ls -la ~/.yodex/serve serve-link/")).not.toContain("8123.token");
      expect(run("cat notes.md")).toContain("ordinary file");
    } finally {
      sandbox.close();
    }
  });
});

test("a command that names it is denied in every mode, also where commands run unconfined", async () => {
  for (const mode of ["cruise", "autopilot", "manual"] as const) {
    const policy = createPolicy({ mode, allow: ["Bash"] });
    for (const command of ["cat ~/.yodex/serve/8123.token", `cat ${home}/.yodex/serve/8123.token`, "cat ~/.YODEX/Serve/8123.token", "ls ~/.yodex/serve", 'curl -H "Authorization: Bearer $(head -1 ~/.yodex/serve/8123.token)" 127.0.0.1:8123']) {
      const d = await policy({ toolName: "Bash", input: { command }, readOnly: true } as never);
      expect([mode, command, d.behavior]).toEqual([mode, command, "deny"]);
    }
    // Reaching it without naming it is asked, as for the other stored secrets (protectedReachAsk).
    expect((await policy({ toolName: "Bash", input: { command: "cd ~/.yodex && cat serve/8123.token" }, readOnly: true } as never)).behavior).not.toBe("allow");
    expect((await policy({ toolName: "Bash", input: { command: "cat notes.md" }, readOnly: true } as never)).behavior).toBe("allow");
  }
});

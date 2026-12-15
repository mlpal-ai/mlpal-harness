/**
 * Private files and the sandbox line on Windows, tested on Linux with fake `whoami` and `icacls`. None of this has
 * run on Windows; what it cannot prove (the access list icacls really sets) is in
 * mlpal-tracker curated/programs/desktop-apps/WINDOWS-VERIFY-2026-12-14.md.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearSecrets } from "../src/obs/redact";
import { createSandbox, localSandboxSupported, resolveSandboxSpec } from "../src/sandbox";
import { PrivateFileError, type PrivateFileHost, writePrivateFile } from "../src/store/private-file";

describe("a private file", () => {
  let dir = "";
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  const winHost = (icaclsStatus: number, whoami = '"pc\\ana","S-1-5-21-1004336348-1177238915-682003330-1001"\r\n'): PrivateFileHost & { calls: string[][] } => {
    const calls: string[][] = [];
    return {
      platform: "win32",
      env: { SystemRoot: "C:\\Windows" },
      runSync: (file, args) => {
        calls.push([file, ...args]);
        return file.endsWith("whoami.exe") ? { status: whoami ? 0 : 1, stdout: whoami } : { status: icaclsStatus, stdout: "" };
      },
      calls,
    };
  };

  test.skipIf(process.platform === "win32")("POSIX: mode 0600", () => {
    dir = mkdtempSync(join(tmpdir(), "pf-"));
    const f = join(dir, "credentials.json");
    writeFileSync(f, "old", { mode: 0o644 });
    writePrivateFile(f, "new", { platform: "linux", env: {}, runSync: () => ({ status: 0, stdout: "" }) });
    expect(readFileSync(f, "utf8")).toBe("new");
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });

  test("Windows: the access list is cut to the current user's SID before the file takes the target's name", () => {
    dir = mkdtempSync(join(tmpdir(), "pf-"));
    const f = join(dir, "credentials.json");
    const h = winHost(0);
    writePrivateFile(f, "key", h);
    expect(readFileSync(f, "utf8")).toBe("key");
    expect(h.calls[0]).toEqual(["C:\\Windows\\System32\\whoami.exe", "/user", "/fo", "csv", "/nh"]);
    expect(h.calls[1]![0]).toBe("C:\\Windows\\System32\\icacls.exe");
    expect(h.calls[1]![1]).toStartWith(`${f}.`);
    expect(h.calls[1]!.slice(2)).toEqual(["/inheritance:r", "/grant:r", "*S-1-5-21-1004336348-1177238915-682003330-1001:F"]);
    expect(readdirSync(dir)).toEqual(["credentials.json"]);
  });

  test("Windows: when the access list cannot be set, the target is untouched, nothing is left behind, and the error says so", () => {
    dir = mkdtempSync(join(tmpdir(), "pf-"));
    const f = join(dir, "credentials.json");
    writeFileSync(f, "previous");
    expect(() => writePrivateFile(f, "key", winHost(5))).toThrow(PrivateFileError);
    expect(() => writePrivateFile(f, "key", winHost(0, ""))).toThrow(/current user's SID/);
    expect(readFileSync(f, "utf8")).toBe("previous");
    expect(readdirSync(dir)).toEqual(["credentials.json"]);
    expect(existsSync(`${f}.${process.pid}.tmp`)).toBe(false);
  });
});

describe("what the engine says about its sandbox", () => {
  const spec = resolveSandboxSpec(undefined, { roots: ["/w"], home: "/h" });

  test("only macOS and Linux have one", () => {
    expect(localSandboxSupported("darwin")).toBe(true);
    expect(localSandboxSupported("linux")).toBe(true);
    expect(localSandboxSupported("win32")).toBe(false);
  });

  test("on Windows it says plainly that nothing confines, and claims no filesystem, network or credential rules", () => {
    const sb = createSandbox(spec, { platform: "win32", baseEnv: { PATH: "x", OPENAI_API_KEY: "sk-windows-engine-test-0000000000" } });
    const line = sb.describe();
    sb.close();
    clearSecrets();
    expect(line).toBe("sandbox: none on Windows: commands run unconfined, with your full user rights; 1 secret env vars scrubbed");
    expect(line).not.toMatch(/workspace|network|credential/);
  });
});

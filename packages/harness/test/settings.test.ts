import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadSettings } from "../src/config/settings";

let home: string;
let cwd: string;

beforeEach(async () => {
  home = join(tmpdir(), `yodex-home-${crypto.randomUUID()}`);
  cwd = join(tmpdir(), `yodex-cwd-${crypto.randomUUID()}`);
  await mkdir(join(home, ".yodex"), { recursive: true });
  await mkdir(join(cwd, ".yodex"), { recursive: true });
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  await rm(cwd, { recursive: true, force: true });
});

describe("loadSettings layering", () => {
  test("applies schema defaults when nothing is set", () => {
    const s = loadSettings({ home, cwd, env: {} });
    expect(s.model).toBe("claude-opus-5-5"); // pinned, harness-validated default (2026-09-22: Opus 5.5)
    expect(s.modelPinned).toBe(false); // schema default, not a user choice
    expect(s.effort).toBeUndefined(); // unset by default — we don't override the model's own reasoning
    expect(s.mode).toBe("autopilot"); // full autonomy by default; deterministic safety still guards
    expect(s.gateway.baseUrl).toBe("https://models.mlpal.ai");
    expect(s.maxTurns).toBe(200);
  });

  test("project file overrides global file", async () => {
    await writeFile(join(home, ".yodex", "config.json"), JSON.stringify({ model: "global-model", mode: "cruise" }));
    await writeFile(join(cwd, ".yodex", "settings.json"), JSON.stringify({ model: "project-model" }));
    const s = loadSettings({ home, cwd, env: {} });
    expect(s.model).toBe("project-model"); // project wins
    expect(s.mode).toBe("cruise"); // inherited from global
  });

  test("a settings file that is not valid JSON is a named error, never a silent no-op", async () => {
    await writeFile(join(cwd, ".yodex", "settings.json"), '{"statusline": {"command": "echo hi", }');
    expect(() => loadSettings({ home, cwd, env: {} })).toThrow(/settings\.json is not valid JSON/);
    await writeFile(join(cwd, ".yodex", "settings.json"), "[1,2]");
    expect(() => loadSettings({ home, cwd, env: {} })).toThrow(/must contain a JSON object/);
  });

  test("env overrides files; flags override env", async () => {
    await writeFile(join(cwd, ".yodex", "settings.json"), JSON.stringify({ model: "file-model" }));
    const s = loadSettings({
      home,
      cwd,
      env: { YODEX_MODEL: "env-model", YODEX_GATEWAY_URL: "https://gw.example" },
      flags: { model: "flag-model" },
    });
    expect(s.model).toBe("flag-model"); // flag beats env beats file
    expect(s.modelPinned).toBe(true); // any layer setting model = an explicit choice
    expect(s.gateway.baseUrl).toBe("https://gw.example"); // from env
  });

  test("permission rules merge from files", async () => {
    await writeFile(
      join(cwd, ".yodex", "settings.json"),
      JSON.stringify({ permissions: { deny: ["Bash(rm*)"], allow: ["Bash(git*)"] } }),
    );
    const s = loadSettings({ home, cwd, env: {}, projectTrusted: () => true });
    expect(s.permissions.deny).toContain("Bash(rm*)");
    expect(s.permissions.allow).toContain("Bash(git*)");
  });

  test("invalid mode throws", () => {
    expect(() => loadSettings({ home, cwd, env: {}, flags: { mode: "nonsense" } })).toThrow();
  });

  test("accepts both stdio and streamable-HTTP MCP server configs", async () => {
    await writeFile(
      join(cwd, ".yodex", "settings.json"),
      JSON.stringify({
        mcpServers: {
          local: { command: "my-server", args: ["--stdio"] },
          websearch: {
            url: "https://mcp.mlpal.ai/s/8-web-search-mcp/mcp",
            headers: { Authorization: "Bearer ${MLPAL_MCP_KEY}" },
          },
        },
      }),
    );
    const s = loadSettings({ home, cwd, env: {} });
    expect(s.mcpServers.local).toMatchObject({ command: "my-server" });
    expect(s.mcpServers.websearch).toMatchObject({ url: expect.stringContaining("mcp.mlpal.ai") });
  });
});

describe("mcpServers scope handling", () => {
  test("same-named server: project REPLACES user whole-value (no cross-scope hybrid)", async () => {
    await writeFile(
      join(home, ".yodex", "config.json"),
      JSON.stringify({
        mcpServers: { search: { url: "https://user.example/mcp", headers: { A: "1" } } },
      }),
    );
    await writeFile(
      join(cwd, ".yodex", "settings.json"),
      JSON.stringify({ mcpServers: { search: { url: "https://project.example/mcp" } } }),
    );
    const s = loadSettings({ home, cwd, env: {} });
    // A deep merge would have paired the project url with the user's headers.
    expect(s.mcpServers.search).toEqual({ url: "https://project.example/mcp" });
  });

  test("mcpOrigins records every defining file; conflicts are visible", async () => {
    await writeFile(
      join(home, ".yodex", "config.json"),
      JSON.stringify({ mcpServers: { both: { url: "https://u.example" }, mine: { command: "x" } } }),
    );
    await writeFile(
      join(cwd, ".yodex", "settings.json"),
      JSON.stringify({ mcpServers: { both: { url: "https://p.example" }, theirs: { command: "y" } } }),
    );
    const s = loadSettings({ home, cwd, env: {} });
    expect(s.mcpOrigins.mine).toEqual([{ scope: "user", path: join(home, ".yodex", "config.json") }]);
    expect(s.mcpOrigins.theirs).toEqual([{ scope: "project", path: join(cwd, ".yodex", "settings.json") }]);
    expect(s.mcpOrigins.both?.map((o) => o.scope)).toEqual(["user", "project"]);
  });
});

describe("sessionStore (engine store, plan §2)", () => {
  test("defaults: the file backend, and the remote backend's limits as box A runs them", () => {
    expect(loadSettings({ home, cwd, env: {} }).sessionStore).toEqual({
      backend: "file",
      readTokenFile: "/run/instance/session_store_read_token",
      writeTokenFile: "/run/instance/session_store_write_token",
      leaseTtlS: 60,
      deltaFlushMs: 250,
      batchMaxEvents: 256,
      batchMaxBytes: 1048576,
      maxEventBytes: 16 * 1024 * 1024,
      appendTimeoutMs: 20000,
    });
  });

  test("a project's remote backend merges over the user's file", async () => {
    await writeFile(join(home, ".yodex", "config.json"), JSON.stringify({ sessionStore: { url: "http://session-store:7100/v1", leaseTtlS: 30 } }));
    await writeFile(join(cwd, ".yodex", "settings.json"), JSON.stringify({ sessionStore: { backend: "remote", tokenFile: "/run/secrets/session_store_jwt" } }));
    expect(loadSettings({ home, cwd, env: {}, projectTrusted: () => true }).sessionStore).toMatchObject({ backend: "remote", url: "http://session-store:7100/v1", leaseTtlS: 30, tokenFile: "/run/secrets/session_store_jwt" });
  });

  test("validation: an unknown backend, a bad url and a lease over P1's 60 s throw", async () => {
    for (const bad of [{ backend: "s3" }, { url: "not a url" }, { leaseTtlS: 61 }, { leaseTtlS: 0 }, { deltaFlushMs: -1 }]) {
      await writeFile(join(cwd, ".yodex", "settings.json"), JSON.stringify({ sessionStore: bad }));
      expect(() => loadSettings({ home, cwd, env: {}, projectTrusted: () => true })).toThrow();
    }
  });
});

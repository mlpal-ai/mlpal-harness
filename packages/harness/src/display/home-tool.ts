import { HOME_LIMITS, SYSTEM } from "@mlpal/harness-protocol";
import { mcpToolPrefix } from "../mcp/manager";
import { createPolicy, toolMatches } from "../permission/engine";
import { classifyAction } from "../permission/safety-envelope";
import type { SafetyPolicy } from "../profile/types";
import type { ToolResult } from "../tools/types";
import type { HomeScript, HomeScriptRunner, ScriptOutcome } from "./home-script";

/**
 * 0.37.0 (protocol home-authoring.ts): a home block fed by one MCP tool call instead of a script. The tool answers
 * exactly what a script prints, `{kind, spec, fallback, as_of?}` as its text, and the resolver checks it the same way
 * (checkHomeOutput), so a tool block and a script block differ only in how the text is fetched.
 *
 * No one is asked at home time, so a call is made only when it could never need asking: the tool is read-only (its
 * server's `readOnlyHint`, or the HOP's `safety.toolClasses.readOnly`), and the HOP's deny rules and the engine's hard
 * denials allow it as they would a session's call of `mcp__<server>__<tool>`. Anything else is `denied`, and the tool
 * is not called. Bounded as a script: 10 s (the call is abandoned and the block is `timeout`), 256 KiB of text
 * (`output_too_large`). Never throws.
 */

export interface HomeToolRunnerOptions {
  /** One call of a connected server's tool (McpManager.callTool, bound to the serve's context). A server that is not
   *  connected answers an error result, which is `not_started` here. */
  call: (server: string, tool: string, args: Record<string, unknown>, timeoutMs: number) => Promise<ToolResult>;
  /** Whether the server lists the tool now (McpManager.hasTool). */
  has: (server: string, tool: string) => boolean;
  /** Resolves when the server's connect attempt has finished (McpManager.whenSettled): a home asked for while the
   *  serve still connects waits for it, within the block's time. */
  ready?: (server: string) => Promise<void>;
  /** Whether a call of it changes nothing: its server's readOnlyHint, or the HOP's own read-only class. */
  readOnly: (server: string, tool: string) => boolean;
  cwd: string;
  roots?: readonly string[];
  /** The deny rules a session of this HOP enforces. */
  deny?: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
}

const outcome = (error: Extract<ScriptOutcome, { ok: false }>["error"], detail: string, ms: number): ScriptOutcome => ({ ok: false, error, detail, ms, stderrBytes: 0, stderrTail: "" });

export function createHomeToolRunner(opts: HomeToolRunnerOptions): HomeScriptRunner {
  const timeoutMs = opts.timeoutMs ?? HOME_LIMITS.scriptTimeoutMs;
  const maxBytes = opts.maxBytes ?? HOME_LIMITS.scriptOutputBytes;
  const policy = createPolicy({ mode: "autopilot", deny: [...(opts.deny ?? [])] });
  return async (s: HomeScript): Promise<ScriptOutcome> => {
    const started = Date.now();
    const t = s.tool;
    if (!t) return outcome("not_started", "the block has no tool", 0);
    if (opts.ready && !opts.has(t.server, t.name)) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([opts.ready(t.server), new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)))]).finally(() => clearTimeout(timer));
    }
    if (!opts.has(t.server, t.name)) return outcome("not_started", `${t.server} is not connected or lists no tool ${t.name}`, 0);
    if (!opts.readOnly(t.server, t.name))
      return outcome("denied", `a home block calls only read-only tools: ${t.server}.${t.name} is not marked read-only (its server's readOnlyHint, or the HOP's safety.toolClasses.readOnly)`, 0);
    const args = t.args ?? {};
    const verdict = await policy({ toolName: `${mcpToolPrefix(t.server)}${t.name}`, input: args, readOnly: true, isEdit: false, principal: SYSTEM, cwd: opts.cwd, ...(opts.roots ? { roots: opts.roots } : {}) });
    if (verdict.behavior !== "allow") return outcome("denied", verdict.behavior === "deny" ? verdict.reason : "the HOP's rules would ask, and no one is asked", 0);
    if (s.signal?.aborted) return outcome("cancelled", "no one waits for it", 0);
    let res: ToolResult | "cancelled" | "timeout";
    let onAbort: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // the wait for a connect is part of the block's time
    const left = Math.max(1000, timeoutMs - (Date.now() - started));
    try {
      res = await Promise.race([
        opts.call(t.server, t.name, args, left),
        new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), left))),
        new Promise<"cancelled">((resolve) => s.signal?.addEventListener("abort", (onAbort = () => resolve("cancelled")), { once: true })),
      ]);
    } catch (e) {
      return outcome("not_started", (e as Error)?.message ?? "the call failed", Date.now() - started);
    } finally {
      clearTimeout(timer);
      if (onAbort) s.signal?.removeEventListener("abort", onAbort);
    }
    const ms = Date.now() - started;
    if (res === "cancelled") return outcome("cancelled", "no one waits for it", ms);
    if (res === "timeout") return outcome("timeout", `${t.server}.${t.name} did not answer within ${Math.round(timeoutMs / 1000)} s`, ms);
    const text = typeof res.content === "string" ? res.content : res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    if (res.isError) return outcome("tool_error", text.slice(0, 500) || "the tool answered an error", ms);
    if (Buffer.byteLength(text) > maxBytes) return outcome("output_too_large", `the tool answered over ${maxBytes} bytes`, ms);
    return { ok: true, stdout: text, ms, stderrBytes: 0, stderrTail: "" };
  };
}

/** Whether the HOP itself marks `server`'s `tool` read-only: a bare `mcp__` entry of `safety.toolClasses.readOnly`
 *  names it (a `Tool(pattern)` entry reads only some calls, so it does not count), and no gating class names it. */
export function hopMarksReadOnly(safety: SafetyPolicy | undefined, server: string, tool: string): boolean {
  if (!safety) return false;
  const name = `${mcpToolPrefix(server)}${tool}`;
  const listed = safety.toolClasses.readOnly.some((e) => e.startsWith("mcp__") && !e.includes("(") && toolMatches(e, name));
  return listed && classifyAction(safety, { toolName: name, command: "", tags: {} }) === "readOnly";
}

/** One runner for a home whose blocks are scripts, tools, or both: each block goes to the runner for its source. */
export function homeRunner(script: HomeScriptRunner, tool: HomeScriptRunner | undefined): HomeScriptRunner {
  return (s) => (s.tool ? (tool ?? (async () => outcome("not_started", "tool blocks are not called here", 0)))(s) : script(s));
}

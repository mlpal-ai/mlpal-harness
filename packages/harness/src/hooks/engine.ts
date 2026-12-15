import { spawn } from "node:child_process";
import { type ExecPolicy, killProcessGroup, leaseFor } from "../tools/types";
import { type ModelClient, type ModelResult, SIDE_CALL_EFFORT } from "../gateway/client";
import { type Logger, silentLogger } from "../obs/logger";
import { type Metrics, noopMetrics } from "../obs/metrics";
import { treeSpawnOptions } from "../tools/process-tree";
import { commandShell, shellArgv } from "../tools/shell";
import { isDir } from "../tools/shell-cwd";
import type { Hook, HookContext, HookEvent, HookInput, HookResult, HookWhen, NoVerdictReason } from "./types";

/** Hook output past this many characters is cut and marked: a runaway hook never floods a prompt. */
export const HOOK_OUTPUT_CAP = 16 * 1024;

export function clipHookResult(r: HookResult, cap = HOOK_OUTPUT_CAP): HookResult {
  const clip = (v: string | undefined): string | undefined => (v && v.length > cap ? `${v.slice(0, cap)}\n[hook output clipped at ${cap} characters]` : v);
  const out: HookResult = { ...r };
  if (out.injectContext) out.injectContext = clip(out.injectContext);
  if (out.reason) out.reason = clip(out.reason);
  if (out.updatedPrompt) out.updatedPrompt = clip(out.updatedPrompt);
  return out;
}

/** Does the event match a configured `when`? Unknown fields on the input never match. */
export function matchesWhen(when: HookWhen | undefined, input: HookInput): boolean {
  if (!when) return true;
  const i = input as unknown as Record<string, unknown>;
  const oneOf = (want: string | string[] | undefined, got: unknown): boolean => want === undefined || (typeof got === "string" && (Array.isArray(want) ? want.includes(got) : want === got));
  const re = (pattern: string | undefined, got: unknown): boolean => {
    if (pattern === undefined) return true;
    if (typeof got !== "string") return false;
    try {
      return new RegExp(pattern).test(got);
    } catch {
      return false;
    }
  };
  if (!oneOf(when.toolName, i.toolName)) return false;
  if (!oneOf(when.kind, i.kind)) return false;
  if (!oneOf(when.agentType, i.agentType)) return false;
  if (when.isError !== undefined && Boolean(i.isError) !== when.isError) return false;
  const inp = i.input as Record<string, unknown> | undefined;
  if (!re(when.command, inp?.command ?? i.command)) return false;
  if (!re(when.prompt, i.prompt)) return false;
  return true;
}

/** A hook that runs only when its `when` matches the event. */
export class FilteredHook implements Hook {
  readonly id: string;
  readonly events: readonly HookEvent[];
  constructor(
    private readonly inner: Hook,
    private readonly when: HookWhen,
  ) {
    this.id = inner.id;
    this.events = inner.events;
  }
  run(input: HookInput, ctx: HookContext): Promise<HookResult> {
    return matchesWhen(this.when, input) ? this.inner.run(input, ctx) : Promise.resolve({});
  }
}

export class HookEngine {
  private readonly hooks: Hook[] = [];

  constructor(private readonly logger: Logger = silentLogger) {}

  register(hook: Hook): void {
    this.hooks.push(hook);
  }

  has(event: HookEvent): boolean {
    return this.hooks.some((h) => h.events.includes(event));
  }

  /** Run every hook registered for the event, in registration order. A hook that
   *  throws is isolated (logged, treated as a no-op) so one bad hook can't break a run. */
  async run(input: HookInput, ctx: HookContext): Promise<HookResult[]> {
    const matching = this.hooks.filter((h) => h.events.includes(input.event));
    const out: HookResult[] = [];
    for (const hook of matching) {
      try {
        out.push(await hook.run(input, ctx));
      } catch (e) {
        this.logger.error("hook failed", { hook: hook.id, event: input.event, error: String(e) });
      }
    }
    return out;
  }
}

/** In-process hook — used for built-ins and tests. */
export class FunctionHook implements Hook {
  constructor(
    readonly id: string,
    readonly events: readonly HookEvent[],
    private readonly fn: (input: HookInput, ctx: HookContext) => Promise<HookResult> | HookResult,
  ) {}

  async run(input: HookInput, ctx: HookContext): Promise<HookResult> {
    return this.fn(input, ctx);
  }
}

/** Runs a hook's command somewhere other than a local shell (P4: one non-detached exec in the
 *  sandbox). The event JSON is `stdin`; `timeoutMs` is the hook's own; `sessionId` is the session the hook fired in
 *  (a host with one sandbox per session runs it in that session's); `signal` is the session's (HookContext). */
export type CommandRunner = (command: string, o: { stdin: string; timeoutMs: number; sessionId: string; signal?: AbortSignal }) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>;

export interface CommandHookOptions {
  timeoutMs?: number;
  logger?: Logger;
  /** Absent = `bash -c` here, in the context's cwd. */
  runner?: CommandRunner;
  /** Ruling R21: the run's sandbox, for a command run here (no `runner`): it goes through the wrap with the scrubbed
   *  environment, as the agent's own commands do. Absent = a plain spawn with the engine's environment. */
  exec?: ExecPolicy;
}

/**
 * Shell hook: the event JSON is written to the command's stdin; a JSON HookResult is
 * read from stdout. Exit code 2 = block (a common hook convention). This is arbitrary
 * code execution by config — the host must gate it off in multi-tenant/hosted mode.
 */
export class CommandHook implements Hook {
  private readonly timeoutMs: number;
  private readonly logger: Logger;
  private readonly runner: CommandRunner | undefined;
  private readonly exec: ExecPolicy | undefined;

  constructor(
    readonly id: string,
    readonly events: readonly HookEvent[],
    private readonly command: string,
    opts: CommandHookOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.logger = opts.logger ?? silentLogger;
    this.runner = opts.runner;
    this.exec = opts.exec;
  }

  run(input: HookInput, ctx: HookContext): Promise<HookResult> {
    return this.runner ? this.runElsewhere(this.runner, input, ctx) : this.runLocal(input, ctx);
  }

  private async runElsewhere(runner: CommandRunner, input: HookInput, ctx: HookContext): Promise<HookResult> {
    try {
      const r = await runner(this.command, { stdin: JSON.stringify(input), timeoutMs: this.timeoutMs, sessionId: ctx.sessionId, ...(ctx.signal ? { signal: ctx.signal } : {}) });
      return hookResultOf(r.exitCode, r.stdout, r.stderr);
    } catch (e) {
      this.logger.warn("command hook runner failed; treated as a no-op", { hook: this.id, error: String((e as Error)?.message ?? e) });
      return {};
    }
  }

  private runLocal(input: HookInput, ctx: HookContext): Promise<HookResult> {
    // Never in another folder: a formatter hook run on a parent would rewrite every project in it.
    if (!isDir(ctx.cwd)) {
      this.logger.warn("command hook not run: its working folder no longer exists", { hook: this.id, cwd: ctx.cwd });
      return Promise.resolve({});
    }
    const shell = commandShell();
    if (!shell.ok) {
      this.logger.warn("command hook not run: no shell", { hook: this.id, error: shell.error });
      return Promise.resolve({});
    }
    return new Promise((resolve) => {
      const argv = this.exec ? this.exec.wrap(shellArgv(this.command)) : shellArgv(this.command);
      const lease = this.exec ? leaseFor(this.exec, this.command) : undefined;
      const ownGroup = this.exec?.ownGroup === true;
      const child = spawn(argv[0]!, argv.slice(1), { cwd: ctx.cwd, ...treeSpawnOptions(ownGroup ? "ownGroup" : "plain"), ...(lease ? { env: lease.env } : {}) });
      child.once("exit", () => killProcessGroup(ownGroup ? child.pid : undefined));
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), this.timeoutMs);

      child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
      child.on("error", () => {
        clearTimeout(timer);
        void lease?.release();
        resolve({});
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        // R22d: what the hook created where a sandboxed session may not write is removed, and said in the log
        const reverted = lease?.release() ?? [];
        if (reverted.length) this.logger.warn("command hook created protected paths; removed", { hook: this.id, removed: reverted });
        resolve(hookResultOf(code, stdout, stderr));
      });

      child.stdin.write(JSON.stringify(input));
      child.stdin.end();
    });
  }
}

/** Exit code 2 = block; stderr becomes the reason if the output gave none. */
function hookResultOf(code: number | null, stdout: string, stderr: string): HookResult {
  const parsed = clipHookResult(parseHookOutput(stdout));
  if (code !== 2) return parsed;
  return { ...parsed, block: true, reason: parsed.reason ?? (stderr.trim().slice(0, HOOK_OUTPUT_CAP) || "blocked by hook") };
}

function parseHookOutput(stdout: string): HookResult {
  const trimmed = stdout.trim();
  if (!trimmed) return {};
  try {
    const o = JSON.parse(trimmed) as HookResult;
    return o && typeof o === "object" ? o : {};
  } catch {
    // non-JSON stdout is treated as injected context (a plain message)
    return { injectContext: trimmed };
  }
}

export interface HttpHookOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

/**
 * HTTP hook: the event JSON (plus the context's session, agent and run ids) is POSTed to a URL;
 * a JSON HookResult comes back. A non-2xx, a timeout or a bad body is a no-op, logged once per
 * hook, never a failed run. Secrets for the URL belong in the configured headers, not the URL.
 */
export class HttpHook implements Hook {
  private readonly timeoutMs: number;
  private readonly logger: Logger;
  private warned = false;
  constructor(
    readonly id: string,
    readonly events: readonly HookEvent[],
    private readonly url: string,
    private readonly opts: HttpHookOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.logger = opts.logger ?? silentLogger;
  }

  async run(input: HookInput, ctx: HookContext): Promise<HookResult> {
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.opts.headers ?? {}) },
        body: JSON.stringify({ ...input, context: { sessionId: ctx.sessionId, agentId: ctx.agentId, runId: ctx.runId } }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      return clipHookResult(parseHookOutput(text));
    } catch (e) {
      if (!this.warned) {
        this.warned = true;
        this.logger.warn("http hook failed; treated as a no-op", { hook: this.id, url: this.url, error: String((e as Error)?.message ?? e) });
      }
      return {};
    }
  }
}

export interface PromptHookOptions {
  client: Pick<ModelClient, "stream">;
  model: string;
  timeoutMs?: number;
  logger?: Logger;
  /** `hooks.prompt.no_verdict`, one per no verdict, tagged `reason` and `event` (and the hook, and a gateway failure's
   *  `status` and `code`; all bounded): an ask storm (every write asking while the model is throttled or misconfigured)
   *  shows on a dashboard, not only in the logs. A host whose metrics are log lines passes a silent logger, so the
   *  metric's line is the one line. */
  metrics?: Metrics;
}

/** Doubt is its own answer (`block: null`), never a clean "do not block": an unsure model must not let the event
 *  through as if the rule had been checked. */
const PROMPT_HOOK_SYSTEM =
  "You are a policy check inside an agent harness. You receive a rule and one event as JSON. Decide whether the rule says to BLOCK the event. " +
  'Answer with JSON only: {"block": true|false|null, "reason": "<one sentence>"}. ' +
  "true: the rule applies to this event. false: it clearly does not. null: you cannot tell whether it applies.";

/** The answer is a one-line JSON object, but a reasoning model spends output tokens on its reasoning first: at 200,
 *  gpt-6-luna answered no text on 57 of 98 calls in a day. The call asks for no reasoning (SIDE_CALL_EFFORT); this is
 *  the room left for a model the gateway can only lower to its least (Opus `low`, Gemini `minimal`). A model that
 *  stops at its answer pays nothing for the headroom. */
export const PROMPT_HOOK_MAX_TOKENS = 1024;

const NO_VERDICT_TEXT: Record<NoVerdictReason, string> = {
  empty: "its model gave no answer",
  cut_off: "its model ran out of output before answering",
  unparsable: "its model's answer was not a verdict",
  unsure: "its model could not tell whether the rule applies",
  error: "its model call failed",
};

/**
 * Prompt hook: a cheap model judges the event against a rule written in plain words
 * ("block any git push to main", "flag a Bash command that deletes a volume"). A clear
 * `block: true` blocks and a clear `block: false` is no result. Anything else is a no verdict
 * (`HookResult.noVerdict`), never a silent allow: the loop decides what it means for the event.
 * One bounded call per event.
 */
export class PromptHook implements Hook {
  private readonly logger: Logger;
  private readonly metrics: Metrics;
  constructor(
    readonly id: string,
    readonly events: readonly HookEvent[],
    private readonly rule: string,
    private readonly opts: PromptHookOptions,
  ) {
    this.logger = opts.logger ?? silentLogger;
    this.metrics = opts.metrics ?? noopMetrics;
  }

  async run(input: HookInput, ctx: HookContext): Promise<HookResult> {
    const timeoutMs = this.opts.timeoutMs ?? 20_000;
    const ac = new AbortController();
    // The session's interrupt stops the call too (HookContext.signal): a cancelled turn waits on no model.
    const stop = (): void => ac.abort();
    if (ctx.signal?.aborted) ac.abort();
    ctx.signal?.addEventListener("abort", stop, { once: true });
    // The clock is ours, not the client's (as the permission judge's): a client that ignores the signal must not hold
    // the event open.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new Error(`timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    const aborted = new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    let v: ReturnType<typeof readVerdict>;
    try {
      // Read inside the try: a malformed result is a no verdict here, never a throw the engine would drop as no result.
      v = readVerdict(await Promise.race([this.consult(input, ac.signal), deadline, aborted]));
    } catch (e) {
      return this.noVerdict(input, "error", e);
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", stop);
    }
    if (typeof v === "string") return this.noVerdict(input, v);
    return v.block ? { block: true, reason: v.reason ? v.reason.slice(0, 500) : `blocked by rule: ${this.rule}` } : {};
  }

  private async consult(input: HookInput, signal: AbortSignal): Promise<ModelResult> {
    const gen = this.opts.client.stream({
      model: this.opts.model,
      system: PROMPT_HOOK_SYSTEM,
      messages: [{ role: "user", content: `Rule: ${this.rule}\n\nEvent:\n${JSON.stringify(input).slice(0, 12_000)}` }],
      maxTokens: PROMPT_HOOK_MAX_TOKENS,
      effort: SIDE_CALL_EFFORT,
      signal,
    });
    let r = await gen.next();
    while (!r.done) r = await gen.next();
    return r.value;
  }

  /** One line per no verdict: the hook, the event and why. Never the answer, the event's content or an error's text
   *  (a gateway error can echo the request); a gateway failure adds its status and code. */
  private noVerdict(input: HookInput, reason: NoVerdictReason, error?: unknown): HookResult {
    const g = (error ?? {}) as { status?: unknown; code?: unknown };
    const failure = { ...(typeof g.status === "number" && g.status > 0 ? { status: String(g.status) } : {}), ...(typeof g.code === "string" ? { code: g.code } : {}) };
    this.logger.warn("prompt hook: no verdict", { hook: this.id, event: input.event, reason, ...(failure.status ? { status: Number(failure.status) } : {}), ...(failure.code ? { code: failure.code } : {}) });
    this.metrics.increment("hooks.prompt.no_verdict", 1, { reason, event: input.event, hook: this.id, ...failure });
    const rule = this.rule.length > 200 ? `${this.rule.slice(0, 200)}…` : this.rule;
    return { noVerdict: { hook: this.id, reason }, reason: `policy check ${this.id} ("${rule}") reached no verdict: ${NO_VERDICT_TEXT[reason]}` };
  }
}

/** The model's verdict, or why there is none. Only a JSON object whose `block` is a boolean is a verdict; a complete
 *  one counts even when the output was cut off after it. `block: null` is the model saying it cannot tell. */
function readVerdict(r: ModelResult): { block: boolean; reason?: string } | NoVerdictReason {
  const content = r.message.content;
  const text = (typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : "")).join("")).trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const o = JSON.parse(text.slice(start, end + 1)) as { block?: unknown; reason?: unknown } | null;
      if (o && typeof o.block === "boolean") return { block: o.block, ...(typeof o.reason === "string" && o.reason ? { reason: o.reason } : {}) };
      if (o && o.block === null) return "unsure";
    } catch {
      // not JSON: classified below
    }
  }
  if (r.stopReason === "max_tokens") return "cut_off";
  return text ? "unparsable" : "empty";
}

/**
 * The in-process plugin hook API (the "mods" shape). A plugin pack's hooks module exports a
 * default function that receives this api and registers handlers; each becomes a FunctionHook.
 * `tool.check` is PreToolUse with the tool's name and input, the common case, named plainly.
 */
export interface PluginHooksApi {
  on<E extends HookEvent>(event: E, handler: (input: Extract<HookInput, { event: E }>, ctx: HookContext) => Promise<HookResult> | HookResult): void;
  tool: {
    check(handler: (tool: { name: string; input: Record<string, unknown> }, ctx: HookContext) => Promise<HookResult> | HookResult): void;
  };
}

export type PluginHooksModule = (api: PluginHooksApi) => void | Promise<void>;

/** Register a plugin's hooks on the engine under `plugin:<name>:<event>` ids. Returns how many. */
export async function registerPluginHooks(engine: HookEngine, name: string, register: PluginHooksModule): Promise<number> {
  let n = 0;
  const api: PluginHooksApi = {
    on: (event, handler) => {
      n += 1;
      engine.register(new FunctionHook(`plugin:${name}:${event}#${n}`, [event], (input, ctx) => (input.event === event ? handler(input as never, ctx) : {})));
    },
    tool: {
      check: (handler) => {
        n += 1;
        engine.register(new FunctionHook(`plugin:${name}:tool.check#${n}`, ["PreToolUse"], (input, ctx) => (input.event === "PreToolUse" ? handler({ name: input.toolName, input: input.input }, ctx) : {})));
      },
    },
  };
  await register(api);
  return n;
}

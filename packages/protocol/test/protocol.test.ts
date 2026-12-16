import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import {
  APP_FRAME_PATH,
  HOP_UI_APPS,
  appDisplaySchema,
  checkShowInput,
  type AppCallRefusal,
  type AskCause,
  type StandingAllow,
  type StandingAllowRefusal,
  type CriteriaRefusal,
  type ProjectAllowOffer,
  type AskAnswered,
  type CriteriaSpec,
  attachmentPath,
  toolResultBlocksSchema,
  uploadSourceSchema,
  CHART_OPTIONAL_MARKS,
  CLOSE_PRINCIPAL_REFUSED,
  DISPLAY_CATALOG,
  HARNESS_PROTOCOL_VERSION,
  MEDIA_KINDS,
  SESSION_SEARCH_PATH,
  VOICE_INPUT_PATH,
  showInputSchema,
  type HomeView,
  type HomeBlock,
  type HomeBlockNeed,
  homeNeedSentence,
  HOME_NEED_KINDS,
  HOME_NEED_REF,
  HOME_NEED_STATES,
  HOME_SOURCE_NAMES,
  HOME_SOURCES,
  type HopUiView,
  type UiStateErrorCode,
  SESSION_SEARCH_QUERY_CHARS,
  SESSION_SEARCH_SESSIONS,
  type SessionSearchHit,
  type SessionSearchPage,
  type ClientMessage,
  type DelegatedCredential,
  type DisplayCaps,
  type DisplayEnvelope,
  type PageContextV1,
  type ErrorCode,
  type ErrorEvent,
  type InboxRejectedFrame,
  type PendingQueuedRun,
  type QueuedFrame,
  type ServerCapability,
  type HopInfo,
  type MineHop,
  type MineHopsUnavailable,
  type WithdrawMessage,
  type WithdrawnFrame,
  type HopView,
  type ModelFallbackEvent,
  type ModelFamilyChange,
  type BudgetSubject,
  type ModelRefusal,
  type SpendCode,
  type PendingApproval,
  type PolicyNoVerdict,
  type ResultEvent,
  type SandboxNoneReason,
  type SandboxRecord,
  type SandboxRefusal,
  type SystemInitEvent,
  type ScheduleView,
  type ServerMessage,
  type SessionStoreGrant,
  type SessionArchiveFilter,
  type SessionMemoryMode,
  type SessionSummary,
  type ToolResultEvent,
  addUsage,
  agentAuthor,
  contentBlockSchema,
  emptyUsage,
  isPersisted,
  messageSchema,
  stopReasonSchema,
  toolUseBlockSchema,
  usageSchema,
} from "../src/index";

describe("content blocks", () => {
  test("parses a text block", () => {
    const b = contentBlockSchema.parse({ type: "text", text: "hello" });
    expect(b.type).toBe("text");
  });

  test("parses a tool_use block with arbitrary input", () => {
    const b = toolUseBlockSchema.parse({
      type: "tool_use",
      id: "tu_1",
      name: "Bash",
      input: { command: "ls -la", timeout: 5000 },
    });
    expect(b.name).toBe("Bash");
    expect(b.input.command).toBe("ls -la");
  });

  test("parses a tool_result with string content and error flag", () => {
    const b = contentBlockSchema.parse({
      type: "tool_result",
      tool_use_id: "tu_1",
      content: "boom",
      is_error: true,
    });
    expect(b.type).toBe("tool_result");
  });

  test("rejects an unknown block type", () => {
    expect(() => contentBlockSchema.parse({ type: "nope" })).toThrow();
  });

  test("accepts cache_control on a text block", () => {
    const b = contentBlockSchema.parse({
      type: "text",
      text: "system prompt",
      cache_control: { type: "ephemeral" },
    });
    expect(b.type).toBe("text");
  });
});

describe("message", () => {
  test("accepts string content", () => {
    expect(messageSchema.parse({ role: "user", content: "hi" }).role).toBe("user");
  });

  test("accepts block-array content", () => {
    const m = messageSchema.parse({
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
    });
    expect(Array.isArray(m.content)).toBe(true);
  });
});

describe("stop reasons", () => {
  test("accepts the anthropic vocabulary", () => {
    for (const r of ["end_turn", "tool_use", "max_tokens", "stop_sequence"] as const) {
      expect(stopReasonSchema.parse(r)).toBe(r);
    }
  });
});

describe("usage", () => {
  test("adds usage including cache tiers", () => {
    const a = usageSchema.parse({
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 100,
    });
    const sum = addUsage(a, { input_tokens: 1, output_tokens: 2 });
    expect(sum.input_tokens).toBe(11);
    expect(sum.output_tokens).toBe(7);
    expect(sum.cache_read_input_tokens).toBe(100);
  });

  test("emptyUsage is zero", () => {
    expect(emptyUsage()).toEqual({ input_tokens: 0, output_tokens: 0 });
  });
});

describe("author", () => {
  test("agentAuthor defaults displayName to id", () => {
    expect(agentAuthor("a1")).toEqual({
      type: "agent",
      id: "a1",
      displayName: "a1",
    });
  });
});

describe("0.21", () => {
  test("close code (the version is pinned by the newest describe)", () => {
    expect(CLOSE_PRINCIPAL_REFUSED).toEqual({ code: 4403, reason: "principal refused" });
  });

  test("0.20.5 frames are 0.21 frames; the new fields are optional", () => {
    const legacy = { type: "run", requestId: "r", prompt: "hi" } satisfies ClientMessage;
    const detached = { type: "run", requestId: "r", prompt: "hi", detach: true, origin: "schedule:01J" } satisfies ClientMessage;
    const summary = { sessionId: "s", agentId: "a", status: "idle", model: "m", updatedAt: "t", title: "", owner: "org:acme", origin: "api" } satisfies SessionSummary;
    const result: ResultEvent = { type: "result", subtype: "interrupted", reason: "the engine restarted while this run was in flight", numTurns: 0, usage: emptyUsage(), ts: "t" };
    expect([legacy.type, detached.detach, summary.owner, result.subtype]).toEqual(["run", true, "org:acme", "interrupted"]);
  });
});

describe("0.22 (the schedules capability)", () => {
  test("0.21 frames stay valid; the new frames type (the version is pinned by the newest describe)", () => {
    const legacy = { type: "run", requestId: "r", prompt: "hi", detach: true, origin: "schedule:01J" } satisfies ClientMessage;
    const add = { type: "add_schedule", requestId: "a", schedule: { name: "news", cadence: "daily@08:00", timezone: "America/Los_Angeles", prompt: "fetch the news", delivery: { mail: "me@example.com" }, mode: "new" } } satisfies ClientMessage;
    const runs = { type: "schedule_runs", requestId: "q", id: "01J", before: "2026-10-25T08:00:00Z", limit: 20 } satisfies ClientMessage;
    const view: ScheduleView = { id: "01J", name: "news", cadence: "daily@08:00", timezone: "America/Los_Angeles", prompt: "fetch the news", enabled: true, consecutiveFailures: 0, createdAt: "2026-10-24T00:00:00Z", owner: "org:acme", publication: "infra" };
    const fired = { type: "schedule_fired", scheduleId: "01J", sessionId: "s", conversationId: "conv_01J", status: "fired" } satisfies ServerMessage;
    const reply = { type: "schedule_runs", requestId: "q", id: "01J", firings: [{ scheduleId: "01J", slot: "2026-10-25T08:00:00Z", status: "skipped", reason: "cap_exhausted", at: "2026-10-25T08:00:01Z" }, { scheduleId: "01J", slot: "2026-10-26T08:00:00Z", status: "firing", at: "2026-10-26T08:00:00Z" }], hasMore: true } satisfies ServerMessage;
    expect([legacy.origin, add.schedule.name, runs.limit, view.consecutiveFailures, fired.status, reply.firings[0]?.reason]).toEqual(["schedule:01J", "news", 20, 0, "fired", "cap_exhausted"]);
  });
});

describe("0.22.1 (budget_exceeded refusal; HopView.tools.include optional)", () => {
  test("a budget_exceeded refusal rides error, result and tool_result; model_access_denied still does", () => {
    const spent: ModelRefusal = { code: "budget_exceeded", model: "claude-opus-5-5", hop: "infra", reason: "gateway", message: "HOP infra cannot call claude-opus-5-5: the key's spend budget is exhausted" };
    const denied: ModelRefusal = { code: "model_access_denied", model: "gpt-6-sol", hop: "reviewer", reason: "hop_policy", message: "HOP reviewer does not allow gpt-6-sol here" };
    const error: ErrorEvent = { type: "error", message: spent.message, refusal: spent, ts: "t" };
    const result: ResultEvent = { type: "result", subtype: "error", reason: spent.message, refusal: spent, numTurns: 1, usage: emptyUsage(), ts: "t" };
    const toolResult: ToolResultEvent = { type: "tool_result", toolUseId: "tu", toolName: "Agent", content: spent.message, refusal: spent, isError: true, ts: "t" };
    const frame = { type: "error", requestId: "r", message: spent.message, refusal: spent } satisfies ServerMessage;
    expect([error.refusal?.code, result.refusal?.code, toolResult.refusal?.code, frame.refusal.code, denied.code]).toEqual(["budget_exceeded", "budget_exceeded", "budget_exceeded", "budget_exceeded", "model_access_denied"]);
  });

  test("HopView.tools.include is optional: absent = every registered tool, [] = none", () => {
    const view = (tools: HopView["tools"]): HopView => ({ name: "coding", version: "1.0.0", description: "", source: "builtin", dir: null, extendsChain: [], prompts: { system: "", verifierAgent: "" }, loop: { taskType: "coding", verifyCommand: null, envBroken: null, churnThreshold: 3, summarizerSystem: "", condenserSystem: "", checkpointNudge: false }, verification: {}, catalog: { profile: "" }, routing: {}, permissions: { defaultMode: "manual", allow: [], deny: [] }, tools, budgets: { maxTurns: 50 }, telemetry: { taskType: "coding" }, evals: [], locked: [], tunable: [], modules: {} });
    expect([view({}).tools.include, view({ include: [] }).tools.include, view({ include: ["Bash"] }).tools.include]).toEqual([undefined, [], ["Bash"]]);
  });
});

describe("0.22.2 (the budget refusal's window and resetsAt)", () => {
  test("a budget_exceeded refusal with and without window/resetsAt rides the result event and the error frame", () => {
    const bare: ModelRefusal = { code: "budget_exceeded", model: "claude-opus-5-5", hop: "infra", reason: "gateway", message: "HOP infra cannot call claude-opus-5-5 now" };
    const timed: ModelRefusal = { ...bare, window: "daily", resetsAt: "2026-10-27T00:00:00Z" };
    const result: ResultEvent = { type: "result", subtype: "error", reason: timed.message, refusal: timed, numTurns: 1, usage: emptyUsage(), ts: "t" };
    const event = { type: "event", sessionId: "s", event: result } satisfies ServerMessage;
    const frame = { type: "error", requestId: "r", message: bare.message, refusal: bare } satisfies ServerMessage;
    expect([event.event.refusal?.window, event.event.refusal?.resetsAt, frame.refusal.window, frame.refusal.resetsAt]).toEqual(["daily", "2026-10-27T00:00:00Z", undefined, undefined]);
  });
});

describe("0.22.3 (ScheduleSpec.delivery.webhookSecret, write-only)", () => {
  test("add_schedule and update_schedule take delivery.webhookSecret; a ScheduleView never carries it", () => {
    const add = { type: "add_schedule", requestId: "a", schedule: { name: "hook", cadence: "every 1h", timezone: "UTC", prompt: "p", delivery: { webhook: "https://h.example/in", webhookSecret: "test-only-secret" } } } satisfies ClientMessage;
    // A delivery patch is the whole delivery (hop-service replaces it), so a rotation re-sends the webhook.
    const update = { type: "update_schedule", requestId: "u", id: "01J", patch: { delivery: { webhook: "https://h.example/in", webhookSecret: "test-only-secret-2" } } } satisfies ClientMessage;
    const view: ScheduleView = { id: "01J", name: "hook", cadence: "every 1h", timezone: "UTC", prompt: "p", delivery: { webhook: "https://h.example/in" }, enabled: true, consecutiveFailures: 0, createdAt: "2026-10-26T00:00:00Z" };
    // @ts-expect-error the secret is write-only: the view's delivery has no webhookSecret
    const leaked: ScheduleView = { ...view, delivery: { webhook: "https://h.example/in", webhookSecret: "test-only-secret" } };
    expect([add.schedule.delivery.webhookSecret, update.patch.delivery.webhookSecret, view.delivery?.webhook, leaked.id]).toEqual(["test-only-secret", "test-only-secret-2", "https://h.example/in", "01J"]);
  });

  test("update_schedule clears the secret with webhookSecret: null", () => {
    const clear = { type: "update_schedule", requestId: "c", id: "01J", patch: { delivery: { webhook: "https://h.example/in", webhookSecret: null } } } satisfies ClientMessage;
    expect(JSON.parse(JSON.stringify(clear)).patch.delivery).toEqual({ webhook: "https://h.example/in", webhookSecret: null });
  });
});

describe("0.26.4 (session_archive: archive, restore and delete a session; additive)", () => {
  test("archive_sessions and delete_session are client messages; their answers and refusal codes are typed", () => {
    const archive = { type: "archive_sessions", requestId: "r1", sessionIds: ["a", "b"], archived: true } satisfies ClientMessage;
    const restore = { type: "archive_sessions", requestId: "r2", sessionIds: ["a"], archived: false } satisfies ClientMessage;
    const del = { type: "delete_session", requestId: "r3", sessionId: "a" } satisfies ClientMessage;
    const filters: SessionArchiveFilter[] = ["exclude", "include", "only"];
    const list = { type: "list_sessions", requestId: "r4", archived: "only" } satisfies ClientMessage;
    const archived = { type: "sessions_archived", requestId: "r1", sessionIds: ["a", "b"], archived: true, archivedAt: "2026-11-12T00:00:00.000Z" } satisfies ServerMessage;
    const deleted = { type: "session_deleted", requestId: "r3", sessionId: "a", deleted: ["a", "a-child"] } satisfies ServerMessage;
    const running = { type: "error", requestId: "r3", code: "session_running", sessionId: "a", message: "m" } satisfies ServerMessage;
    const codes: ErrorCode[] = ["session_running", "session_not_found", "session_id_invalid"];
    const capability: ServerCapability = "session_archive";
    const row: SessionSummary = { sessionId: "a", agentId: "x", status: "idle", model: "m", updatedAt: "t", title: "t", archivedAt: "2026-11-12T00:00:00.000Z" };
    // @ts-expect-error the filter is a closed set
    const wrong: SessionArchiveFilter = "all";
    expect([archive.sessionIds.length, restore.archived, del.sessionId, filters.length, list.archived, archived.archived, deleted.deleted, running.code, codes.length, capability, row.archivedAt, wrong]).toEqual([
      2, false, "a", 3, "only", true, ["a", "a-child"], "session_running", 3, "session_archive", "2026-11-12T00:00:00.000Z", "all",
    ]);
  });
});

describe("0.26.6 (a policy check with no verdict, on the card and on a parked call; additive)", () => {
  test("permission_request and pendingApproval may carry the no-verdict mark; a 0.26.5 frame is still valid", () => {
    const mark: PolicyNoVerdict = { hook: "cfg:PreToolUse#1", reason: "cut_off" };
    const card = { type: "permission_request", id: "a1", sessionId: "s1", toolName: "Bash", input: { command: "git push" }, reason: "policy check cfg:PreToolUse#1 reached no verdict", noVerdict: mark } satisfies ServerMessage;
    const older = { type: "permission_request", id: "a2", sessionId: "s1", toolName: "Bash", input: {} } satisfies ServerMessage;
    const pending: PendingApproval = { command: "git push", reason: "approval_required", noVerdict: mark, detail: "policy check cfg:PreToolUse#1 reached no verdict" };
    const result: ResultEvent = { type: "result", subtype: "needs_approval", numTurns: 1, usage: emptyUsage(), ts: "t", pendingApproval: { ...pending } };
    // @ts-expect-error the reasons are a closed set
    const other: PolicyNoVerdict = { hook: "h", reason: "maybe" };
    const back = JSON.parse(JSON.stringify({ card, older, result })) as { card: ServerMessage; older: ServerMessage; result: ResultEvent };
    expect(back.card.type === "permission_request" && back.card.noVerdict).toEqual(mark);
    expect(back.older.type === "permission_request" && back.older.noVerdict).toBeUndefined();
    expect(back.result.pendingApproval?.noVerdict?.reason).toBe("cut_off");
    expect(other.reason as string).toBe("maybe");
  });
});

describe("0.26.5 (incognito: a session with memory off; additive)", () => {
  test("run.memory, SessionSummary.memory, the capability and the refusal codes are typed and survive the wire", () => {
    const modes: SessionMemoryMode[] = ["on", "incognito"];
    const run = { type: "run", requestId: "r1", sessionId: "s1", prompt: "hi", memory: "incognito" } satisfies ClientMessage;
    const row: SessionSummary = { sessionId: "s1", agentId: "x", status: "idle", model: "m", updatedAt: "t", title: "t", memory: "incognito" };
    const refused = { type: "error", requestId: "r1", code: "incognito_unavailable", sessionId: "s1", message: "m" } satisfies ServerMessage;
    const fixed = { type: "error", requestId: "r2", code: "memory_mode_fixed", sessionId: "s1", message: "m" } satisfies ServerMessage;
    const codes: ErrorCode[] = ["incognito_unavailable", "memory_mode_fixed"];
    const capability: ServerCapability = "incognito";
    // @ts-expect-error the memory mode is a closed set: no boolean, no "off"
    const off: SessionMemoryMode = "off";
    // @ts-expect-error a summary only ever names the non-default mode
    const on: SessionSummary["memory"] = "on";
    const back = JSON.parse(JSON.stringify({ run, row, refused, fixed })) as { run: ClientMessage; row: SessionSummary; refused: ServerMessage; fixed: ServerMessage };
    expect(back.run).toEqual(run);
    expect(back.run.type === "run" && back.run.memory).toBe("incognito");
    expect(back.row.memory).toBe("incognito");
    expect([back.refused, back.fixed].map((m) => (m.type === "error" ? m.code : null))).toEqual(codes);
    expect([modes, capability, off, on] as unknown[]).toEqual([["on", "incognito"], "incognito", "off", "on"]);
  });
});

describe("0.22.4 (SandboxRefusal: the remote sandbox at capacity)", () => {
  test("a sandbox_capacity refusal rides the tool_result, the result and the error event, beside refusal", () => {
    const capacity: SandboxRefusal = { code: "sandbox_capacity", reason: "quota_global", retryAfterS: 5, sandboxId: "sbx_1", message: "remote sandbox at capacity (quota_global): retry after 5 s" };
    const bare: SandboxRefusal = { code: "sandbox_capacity", reason: "no_hosts", message: "remote sandbox at capacity (no_hosts): no retry hint" };
    const toolResult: ToolResultEvent = { type: "tool_result", toolUseId: "tu", toolName: "Bash", content: capacity.message, sandboxRefusal: capacity, isError: true, ts: "t" };
    const result: ResultEvent = { type: "result", subtype: "error", reason: capacity.message, sandboxRefusal: capacity, numTurns: 1, usage: emptyUsage(), ts: "t" };
    const error: ErrorEvent = { type: "error", message: bare.message, sandboxRefusal: bare, ts: "t" };
    // @ts-expect-error rate_limited is not a capacity reason
    const limited: SandboxRefusal = { code: "sandbox_capacity", reason: "rate_limited", message: "m" };
    expect([toolResult.sandboxRefusal?.retryAfterS, result.sandboxRefusal?.sandboxId, error.sandboxRefusal?.retryAfterS, limited.code]).toEqual([5, "sbx_1", undefined, "sandbox_capacity"]);
  });
});

describe("0.35.0 (apps: the sealed app frame, app_call, ui.apps; additive)", () => {

  test("a serve may offer apps; a widget's call and its three answers are typed and survive the wire", () => {
    const capability: ServerCapability = "apps";
    const call = { type: "app_call", requestId: "r1", sessionId: "s1", blockId: "counter-1", server: "counter", tool: "increment", arguments: { by: 1 } } satisfies ClientMessage;
    const again = { ...call, requestId: "r2", approval: { id: "ap_1", decision: "allow" as const } } satisfies ClientMessage;
    const tool = { name: "increment", read_only: false };
    const answers: ServerMessage[] = [
      { type: "app_call_result", requestId: "r1", outcome: "needs_approval", tool, approval_id: "ap_1", expires_in_s: 120, arguments: { by: 1 } },
      { type: "app_call_result", requestId: "r2", outcome: "done", tool, result: { content: [{ type: "text", text: "2" }] } },
      { type: "app_call_result", requestId: "r3", outcome: "refused", code: "approval_invalid", message: "m" },
    ];
    const refusal: AppCallRefusal = "declined";
    // @ts-expect-error the refusals are a closed set
    const other: AppCallRefusal = "timeout";
    const cause: AskCause = "app";
    const back = JSON.parse(JSON.stringify({ call, again, answers })) as { call: ClientMessage; again: ClientMessage; answers: ServerMessage[] };
    expect(back.again.type === "app_call" && back.again.approval).toEqual({ id: "ap_1", decision: "allow" });
    expect(back.answers.map((a) => (a.type === "app_call_result" ? a.outcome : null))).toEqual(["needs_approval", "done", "refused"]);
    expect([capability, APP_FRAME_PATH, refusal, other, cause]).toEqual(["apps", "app-frame", "declined", "timeout", "app"]);
  });

  test("an app envelope rides beside the others; a HOP's ui says which apps run", () => {
    const app: DisplayEnvelope = {
      v: 1,
      block_id: "sim-1",
      revision: 1,
      op: "snapshot",
      level: "app",
      kind: "app",
      fallback: { text: "A reorder-point simulator: at 2,400 units an order, stock stays above 1,500." },
      source: { by: "model" },
      policy: { allowed: true, reason: "default", hosted: false },
      status: "ok",
      spec: { html: "<p>sim</p>", sha256: "a".repeat(64) },
    };
    expect(appDisplaySchema.safeParse(app).success).toBe(true);
    const ui: Pick<HopUiView, "apps" | "widget_domains"> = { apps: "author", widget_domains: { counter: ["https://api.example.com"] } };
    // @ts-expect-error ui.apps is none, author or author_and_model
    const all: Pick<HopUiView, "apps"> = { apps: "all" };
    expect([HOP_UI_APPS, ui.apps, all.apps] as unknown[]).toEqual([["none", "author", "author_and_model"], "author", "all"]);
  });

  test("an app is shown in the thread: Show drops canvas placement and replaces from it, with a notice", () => {
    const fallback = { text: "A reorder-point simulator: at 2,400 units an order, stock stays above 1,500." };
    const r = checkShowInput({ block_id: "sim-1", kind: "app", spec: { html: "<p>sim</p>" }, fallback, placement: { surface: "canvas" }, replaces: "fig-1" }, { apps: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.show.placement).toBeUndefined();
    expect(r.show.replaces).toBeUndefined();
    expect(r.show.notices).toEqual(["placement: an app is shown in the thread, not on the canvas", "replaces: an app takes a place of its own and replaces no block"]);
  });
});

describe("0.34.0 (voice_input; session canvas and home overlay; Show replaces; ui.personalise; additive)", () => {
  test("a serve may offer voice_input, session_canvas and home_overlay; a client asks for a canvas and a home overlay", () => {
    const capabilities: ServerCapability[] = ["voice_input", "session_canvas", "home_overlay"];
    const asks: ClientMessage[] = [
      { type: "get_canvas", requestId: "r1", sessionId: "s1" },
      { type: "set_canvas", requestId: "r2", sessionId: "s1", base_version: 0, canvas: { v: 1, focus: "canvas", thread: "shown" } },
      { type: "get_home_overlay", requestId: "r3", hop: "supply-planner" },
      { type: "set_home_overlay", requestId: "r4", hop: "supply-planner", base_version: 3, overlay: null },
    ];
    const answer: ServerMessage = { type: "home_overlay", requestId: "r4", hop: "supply-planner", version: 4, overlay: null };
    const stale: ErrorCode = "ui_state_stale" satisfies UiStateErrorCode;
    // @ts-expect-error a canvas is wide on the conversation or the canvas, nothing else
    const wide: ClientMessage = { type: "set_canvas", requestId: "r", sessionId: "s", base_version: 0, canvas: { v: 1, focus: "split", thread: "shown" } };
    expect([capabilities.length, asks.map((a) => a.type), answer.type, stale, VOICE_INPUT_PATH, wide.type]).toEqual([3, ["get_canvas", "set_canvas", "get_home_overlay", "set_home_overlay"], "home_overlay", "ui_state_stale", "voice-input", "set_canvas"]);
  });

  test("a home and its HOP's ui may say what a person may change; Show takes replaces", () => {
    const home: Pick<HomeView, "personalise"> = { personalise: { allow: ["keep", "order"], lock: ["kpis"] } };
    const closed: Pick<HopUiView, "personalise"> = { personalise: false };
    expect([home.personalise, closed.personalise]).toEqual([{ allow: ["keep", "order"], lock: ["kpis"] }, false]);
    expect(showInputSchema.shape.replaces.safeParse("fig-1").success).toBe(true);
    expect(showInputSchema.shape.replaces.safeParse("Not An Id!").success).toBe(false);
  });
});

describe("0.33.0 (made_by.from, an edited image's parent; session_search, the sessions' words; additive)", () => {
  test("a serve with capability session_search answers a page of sessions, each hit naming its turn", () => {
    const cap: ServerCapability = "session_search";
    const page: SessionSearchPage = {
      results: [{ sessionId: "s", title: "Lighthouse", updatedAt: "2026-12-04T10:00:00.000Z", hits: [{ uuid: "a1", turn: "p1", role: "answer", snippet: "the lighthouse at dusk", ts: "2026-12-04T10:00:00.000Z" }] }],
      scanned: 25,
      skipped: 0,
      next: "2026-12-03T09:00:00.000Z|s0",
    };
    const last: SessionSearchPage = { results: [], scanned: 3, skipped: 1 };
    // @ts-expect-error a hit is a prompt or an answer, never tool output
    const tool: SessionSearchHit = { uuid: "t", role: "tool", snippet: "x", ts: "t" };
    expect([cap, SESSION_SEARCH_PATH, (JSON.parse(JSON.stringify(page)) as SessionSearchPage).results[0]?.hits[0]?.turn, last.next, tool.uuid]).toEqual(["session_search", "session-search", "p1", undefined, "t"]);
    expect(SESSION_SEARCH_QUERY_CHARS.min).toBeLessThan(SESSION_SEARCH_QUERY_CHARS.max);
    expect(SESSION_SEARCH_SESSIONS.default).toBeLessThanOrEqual(SESSION_SEARCH_SESSIONS.max);
  });
});

describe("0.32.0 (the viewer on ready, the what-if kind, memory you can see and correct; additive)", () => {
  test("a serve with capability viewer names the publication's author on ready; anyone else gets no viewer", () => {
    const capabilities: ServerCapability[] = ["principal", "viewer"];
    const author = { type: "ready", protocol: "yodex/2", capabilities, viewer: "author" } satisfies ServerMessage;
    const user = { type: "ready", protocol: "yodex/2", capabilities } satisfies ServerMessage;
    // @ts-expect-error only the author is ever named
    const editor: ServerMessage = { type: "ready", protocol: "yodex/2", capabilities, viewer: "editor" };
    const back = JSON.parse(JSON.stringify([author, user])) as ServerMessage[];
    expect(back.map((m) => (m.type === "ready" ? m.viewer : null))).toEqual(["author", undefined]);
    expect(editor.type).toBe("ready");
  });
});

describe("0.31.0 (SessionSummary.lastEventAt: when a live run last reported; additive)", () => {
  test("a listed live session may say when its run last reported; an idle one omits it", () => {
    const live: SessionSummary = { sessionId: "s", agentId: "a", status: "running", model: "m", updatedAt: "t", title: "t", live: true, lastEventAt: "2026-12-02T10:05:00.000Z" };
    const idle: SessionSummary = { sessionId: "i", agentId: "a", status: "idle", model: "m", updatedAt: "t", title: "t" };
    expect([live.lastEventAt, idle.lastEventAt]).toEqual(["2026-12-02T10:05:00.000Z", undefined]);
  });
});

describe("0.29.0 (attachment_files: uploads by reference; additive)", () => {

  const sha = "a".repeat(64);
  const upload = { type: "upload", sha256: sha, media_type: "image/png", name: "photo.png", size: 12 };

  test("an image or a document in a message takes an upload reference; an inline block still parses as before", () => {
    const cap: ServerCapability = "attachment_files";
    expect(cap).toBe("attachment_files");
    expect(contentBlockSchema.parse({ type: "image", source: upload })).toEqual({ type: "image", source: upload } as never);
    expect(contentBlockSchema.parse({ type: "document", source: { ...upload, media_type: "application/pdf" } }).type).toBe("document");
    const inline = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    expect(contentBlockSchema.parse(inline)).toEqual(inline as never);
    expect(attachmentPath(sha)).toBe(`attachments/${sha}`);
  });

  test("a reference's sha256 is 64 lowercase hex characters, nothing else", () => {
    for (const bad of ["A".repeat(64), "a".repeat(63), "a".repeat(65), `../${"a".repeat(61)}`, `${"a".repeat(63)}/`, ""]) {
      expect(uploadSourceSchema.safeParse({ ...upload, sha256: bad }).success).toBe(false);
    }
    expect(uploadSourceSchema.safeParse({ ...upload, size: -1 }).success).toBe(false);
  });

  test("a tool result's images stay inline: no upload reference rides one", () => {
    expect(toolResultBlocksSchema.safeParse([{ type: "image", source: upload }]).success).toBe(false);
    expect(toolResultBlocksSchema.safeParse([{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]).success).toBe(true);
  });
});

describe("0.28.0 (media kinds and GenerateImage's block, the arc mark by declaration, hop_home, tools_admin; additive)", () => {

  test("the new capabilities are named, and the catalog is still harness.v1/1 (every addition is opt-in by declaration)", () => {
    const added: ServerCapability[] = ["hop_home", "tools_admin"];
    expect([added.length, DISPLAY_CATALOG, [...MEDIA_KINDS], [...CHART_OPTIONAL_MARKS]]).toEqual([2, "harness.v1/1", ["image", "image_set", "audio", "video", "file"], ["arc"]]);
  });
});

describe("0.27.1 (one line again: main and next/ws merged; additive)", () => {
  test("the capabilities of both lines are named", () => {
    const both: ServerCapability[] = ["live_attach", "concurrent_runs", "session_archive", "incognito", "display"];
    const init: SystemInitEvent = { type: "system", subtype: "init", sessionId: "s", agentId: "a", model: "m", cwd: "/w", ts: "t", sandbox: { platform: "none", filesystem: null, network: null, required: false, reason: "off" } };
    expect([both.length, init.sandbox?.platform]).toEqual([5, "none"]);
  });
});

describe("0.26.8 (display protocol: tool_result.display, run.display, capability display; additive)", () => {
  test("display is optional on tool_result and on run; the capability is named", () => {
    const envelope: DisplayEnvelope = { v: 1, block_id: "fig-1", revision: 1, op: "snapshot", level: "text", fallback: { text: "Runs out on 17 Dec, four days before PO 4471." }, source: { by: "model" }, status: "repairing" };
    const shown: ToolResultEvent = { type: "tool_result", toolUseId: "tu", toolName: "Show", content: "c", display: [envelope], isError: false, ts: "t" };
    const before: ToolResultEvent = { type: "tool_result", toolUseId: "tu", toolName: "Read", content: "c", isError: false, ts: "t" };
    const caps: DisplayCaps = { v: 1, client: "web", levels: ["text", "block"], catalogs: ["harness.v1/1"], viewport: "desktop", theme: "light", locale: "en-US", timeZone: "UTC" };
    const run = { type: "run", requestId: "r", prompt: "p", display: caps } satisfies ClientMessage;
    const cap: ServerCapability = "display";
    // @ts-expect-error a text envelope carries no kind
    const kinded: DisplayEnvelope = { ...envelope, kind: "chart" };
    expect([shown.display?.length, "display" in before, run.display.client, cap, kinded.level]).toEqual([1, false, "web", "display", "text"]);
  });
});

describe("0.26.7 (E-17: system/init names the sandbox that confines the session's commands, additive)", () => {
  test("sandbox is optional on system/init; local, remote and none records are typed", () => {
    const local: SandboxRecord = { platform: "bwrap", filesystem: "readOnly", network: "none", required: true };
    const remote: SandboxRecord = { platform: "remote", filesystem: null, network: null, required: true, template: "hands" };
    const none: SandboxRecord = { platform: "none", filesystem: null, network: null, required: false, reason: "off" };
    const init: SystemInitEvent = { type: "system", subtype: "init", sessionId: "s", agentId: "a", model: "m", cwd: "/w", ts: "t", sandbox: local };
    const before: SystemInitEvent = { type: "system", subtype: "init", sessionId: "s", agentId: "a", model: "m", cwd: "/w", ts: "t" };
    // @ts-expect-error firecracker is a remote sandbox, recorded as remote with its template
    const fc: SandboxRecord = { platform: "firecracker", filesystem: null, network: null, required: false };
    // @ts-expect-error the reason is a code, never the refusal's text
    const text: SandboxRecord = { platform: "none", filesystem: null, network: null, required: false, reason: "bubblewrap (bwrap) is not installed" };
    const codes: SandboxNoneReason[] = ["off", "missing", "cannot_confine", "unsupported"];
    expect([text.platform, codes.length]).toEqual(["none", 4]);
    expect([init.sandbox?.platform, remote.template, none.reason, "sandbox" in before, fc.required]).toEqual(["bwrap", "hands", "off", false, false]);
  });
});

describe("0.26.2 (the gateway's spend codes on a model refusal: additive)", () => {
  test("wallet_empty, budget_unavailable and billing_unavailable ride a refusal beside budget_exceeded", () => {
    const codes: SpendCode[] = ["budget_exceeded", "wallet_empty", "budget_unavailable", "billing_unavailable"];
    const refusals: ModelRefusal[] = codes.map((code) => ({ code, model: "claude-opus-5-5", hop: "infra", reason: "gateway", message: "m" }));
    const results: ResultEvent[] = refusals.map((refusal) => ({ type: "result", subtype: "error", reason: refusal.message, refusal, numTurns: 1, usage: emptyUsage(), ts: "t" }));
    // @ts-expect-error insufficient_quota is the OpenAI wire's error type, not a code
    const wrong: ModelRefusal = { code: "insufficient_quota", model: "m", hop: "h", message: "m" };
    expect([results.map((r) => r.refusal?.code), wrong.hop]).toEqual([codes, "h"]);
  });

  test("a cap's subject may be tag, or a subject this protocol does not name, as sent", () => {
    const tag: BudgetSubject = "tag";
    const spent: ModelRefusal = { code: "budget_exceeded", model: "m", hop: "h", reason: "gateway", message: "m", subject: tag };
    const newer: ModelRefusal = { ...spent, subject: "org" };
    expect([spent.subject, newer.subject]).toEqual(["tag", "org"]);
  });
});

describe("0.26.1 (a parked call's tool and arguments: additive)", () => {
  test("pendingApproval may carry toolName and args, on the result event and on the session's history", () => {
    const pending: PendingApproval = { command: "send_email", reason: "approval_required", toolName: "mcp__mail__send", args: '{"to":"a@b.c"}' };
    const result: ResultEvent = { type: "result", subtype: "needs_approval", numTurns: 1, usage: emptyUsage(), ts: "t", pendingApproval: { ...pending } };
    const bare: PendingApproval = { command: "rm -rf build", reason: "approval_required" };
    expect([result.pendingApproval?.toolName, result.pendingApproval?.args, bare.toolName]).toEqual(["mcp__mail__send", '{"to":"a@b.c"}', undefined]);
  });
});

describe("0.26.0 (C8 delegated credential, C2 page context: additive)", () => {

  const cred: DelegatedCredential = { kind: "mlpal_user", token: "eyJh.eyJi.sig", expiresAt: 1_800_000_000_000, subject: "user:42" };

  test("delegated rides run and the three answer messages; the page context rides run as `context`", () => {
    const page: PageContextV1 = { v: 1, seq: 0, surface: "dashboard", routeId: "home", route: "/dashboard", title: "Dashboard home" };
    const run = { type: "run", requestId: "r", sessionId: "s", prompt: "list my agents", delegated: cred, context: page } satisfies ClientMessage;
    const perm = { type: "permission_response", id: "a", decision: "allow", delegated: cred } satisfies ClientMessage;
    const question = { type: "question_response", id: "q", outcome: { declined: false, answers: [] }, delegated: cred } satisfies ClientMessage;
    const approval = { type: "approval_response", sessionId: "s", decision: "allow", parkId: "p", delegated: cred } satisfies ClientMessage;
    expect([run, perm, question, approval].map((m) => m.delegated.kind)).toEqual(["mlpal_user", "mlpal_user", "mlpal_user", "mlpal_user"]);
    // @ts-expect-error a send carries no credential
    const send: ClientMessage = { type: "send", sessionId: "s", text: "x", delegated: cred };
    expect(send.type).toBe("send");
  });

  test("C1 §7.2/§7.4: secret_reveal and abuse_flag frames, the secret_revealed client frame, history cards", () => {
    const reveal = { type: "secret_reveal", sessionId: "s", toolUseId: "t1", kind: "api_key", key_id: "812", key_prefix: "mlpal_sk_abcd1234...", label: "ci", handle: "rvl_x", expires_at: "2026-11-04T21:05:00Z" } satisfies ServerMessage;
    const flag = { type: "abuse_flag", sessionId: "s", requestId: "r", reason: "off_topic" } satisfies ServerMessage;
    const redeemed = { type: "secret_revealed", sessionId: "s", toolUseId: "t1" } satisfies ClientMessage;
    const page = { type: "session_history", sessionId: "s", messages: [], secretReveals: [{ toolUseId: "t1", kind: "api_key", key_id: "812", key_prefix: "p", label: "ci", expires_at: "x", state: "revealed" }] } satisfies ServerMessage;
    expect([reveal.handle, flag.reason, redeemed.toolUseId, page.secretReveals[0]!.state]).toEqual(["rvl_x", "off_topic", "t1", "revealed"]);
  });

  test("the capabilities and the refusal codes are typed", () => {
    const caps: ServerCapability[] = ["delegated_credentials", "page_context", "secret_reveal", "abuse_flag", "live_attach"];
    const codes: ErrorCode[] = ["delegated_not_accepted", "delegated_not_declared", "delegated_subject_mismatch", "delegated_invalid", "delegated_expired"];
    expect([caps.length, codes.length]).toEqual([5, 5]);
    // @ts-expect-error only mlpal_user exists in v1
    const other: DelegatedCredential = { ...cred, kind: "gmail" };
    expect(other.subject).toBe("user:42");
  });
});

describe("0.25.0 (session_history.pendingQueue, D-63: additive)", () => {

  test("a newest history page may list this person's UI-queued runs, each with its words; the field is optional", () => {
    const run: PendingQueuedRun = { requestId: "rq-ui", position: 2, inboxSeq: 7, prompt: "and then?", blocks: [{ type: "text", text: "see" }] };
    const page = { type: "session_history", sessionId: "s1", messages: [], pendingQueue: [run, { requestId: "rq-2", position: 3, inboxSeq: 8, prompt: "x" }] } satisfies ServerMessage;
    const before = { type: "session_history", sessionId: "s1", messages: [] } satisfies ServerMessage;
    expect([page.pendingQueue.map((r) => r.requestId), "pendingQueue" in before]).toEqual([["rq-ui", "rq-2"], false]);
  });
});

describe("0.24.0 (model_fallback, D-53: additive)", () => {

  test("a model_fallback is a persisted SDK message naming the asked-for and the answering model", () => {
    const e: ModelFallbackEvent = { type: "model_fallback", from: "claude-opus-5", to: "gpt-5.6-sol", reason: "gateway 502: upstream 401", code: "http_5xx", ts: "t" };
    expect(isPersisted(e)).toBe(true);
  });
});

describe("0.23.0 (queue in connection mode, P2 1.1: additive)", () => {

  test("the queue frames are server messages, withdraw and watch.noticesAfter are client messages, and the codes are typed", () => {
    const queued: QueuedFrame = { type: "queued", requestId: "r1", sessionId: "s1", position: 2, inboxSeq: 7 };
    const replay: QueuedFrame = { type: "queued", requestId: "r1", sessionId: "s1", position: null, inboxSeq: 7, replayed: true };
    const rejected: InboxRejectedFrame = { type: "inbox_rejected", sessionId: "s1", requestId: "r1", code: "withdrawn", seq: 12 };
    const withdrawn: WithdrawnFrame = { type: "withdrawn", requestId: "r1", sessionId: "s1" };
    const codes: ErrorCode[] = ["inbox_full", "request_id_conflict", "queue_unavailable", "withdraw_refused", "approval_id_required", "approval_stale"];
    const full = { type: "error", requestId: "r1", sessionId: "s1", code: "inbox_full", message: "m", pending: 32, limit: 32, retryAfterS: 5 } satisfies ServerMessage;
    const refused = { type: "error", requestId: "r1", sessionId: "s1", code: "withdraw_refused", state: "consumed", message: "m" } satisfies ServerMessage;
    const server: ServerMessage[] = [queued, replay, rejected, withdrawn, full, refused];
    const withdraw: WithdrawMessage = { type: "withdraw", requestId: "r1", sessionId: "s1" };
    const client: ClientMessage[] = [withdraw, { type: "watch", sessionId: "s1", noticesAfter: 11 }, { type: "watch", sessionId: "s1" }];
    const capability: ServerCapability = "queue";
    expect([server.map((m) => m.type), client.map((m) => m.type), codes.length, capability]).toEqual([
      ["queued", "queued", "inbox_rejected", "withdrawn", "error", "error"],
      ["withdraw", "watch", "watch"],
      6,
      "queue",
    ]);
  });
});

describe("0.22.5 (SessionStoreGrant: the session store credential on the messages that write)", () => {

  test("a grant rides run, permission_response, question_response and approval_response", () => {
    const store: SessionStoreGrant = { leaseId: "lease_1", token: "test-token", url: "http://store:7100/v1" };
    const messages = [
      { type: "run", requestId: "r", sessionId: "s", prompt: "p", store },
      { type: "permission_response", id: "p1", decision: "allow", store },
      { type: "question_response", id: "parked:s", outcome: { declined: false, answers: [] }, store },
      { type: "approval_response", sessionId: "s", decision: "deny", store },
    ] satisfies ClientMessage[];
    expect(messages.map((m) => JSON.parse(JSON.stringify(m)).store)).toEqual([store, store, store, store]);
    const readOnly: SessionStoreGrant = { token: "test-token" };
    expect(readOnly.leaseId).toBeUndefined();
    // @ts-expect-error a read carries no grant
    const load: ClientMessage = { type: "load_session", sessionId: "s", store };
    expect(load.type).toBe("load_session");
  });
});

describe("0.36.0 (standing allows: list and revoke what a person allowed; additive)", () => {
  test("a serve may list a person's standing allows and take one back; each kind survives the wire", () => {
    const capability: ServerCapability = "standing_allows";
    const list = { type: "list_allows", requestId: "r1" } satisfies ClientMessage;
    const revokeGrant = { type: "revoke_allow", requestId: "r2", allow: { kind: "session", sessionId: "s1", key: "Bash:git" } } satisfies ClientMessage;
    const revokeRule = { type: "revoke_allow", requestId: "r3", allow: { kind: "rule", rule: "Bash(git push *)" } } satisfies ClientMessage;
    const allows: StandingAllow[] = [
      { kind: "session", sessionId: "s1", key: "Bash:git", covers: "git commands", at: "2026-12-05T10:00:00.000Z" },
      { kind: "rule", rule: "Bash(git push *)", file: ".yodex/settings.json" },
    ];
    const answer: ServerMessage = { type: "allows", requestId: "r1", allows };
    const refused: ServerMessage = { type: "error", requestId: "r2", code: "allow_not_found", message: "nothing standing matches it" };
    const code: StandingAllowRefusal = "allow_unavailable";
    // @ts-expect-error a HOP's own rules are its author's: never a standing allow of the person's
    const hopRule: StandingAllow = { kind: "hop", rule: "Bash(kubectl get *)" };
    const back = JSON.parse(JSON.stringify({ list, revokeGrant, revokeRule, answer, refused })) as Record<string, ClientMessage | ServerMessage>;
    expect(back.answer).toEqual(answer);
    expect(back.revokeRule).toEqual(revokeRule);
    expect([capability, code, hopRule.kind, (back.refused as { code?: string }).code]).toEqual(["standing_allows", "allow_unavailable", "hop", "allow_not_found"]);
  });
});

describe("0.42.0 (a person's own HOPs on their own computer; the serve's chosen default model on ready; additive)", () => {
  test("version", () => {
    expect(HARNESS_PROTOCOL_VERSION).toBe("0.42.0");
    expect(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version).toBe("0.42.0");
  });

  test("the listing, its refusal, an install and an installed row's origin survive the wire; an older serve sends none", () => {
    const capability: ServerCapability = "hops_mine";
    const hop: MineHop = { id: "ohv_1", name: "orders-planner", version: "0.2.0", size: 1234, createdAt: "2026-12-16T10:00:00+00:00", versions: 2, installed: "0.1.0" };
    const listed = { type: "mine_hops", requestId: "r1", state: "ok", hops: [hop] } satisfies ServerMessage;
    const refused = { type: "mine_hops", requestId: "r2", state: "unavailable", reason: "session_required", message: "Your own HOPs are not available on this computer yet." } satisfies ServerMessage;
    const installed = { type: "hop_installed", requestId: "r3", hop: "orders-planner@0.2.0", existed: false } satisfies ServerMessage;
    const asks: ClientMessage[] = [{ type: "list_mine_hops", requestId: "r1" }, { type: "install_mine_hop", requestId: "r3", id: "ohv_1" }];
    const row: HopInfo = { name: "orders-planner", version: "0.2.0", source: "user", origin: "mine", current: false, warm: false };
    const older: HopInfo = { name: "coding", version: "1.0.0", source: "builtin", current: true, warm: true };
    // @ts-expect-error a refusal is one of the stable reasons
    const odd: MineHopsUnavailable = "forbidden";
    // @ts-expect-error a row is installed from the person's account or says nothing
    const elsewhere: HopInfo = { ...older, origin: "catalog" };
    const code: ErrorCode = "mine_install_failed";
    const back = JSON.parse(JSON.stringify({ listed, refused, installed, asks, row, older })) as Record<string, unknown>;
    expect(back).toEqual({ listed, refused, installed, asks, row, older });
    expect([capability, (back.older as HopInfo).origin, odd, elsewhere.name, code]).toEqual(["hops_mine", undefined, "forbidden", "coding", "mine_install_failed"]);
  });

  test("a serve started on a model says so; one started without a model, or an older one, sends none", () => {
    const chosen = { type: "ready", protocol: "yodex/2", defaultModel: "gpt-6-luna" } satisfies ServerMessage;
    const plain = { type: "ready", protocol: "yodex/2" } satisfies ServerMessage;
    const back = JSON.parse(JSON.stringify([chosen, plain])) as ServerMessage[];
    expect(back.map((m) => (m.type === "ready" ? m.defaultModel : null))).toEqual(["gpt-6-luna", undefined]);
  });

  test("a serve with a quick review names the modes it reviews in; one without, or an older one, names none", () => {
    const reviewed = { type: "ready", protocol: "yodex/2", reviewedModes: ["cruise", "autopilot"] } satisfies ServerMessage;
    const plain = { type: "ready", protocol: "yodex/2" } satisfies ServerMessage;
    // @ts-expect-error a mode is one of the four
    const odd = { type: "ready", protocol: "yodex/2", reviewedModes: ["yolo"] } satisfies ServerMessage;
    const back = JSON.parse(JSON.stringify([reviewed, plain])) as ServerMessage[];
    expect(back.map((m) => (m.type === "ready" ? m.reviewedModes : null))).toEqual([["cruise", "autopilot"], undefined]);
    expect(odd.type).toBe("ready");
  });
});

describe("0.41.0 (a home block's needs and platform source; additive)", () => {

  test("a block not run for a need, a trust offer's sources and describe_hop's view survive the wire; an older serve sends none", () => {
    const capability: ServerCapability = "home_needs";
    const need: HomeBlockNeed = { kind: "binary", name: "mlpal", state: "absent", setup: "pip install mlpal-cli, then: mlpal login" };
    const block: HomeBlock = { id: "hops", title: "Your HOPs", kind: "kpis", as_of: "2026-12-15T10:00:00Z", stale: false, needs: [need], display: { v: 1, block_id: "hops", revision: 1, op: "snapshot", level: "text", fallback: { text: homeNeedSentence(need) }, source: { by: "host", origin: "home" }, title: "Your HOPs", status: "fallback_only" } as HomeBlock["display"] };
    const view: HomeView = { hop: "mlpal@0.2.13", starters: [], blocks: [], scripts: "not_trusted", trustable: true, sources: ["usage"] };
    const older: HomeBlock = { id: "hops", title: "Your HOPs", as_of: null, stale: false, display: null };
    // @ts-expect-error a need is a binary, an MCP server or a platform source
    const odd: HomeBlockNeed = { kind: "secret", name: "x", state: "absent" };
    // @ts-expect-error a source is one of the engine's own (HOME_SOURCES)
    const anywhere: HomeView = { hop: "x@1", starters: [], blocks: [], sources: ["https://example.com"] };
    const back = JSON.parse(JSON.stringify({ block, view, older })) as { block: HomeBlock; view: HomeView; older: HomeBlock };
    expect(back).toEqual({ block, view, older });
    expect([capability, back.older.needs, odd.kind, anywhere.hop]).toEqual(["home_needs", undefined, "secret", "x@1"]);
  });

  test("every need has one plain sentence, and a platform one names what is read", () => {
    const sentences = HOME_NEED_STATES.flatMap((state) => HOME_NEED_KINDS.map((kind) => homeNeedSentence({ kind, name: kind === "platform" ? "usage" : "mlpal", state })));
    for (const s of sentences) expect(s).toMatch(/^[A-Z][^\n\t]{10,240}[.]$/);
    expect(homeNeedSentence({ kind: "platform", name: "usage", state: "not_admitted" })).toContain(HOME_SOURCES.usage.what);
    expect(homeNeedSentence({ kind: "binary", name: "mlpal", state: "unchecked" })).toBe("Needs mlpal, which could not be checked just now.");
    expect(HOME_SOURCE_NAMES).toEqual(["usage"]);
    expect(HOME_NEED_REF.test("binary:mlpal")).toBe(true);
    expect(["secret:x", "binary:", "mcp:a b", "binary:-x"].some((r) => HOME_NEED_REF.test(r))).toBe(false);
  });
});

describe("0.40.0 (where the engine runs and whether web search is on, on ready; additive)", () => {

  test("a local serve names this computer and says web search is off and why; an older serve sends neither", () => {
    const capabilities: ServerCapability[] = ["machine", "web_search_state"];
    const local = { type: "ready", protocol: "yodex/2", capabilities, machine: { where: "local", name: "Alex's MacBook Pro" }, webSearch: { on: false, reason: "not signed in" } } satisfies ServerMessage;
    const cloud = { type: "ready", protocol: "yodex/2", capabilities, machine: { where: "cloud" }, webSearch: { on: true } } satisfies ServerMessage;
    const older = { type: "ready", protocol: "yodex/2" } satisfies ServerMessage;
    // @ts-expect-error the engine runs on this computer or in a cloud workspace, nowhere else
    const elsewhere: ServerMessage = { type: "ready", protocol: "yodex/2", machine: { where: "edge" } };
    const back = JSON.parse(JSON.stringify([local, cloud, older])) as ServerMessage[];
    expect(back).toEqual([local, cloud, older]);
    expect(back.map((m) => (m.type === "ready" ? [m.machine?.where, m.webSearch?.on] : null))).toEqual([["local", false], ["cloud", true], [undefined, undefined]]);
    expect(elsewhere.type).toBe("ready");
  });
});

describe("0.39.0 (Keep live; trust bound to the files shown; additive)", () => {
  test("make_live, trust_live and their frames, a live home block and a bound trust survive the wire", () => {
    const capability: ServerCapability = "home_live";
    const make = { type: "make_live", requestId: "r1", hop: "acme-ops", kept_id: "k-ab12" } satisfies ClientMessage;
    const trustLive = { type: "trust_live", requestId: "r2", hop: "acme-ops", kept_id: "k-ab12", digest: "a".repeat(64) } satisfies ClientMessage;
    const trust = { type: "trust_hop", requestId: "r3", hop: "acme-ops@0.2.1", digest: "b".repeat(64) } satisfies ClientMessage;
    const made: ServerMessage = { type: "live_made", requestId: "r1", hop: "acme-ops", kept_id: "k-ab12", outcome: "snapshot", reason: "no_data_source", message: "Kept as a snapshot.", version: 3, overlay: null };
    const home: ServerMessage = {
      type: "home",
      requestId: "r4",
      hop: "acme-ops@0.2.1",
      starters: [],
      blocks: [],
      scripts: "not_trusted",
      trustable: true,
      trust_digest: "b".repeat(64),
      trust_reason: "changed",
      live: [{ id: "k-ab12", title: "Lots", as_of: null, stale: false, display: null, error: "trust_lost", trust_digest: "a".repeat(64) }],
    };
    const refused: ServerMessage = { type: "error", requestId: "r3", code: "hop_changed", message: "changed" };
    const back = JSON.parse(JSON.stringify([make, trustLive, trust, made, home, refused]));
    expect(back).toEqual([make, trustLive, trust, made, home, refused]);
    expect(capability).toBe("home_live");
  });
});

describe("0.38.0 (a model switch says its family and its end; additive)", () => {

  test("a cross-family switch and the main model's return are persisted model_fallback events that survive the wire", () => {
    const away: ModelFallbackEvent = { type: "model_fallback", from: "claude-opus-5-5", to: "gpt-6.2-sol", reason: "gateway 503 overloaded_error", code: "http_5xx", family: "cross", ts: "t" };
    const back: ModelFallbackEvent = { type: "model_fallback", from: "gpt-6.2-sol", to: "claude-opus-5-5", reason: "", code: "restored", family: "cross", restored: true, ts: "t" };
    const change: ModelFamilyChange[] = ["same", "cross"];
    expect([isPersisted(away), isPersisted(back)]).toEqual([true, true]);
    expect(JSON.parse(JSON.stringify([away, back]))).toEqual([away, back]);
    expect(change).toHaveLength(2);
  });
});

describe("0.37.0 (acceptance criteria: run.criteria, run.waive, the criteria kind; additive)", () => {

  test("a run carries criteria and waivers; an ask names the criterion it serves; a row counts them; each survives the wire", () => {
    const capability: ServerCapability = "criteria";
    const run = { type: "run", requestId: "r1", prompt: "Fix the flaky test", criteria: [{ id: "green", text: "The suite passes three times in a row" }], waive: [{ id: "docs", note: "Not this time" }] } satisfies ClientMessage;
    const ask: ServerMessage = { type: "permission_request", id: "a1", sessionId: "s1", toolName: "Bash", input: { command: "bun test" }, criterion: { id: "green", text: "The suite passes three times in a row" } };
    const spec: CriteriaSpec = { items: [{ id: "green", text: "The suite passes three times in a row", status: "met", by: "agent", evidence: [{ text: "3 runs, 0 failures", ref: { tool_use_id: "toolu_1" }, verified: true }] }] };
    const row: Pick<SessionSummary, "criteria"> = { criteria: { total: 3, met: 1, not_met: 1, waived: 0 } };
    const refused: ServerMessage = { type: "error", requestId: "r1", code: "criteria_invalid", message: "at most 12 criteria" };
    const code: CriteriaRefusal = "criteria_invalid";
    const back = JSON.parse(JSON.stringify({ run, ask, spec, row, refused })) as Record<string, unknown>;
    expect(back).toEqual({ run, ask, spec, row, refused });
    expect([capability, code]).toEqual(["criteria", "criteria_invalid"]);
  });
});

describe("0.37.0 (project_allow: \"Always allow in this project\"; additive)", () => {
  test("an ask may offer a project allow with the rule it writes; the answer and its record name the scope; each survives the wire", () => {
    const capability: ServerCapability = "project_allow";
    const offer: ProjectAllowOffer = { rule: "Bash(bun test *)", file: ".yodex/settings.json" };
    const ask: ServerMessage = { type: "permission_request", id: "a1", sessionId: "s1", toolName: "Bash", input: { command: "bun test src" }, offers: ["once", "session", "project"], projectAllow: offer, grantCovers: "bun commands" };
    const answer = { type: "permission_response", id: "a1", decision: "allow", scope: "project" } satisfies ClientMessage;
    const record: AskAnswered = { decision: "allow", by: "person", scope: "project", covers: "Bash(bun test *)", at: "2026-12-05T10:00:00.000Z" };
    const back = JSON.parse(JSON.stringify({ ask, answer, record })) as Record<string, unknown>;
    expect(back).toEqual({ ask, answer, record });
    expect(capability).toBe("project_allow");
  });
});

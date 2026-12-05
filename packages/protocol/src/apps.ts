import type { AppToolResult } from "./display/app.js";

/**
 * (capability "apps") An author widget calls a tool of its own MCP server through the host (DISPLAY-PROTOCOL-v0 §9.3,
 * MCP Apps `tools/call`). The page's bridge names the server from the widget's envelope, never from the frame, so a
 * widget reaches only its own server. A tool the server marks read-only runs at once; any other one is answered
 * `needs_approval` with what the host's approval card shows and a single-use `approval_id`, bound to the principal,
 * session, block, server, tool and arguments, which expires. The call runs only when it is sent again with that id and
 * the person's decision; serve consumes the id and records the decision on the session. Model-written apps call no
 * tools.
 */
export interface AppCallMessage {
  type: "app_call";
  requestId: string;
  sessionId: string;
  /** The block whose widget asked (for the log only). */
  blockId: string;
  server: string;
  tool: string;
  arguments: Record<string, unknown>;
  /** The person's answer on the host's approval card to the `needs_approval` that carried this id. */
  approval?: { id: string; decision: "allow" | "deny" };
}

/** How long an approval id waits for the person's answer. */
export const APP_APPROVAL_TTL_S = 120;

/** What the tool is, as the approval card names it. */
export interface AppToolInfo {
  name: string;
  title?: string;
  description?: string;
  /** The server's `readOnlyHint`. */
  read_only: boolean;
}

/** Why a call was refused without running: no such server or tool, a tool the server keeps from apps (`visibility`
 *  without "app"), one the HOP does not allow, arguments too large, or a server that is not connected. */
/** `approval_invalid`: an approval id that is unknown, spent, expired or bound to another call. `declined`: the person
 *  said no. `busy`: over this session's rate. */
export type AppCallRefusal = "unknown_tool" | "not_for_apps" | "not_allowed" | "too_large" | "unavailable" | "unknown_session" | "approval_invalid" | "declined" | "busy";

export type AppCallResultMessage =
  | { type: "app_call_result"; requestId: string; outcome: "done"; tool: AppToolInfo; result: AppToolResult }
  | { type: "app_call_result"; requestId: string; outcome: "needs_approval"; tool: AppToolInfo; approval_id: string; expires_in_s: number; arguments: Record<string, unknown> }
  | { type: "app_call_result"; requestId: string; outcome: "refused"; code: AppCallRefusal; message: string };

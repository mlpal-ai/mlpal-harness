import type { HomeOverlay } from "./ui-state.js";

/**
 * 0.39.0, additive (capability `home_live`): "Keep live". A person keeps a chart, tiles or a table from a session on
 * their HOP's home (ui-state.ts, a snapshot) and asks the serve to keep it current (`make_live`). The serve finds the
 * block's session and the tool calls it was drawn from, has the cheapest model the HOP allows write a small script
 * that reads the same workspace files again, runs it once as a home script runs, checks what it prints as a home
 * block and that it has the kept block's shape, and only then marks the kept block `live`. Anything short of that
 * leaves the snapshot, with the reason (`live_made.outcome: "snapshot"`).
 *
 * - The script is the person's: kept in their own area beside their overlay, never in the HOP's folder (the HOP's
 *   trust is unchanged), and trusted at creation by its hash; a changed file is not run until the person trusts it
 *   again (`HomeBlock.error: "trust_lost"`, `trust_live`).
 * - It runs as the HOP's own blocks run (home.ts): the serve's sandbox and the HOP's deny rules, 10 s and 256 KiB,
 *   checked as a home block, sharing the home's two script slots. Its refreshes ride the home frame (`HomeView.live`)
 *   and `home_update`, by the kept id.
 * - A live block counts toward `UI_STATE_LIMITS.kept`; the author's `HOME_LIMITS.blocks` stays 4.
 */

export const LIVE_LIMITS = {
  /** One `make_live`, from the request to `live_made`, model attempts and test runs included. */
  makeTimeoutMs: 90_000,
  /** Model attempts per `make_live`: the second is told why the first was refused. */
  modelAttempts: 2,
  /** A written script, as stored (the engine's guard included). */
  scriptBytes: 16 * 1024,
  /** A live block's refresh when it is made. */
  refreshDefault: "15m",
} as const;

/** The person asks the serve to keep the kept block `kept_id` of their overlay of `hop` (a HOP name) live. */
export interface MakeLiveMessage {
  type: "make_live";
  requestId: string;
  hop: string;
  kept_id: string;
}

/** The person trusts a live block's script as it is now on disk (`digest`: the `trust_digest` its block carried). */
export interface TrustLiveMessage {
  type: "trust_live";
  requestId: string;
  hop: string;
  kept_id: string;
  digest: string;
}

/**
 * The end of a `make_live`. `live`: the kept block now carries `live` and refreshes with the home. `snapshot`: it stays
 * the snapshot it was; `reason` says why and `message` says it in one sentence for the person. `version` and
 * `overlay` are the overlay as stored now (a client re-bases its next write on them).
 */
export interface LiveMadeFrame {
  type: "live_made";
  requestId: string;
  hop: string;
  kept_id: string;
  outcome: "live" | "snapshot";
  reason?: LiveRefusal;
  message?: string;
  version: number;
  overlay: HomeOverlay | null;
}

export interface LiveTrustedFrame {
  type: "live_trusted";
  requestId: string;
  hop: string;
  kept_id: string;
}

export type LiveClientMessage = MakeLiveMessage | TrustLiveMessage;
export type LiveServerMessage = LiveMadeFrame | LiveTrustedFrame;

/**
 * Why a kept block stayed a snapshot (`live_made.reason`), or why a live message was refused (`error.code`).
 * - `live_unavailable`: this serve keeps no live blocks (no model, home scripts off, a hosted or assigned engine).
 * - `kept_not_found`: the person's overlay of that HOP has no kept block of that id (read it again).
 * - `kind_not_live`: only a chart, tiles or a table can be kept live.
 * - `source_not_found`: the block's session, or that revision of the block in it, is gone.
 * - `no_data_source`: the block was not drawn from anything a script can read again (the model typed its numbers, or
 *   they came from the web, an MCP tool or a command whose source the script cannot reach).
 * - `generation_failed`: the model call failed, timed out, or wrote no usable script.
 * - `validation_failed`: the script ran but failed, or what it printed is not a block of the kept block's shape.
 * - `live_busy`: (trust_live) the block is being made live right now.
 */
export type LiveRefusal = "live_unavailable" | "kept_not_found" | "kind_not_live" | "source_not_found" | "no_data_source" | "generation_failed" | "validation_failed" | "live_busy";

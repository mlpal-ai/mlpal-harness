import type { BlockDisplay, TextDisplay } from "./display/envelope.js";
import type { HomeTrustOffer } from "./hop-install.js";
import type { HomePersonalise } from "./ui-state.js";
import type { HomeBlockSize, HomeToolView, HopVocabulary } from "./home-authoring.js";
import type { HopUiApps } from "./display/app.js";
import type { CriterionInput } from "./criteria.js";
import type { HomeBlockNeed, HomeSourceName } from "./home-needs.js";

/**
 * The HOP-shaped home (WAVE-3-HOP-SHAPED-HOME §2–3, DISPLAY-PROTOCOL-v0 §11), first version: a HOP's author declares
 * starters and up to four home blocks, each fed by one script the HOP ships; the engine runs the scripts with no model
 * call, validates what each prints as a Show block, and serves the result behind the capability `hop_home`.
 *
 * Messages: `get_home {requestId, hop?}` → `home {requestId, hop, starters, blocks}` at once (the cached view), then a
 * `home_update {hop, block}` on the same connection for each block as its refresh ends. A HOP without `ui` answers
 * empty `starters` and `blocks`: the client draws the home it draws today.
 */

/** The kinds a home block may declare (`ui.home.blocks[].kind`) and print. */
export const HOME_BLOCK_KINDS = ["chart", "kpis", "grid"] as const;
export type HomeBlockKind = (typeof HOME_BLOCK_KINDS)[number];

/** The limits of the first version's `ui` section, enforced by the HOP loader. */
export const HOME_LIMITS = {
  starters: 4,
  starterChars: 60,
  blocks: 4,
  titleChars: 120,
  /** `ui.home.headline`, one line under the HOP's name. */
  headlineChars: 120,
  /** `refresh` is at least this many minutes; default 15. */
  refreshMinMinutes: 5,
  refreshMaxMinutes: 24 * 60,
  refreshDefault: "15m",
  /** A block whose last attempt is younger than this is not run again on `get_home` (WAVE-3 §3: the scripts' CLI calls
   *  are metered, and a page reloaded in a loop must not become a loop of them). A person's Try again on a block whose
   *  last run failed is not held by it (HomeRetry). */
  rerunAfterMs: 60_000,
  /** A block's first run in this process that fails after at least this long (or times out) runs once more at once: a
   *  cold start (a CLI's first run on a new copy, its credential helper still deciding) is the likely cause, and a
   *  second run is warm. Once per block per resolver, so a script that always hangs costs one extra run, never a loop. */
  slowFirstFailureMs: 5_000,
  /** One script's wall time and stdout. */
  scriptTimeoutMs: 10_000,
  scriptOutputBytes: 256 * 1024,
  /** Scripts of one HOP running at once. */
  concurrency: 2,
} as const;

/**
 * `ui.detail`: the most a hosted user of the HOP may choose to see of its work. `summary` is the answer and what needs
 * them, `steps` adds each step in plain words, `developer` is everything the builder sees. A client caps a hosted user
 * at `summary` when it is absent; the HOP's own author, and anyone in their own workspace, is never capped.
 */
export const HOP_UI_DETAILS = ["summary", "steps", "developer"] as const;
export type HopUiDetail = (typeof HOP_UI_DETAILS)[number];

/** `ui` as `describe_hop` shows it (`HopView.ui`): what hop.yaml declares, script paths relative to the HOP's directory. */
export interface HopUiView {
  starters: string[];
  /** A block has `script` or (0.37.0, home-authoring.ts) `tool`, never both; `size` only when hop.yaml declares it. */
  home?: { headline?: string; blocks: Array<{ id: string; title: string; script?: string; tool?: HomeToolView; refresh: string; kind?: HomeBlockKind; size?: HomeBlockSize; /** 0.41.0 (home-needs.ts): as hop.yaml declares them, `binary:<name>` / `mcp:<name>`; absent when none. */ needs?: string[]; /** 0.41.0: the platform read the block's script is handed; absent when none. */ source?: HomeSourceName }> };
  /** Absent when hop.yaml does not set it. */
  detail?: HopUiDetail;
  /** W3-C (ui-state.ts): what a person may change on the home; absent when hop.yaml does not set it. */
  personalise?: HomePersonalise;
  /** (W3-A) Which apps the HOP's sessions may run (display/app.ts HOP_UI_APPS); absent when hop.yaml does not set it. */
  apps?: HopUiApps;
  /** (W3-A) Per MCP server, the only origins its widgets may reach; absent when hop.yaml does not set it. */
  widget_domains?: Record<string, string[]>;
  /** 0.37.0 (criteria.ts): default acceptance criteria per kind of task, for the person to pick when starting a run
   *  (`run.criteria`); absent when hop.yaml declares none. */
  criteria?: HopCriteriaTask[];
  /** 0.37.0 (home-authoring.ts): the HOP's own words; absent when hop.yaml does not set them. */
  vocabulary?: HopVocabulary;
}

/** 0.37.0: one kind of task a HOP declares default criteria for (`ui.criteria`). `task` names it as a person would pick
 *  it ("Fix a failing test"); a starter of the same words offers these criteria with it. */
export interface HopCriteriaTask {
  task: string;
  items: CriterionInput[];
}

/**
 * Why a block's last refresh did not produce a block. Present on a `HomeBlock` only when that refresh failed.
 * - `timeout`: the script ran past 10 s and was killed.
 * - `exit_nonzero`: it exited with a code other than 0.
 * - `output_too_large`: it printed over 256 KiB and was killed.
 * - `not_json`: stdout was not one JSON object.
 * - `invalid_block`: the object is not `{kind, spec, fallback, as_of?}`, or its block fails the Show checks.
 * - `kind_mismatch`: the block declares a `kind` in hop.yaml and the script printed another one.
 * - `denied`: the HOP's permission rules refuse running it.
 * - `interpreter_not_trusted`: a vendored HOP's script found no root-owned, read-only interpreter on PATH (or is not a
 *   .py or .sh file), so it was not run.
 * - `sandbox`: the sandbox took back something it wrote where a command may not write.
 * - `not_started`: it could not be started (no interpreter, the file is gone; a tool block's server is not connected
 *   or lists no such tool).
 * - `tool_error` (0.37.0, home-authoring.ts): a tool block's tool answered an error.
 * - `trust_lost` (0.39.0): not run because what it runs changed on disk since it was trusted. An author block: the HOP's
 *   files changed (ask `get_home` again: the home then offers the trust, hop-install.ts). A person's live block
 *   (live-blocks.ts): its script changed; the block carries `trust_digest` for `trust_live`.
 */
export type HomeRefreshError = "timeout" | "exit_nonzero" | "output_too_large" | "not_json" | "invalid_block" | "kind_mismatch" | "denied" | "interpreter_not_trusted" | "sandbox" | "not_started" | "tool_error" | "trust_lost";

/**
 * One home block as the client draws it.
 * - `display`: the last good block (`level: "block"`, `source: {by: "host", origin: "home"}`); or, when the block has
 *   never resolved but its newest script output had a valid fallback, that fallback alone (`level: "text"`,
 *   `status: "fallback_only"`); or null when nothing is known yet (never resolved, or never succeeded).
 * - `as_of`: when `display`'s data was true (the script's `as_of`, else when it ran), ISO 8601; null with no display.
 * - `stale`: `display` is not known to be current: its newest refresh failed (`error` says why), or it is older than the
 *   block's `refresh` and a refresh has not landed yet.
 * - `error`: present when the newest refresh failed. With `stale`, draw "Could not refresh"; with `display: null`, "Could
 *   not load".
 */
export interface HomeBlock {
  id: string;
  title: string;
  /** The kind hop.yaml declares for the block, present from the first `home` on (before any script ran), so a client
   *  can lay the home out before it fills; absent when the author declared none. A script that prints another kind
   *  leaves the block in its error state with `error: "kind_mismatch"`. */
  kind?: HomeBlockKind;
  /** 0.37.0 (home-authoring.ts): the size hop.yaml declares for the block; absent: `defaultBlockSize(kind)`. */
  size?: HomeBlockSize;
  as_of: string | null;
  stale: boolean;
  display: BlockDisplay | TextDisplay | null;
  error?: HomeRefreshError;
  /** 0.39.0: with `error: "trust_lost"` on a person's live block, the sha256 of its script as it is on disk now, for
   *  `trust_live` (live-blocks.ts). */
  trust_digest?: string;
  /** 0.41.0 (home-needs.ts, capability `home_needs`): the newest refresh did not run the block because something it
   *  needs is not here, or its run failed for want of something the host found missing (a `.py` block on a computer
   *  with no Python for it), one entry per unmet need (at most HOME_NEEDS_LIMITS.perBlock). Not an error: `error` is
   *  absent. `display` is the last good block (`stale`), or, when there is none, the first need's sentence as the text
   *  fallback (what an older client draws). Absent once the needs are met. */
  needs?: HomeBlockNeed[];
}

/**
 * Why a HOP's home scripts did not run, when they did not (then `blocks` is `[]`); a client may ignore it and draw the
 * starters alone.
 * - `not_trusted`: the HOP is not the person's or the platform's own code (installed from the catalog, or found in the
 *   workspace's `.yodex/hops`); only a builtin, image-vendored or `--hop <dir>` HOP runs home scripts, or (0.37.0,
 *   hop-install.ts) one the person trusted as its files are now.
 * - `off`: the serve's kill switch (`YODEX_HOME_SCRIPTS=off`).
 */
export type HomeScripts = "not_trusted" | "off";

/** The home of one HOP. `hop` is `name@version`. */
export interface HomeView extends HomeTrustOffer {
  hop: string;
  starters: string[];
  /** `ui.home.headline`: one line the HOP's author wrote (plain text, at most 120 characters), shown with the HOP's
   *  name; absent when there is none. */
  headline?: string;
  blocks: HomeBlock[];
  scripts?: HomeScripts;
  /** W3-C (ui-state.ts): what a person may change on this home, when hop.yaml sets `ui.personalise`; absent: anything
   *  (PERSONALISE_DEFAULT). */
  personalise?: HomePersonalise;
  /** 0.37.0 (home-authoring.ts): the HOP's own words, when hop.yaml sets `ui.vocabulary`. */
  vocabulary?: HopVocabulary;
  /** 0.39.0 (live-blocks.ts, capability `home_live`): the refreshes of the person's live kept blocks, `id` the kept id,
   *  read as `blocks` are; absent when the person keeps none live. They run whether or not the HOP's own scripts do. */
  live?: HomeBlock[];
  /** 0.41.0 (home-needs.ts): with `trustable`, the platform data the HOP's home reads with the person's sign-in, by
   *  name (HOME_SOURCES says each in words), so the offer says it before the person trusts; absent when it reads none. */
  sources?: HomeSourceName[];
  /** 0.42.0 (capability `home_retry`): what became of `get_home.retry`; absent when the request named no block. */
  retry?: HomeRetry;
}

/**
 * A person's Try again on one block (`get_home.retry`), answered with the view:
 * - `started`: it runs now; its `home_update` follows. A block whose last run failed (an error, or needs not met) always
 *   starts, whatever HOME_LIMITS.rerunAfterMs says; a block that is due starts as on any `get_home`;
 * - `running`: a run already under way is joined; its `home_update` follows;
 * - `fresh`: its last run succeeded less than HOME_LIMITS.rerunAfterMs ago, so nothing runs; `next_at` (ISO 8601) is
 *   when a `get_home` would run it again, for the client to say;
 * - `unknown`: no block of that id on this home (scripts off, or the home changed).
 */
export interface HomeRetry {
  block: string;
  outcome: "started" | "running" | "fresh" | "unknown";
  next_at?: string;
}

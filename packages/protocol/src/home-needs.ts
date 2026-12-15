/**
 * 0.41.0, additive (capability `home_needs`): what a home block needs in order to run, and the platform data the
 * engine reads for it. The rule behind it (15 Dec 2026): a home block's script stays free to read anything (a CLI on
 * the computer, a third-party API, a file); the HOP says what that takes, and the engine says calmly when it is not
 * there, per block, the same on every surface.
 *
 * - `ui.home.blocks[].needs`: entries of the HOP's own `requires` the block depends on, as `binary:<name>` (an entry
 *   of `requires.binaries`, with its `detect` and `setup`) or `mcp:<name>` (an entry of `requires.mcp`). The loader
 *   refuses a need that names no such entry. Before each refresh the engine checks them as preflight checks
 *   `requires`. A need that is not met is not an error: the block is not run, and it carries `needs` (`HomeBlock`):
 *   which entry, its state, and the entry's own `setup` text. A client draws that as one calm line.
 * - `ui.home.blocks[].source`: one read of the person's own MLPal data from the engine's closed list (`HOME_SOURCES`).
 *   The engine makes the call with this computer's MLPal credential and hands the block's script the answer on stdin
 *   as one JSON object, `{source, as_of, data}`; the script never holds a key. No sign-in, a sign-in the service does
 *   not accept for that read yet, or an organization's sign-in on a personal read are `needs` of kind `platform`.
 *   A failure of the read itself (a timeout, a 5xx, an answer that is not JSON) is the block's refresh error
 *   (`timeout`, `tool_error`), as a script's own failure is.
 * - Trust: both are part of hop.yaml, so of the HOP's trust digest. A trust offer lists the HOP's sources
 *   (`HomeView.sources`) so the person sees what the home reads with their sign-in before trusting it; an install
 *   says them too.
 * - Older clients: they ignore `needs`. A block with nothing good to show yet also carries the need's sentence
 *   (`homeNeedSentence`) as its text fallback, so an older client draws the same words.
 *
 *   ui:
 *     home:
 *       blocks:
 *         - { id: hops, title: Your published HOPs, script: ui/home/hops.py, kind: kpis, needs: [binary:mlpal] }
 *         - { id: spend, title: Gateway spend, script: ui/home/spend.py, kind: chart, source: usage }
 *   requires:
 *     binaries:
 *       - { name: mlpal, detect: "mlpal auth status", setup: "pip install mlpal-cli, then: mlpal login" }
 */

/**
 * The platform reads a block may name as its `source`, owned by the engine: each is one GET of one service with the
 * credential the engine already holds for it. `what` is how a client names it to the person (a trust offer, a need).
 * - `usage`: the gateway's daily usage of the signed-in person, the last 7 days (`GET /v1/usage/daily?days=7`).
 */
export const HOME_SOURCES = {
  usage: { what: "your MLPal gateway usage for the last 7 days" },
} as const;
export type HomeSourceName = keyof typeof HOME_SOURCES;
export const HOME_SOURCE_NAMES = Object.keys(HOME_SOURCES) as HomeSourceName[];

export const HOME_NEED_KINDS = ["binary", "mcp", "platform"] as const;
export type HomeNeedKind = (typeof HOME_NEED_KINDS)[number];

/**
 * Why a need is not met.
 * - A binary, as its `detect` reports it (preflight's states): `absent` (not installed), `unconfigured` (installed, not
 *   set up), `expired` (its sign-in lapsed), `no_perms` (signed in without access), `unchecked` (the check itself
 *   failed or ran out of time: said as such, never as absent).
 * - An MCP server: `not_connected`.
 * - A platform source: `signed_out` (no MLPal sign-in on this computer, or one the platform no longer accepts),
 *   `not_admitted` (signed in, and the service does not accept this computer's credential for that read yet: a change
 *   on MLPal's side, nothing for the person to do), `personal_only` (an organization's sign-in, and the read is of a
 *   person's own data).
 */
export const HOME_NEED_STATES = ["absent", "unconfigured", "expired", "no_perms", "unchecked", "not_connected", "signed_out", "not_admitted", "personal_only"] as const;
export type HomeNeedState = (typeof HOME_NEED_STATES)[number];

/** One unmet need of a block. `name` is the binary's or server's name as `requires` gives it, or the source's.
 *  `setup` is the `requires` entry's own text (a binary's `setup`), plain, when it has one. */
export interface HomeBlockNeed {
  kind: HomeNeedKind;
  name: string;
  state: HomeNeedState;
  setup?: string;
}

export const HOME_NEEDS_LIMITS = {
  /** Entries in one block's `needs`. */
  perBlock: 4,
  /** A `setup` text as a need carries it; longer is cut with an ellipsis. */
  setupChars: 400,
  /** A binary's or server's name. */
  nameChars: 64,
} as const;

/** `ui.home.blocks[].needs` entries: `binary:<name>` or `mcp:<name>`, the name as `requires` spells it. */
export const HOME_NEED_REF = /^(binary|mcp):([A-Za-z0-9][A-Za-z0-9_.-]{0,63})$/;

/** The one sentence a need is said in, by the engine (a block's text fallback) and by a client. Plain text. */
export function homeNeedSentence(n: Pick<HomeBlockNeed, "kind" | "name" | "state">): string {
  if (n.kind === "platform") {
    const what = n.name in HOME_SOURCES ? HOME_SOURCES[n.name as HomeSourceName].what : "this";
    if (n.state === "signed_out") return `Shows ${what} once this computer is signed in with MLPal.`;
    if (n.state === "personal_only") return `This computer is signed in for an organization, and this block shows ${what}, a personal view, so it is not shown here yet.`;
    return `Reading ${what} on this computer needs a change on MLPal's side; nothing is needed from you.`;
  }
  if (n.kind === "mcp") return `Needs the ${n.name} connection, which is not connected here.`;
  switch (n.state) {
    case "absent":
      return `Needs ${n.name} on this computer.`;
    case "unconfigured":
      return `Needs ${n.name} set up on this computer.`;
    case "expired":
      return `Needs ${n.name} signed in again on this computer.`;
    case "no_perms":
      return `Needs ${n.name} signed in with access to this.`;
    default:
      return `Needs ${n.name}, which could not be checked just now.`;
  }
}

import type { HomeBlockKind } from "./home.js";

/**
 * 0.37.0, additive (W5-H, roadmap item 12): what a HOP's author declares for its home beyond W3's first version, and
 * the one thing it adds to the person's layer.
 *
 * - A block's `size`: `half` shares a row with the next half block on a wide screen, `full` takes the row. Absent:
 *   `defaultBlockSize(kind)` (a table is half, tiles and a chart are full), which is the layout W3-3 drew.
 * - A block fed by one MCP tool call instead of a script (`ui.home.blocks[].tool`): the tool answers exactly what a
 *   script prints, `{kind, spec, fallback, as_of?}` as one JSON text, and is checked the same way. Only a read-only tool
 *   of a server the HOP requires is called; a refresh is one call, bounded as a script is.
 * - `vocabulary`: the HOP's own words for what it works on (`object`), for a session of it (`run`), and two labels
 *   (`verbs`). A client says them instead of its generic words on the home, the inbox, a run's header and the empty
 *   states, and falls back to its own for anything left out.
 * - The person's layer (ui-state.ts `HomeOverlay.sizes`): a size per block id, written only to a serve that lists the
 *   capability `home_sizes`. Resizing is arranging: `personalise.allow` must list `order`, and a locked block keeps
 *   the size its author gave it.
 */

export const HOME_BLOCK_SIZES = ["half", "full"] as const;
export type HomeBlockSize = (typeof HOME_BLOCK_SIZES)[number];

/** A block's size when its author declares none: a table shares its row, anything else takes it. */
export const defaultBlockSize = (kind: HomeBlockKind | undefined): HomeBlockSize => (kind === "grid" ? "half" : "full");

/** `ui.home.blocks[].tool` as `describe_hop` shows it: which tool of which server feeds the block. The call's
 *  arguments stay with the HOP (they are the author's, not the person's). */
export interface HomeToolView {
  server: string;
  tool: string;
}

export const VOCABULARY_LIMITS = {
  /** `object.one`, `object.many`, `run.one`, `run.many`. */
  nounChars: 40,
  /** `verbs.start`, `verbs.ask`. */
  labelChars: 40,
} as const;

/** A noun in its two forms, lowercase as it reads mid-sentence (`wafer lot`, `wafer lots`); a client capitalises it
 *  where a sentence starts. */
export interface HopNoun {
  one: string;
  many: string;
}

/**
 * `ui.vocabulary`. Every part is optional; a client falls back to its own word for each part left out.
 * - `object`: what the HOP works on (`incident`, `wafer lot`).
 * - `run`: what one session of the HOP is (`investigation`); the default is the client's (`session`).
 * - `verbs.start`: the label of the action that starts a run (`Start an investigation`); default `New session`.
 * - `verbs.ask`: the label of the action that asks about a block (`Ask about this incident`); default `Ask about this`.
 */
export interface HopVocabulary {
  object?: HopNoun;
  run?: HopNoun;
  verbs?: { start?: string; ask?: string };
}

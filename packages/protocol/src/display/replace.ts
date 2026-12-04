import { z } from "zod";
import { BLOCK_ID } from "./catalog.js";

/**
 * W3-C: "this block replaces that one". A block changed in place keeps its slot wherever it is drawn (the canvas, a
 * kept copy), and the person can undo the change. Two ways, both additive:
 *
 * - The same `block_id` again: a new revision of that block (DISPLAY-PROTOCOL-v0 §2.7). Nothing new on the wire.
 * - A new block that takes an earlier one's place (a chart redrawn as a table): Show's `replaces` names the earlier
 *   block, and the engine writes the envelope's `replaces` with the exact revision it took the place of, after checking
 *   that this session showed that block. A `replaces` naming no block of the session, or the block itself, is refused
 *   (VALIDATION_FAILED at `replaces`), so a client never meets one the engine let through; a client still treats one
 *   it cannot resolve as a new block.
 *
 * Undo is the person's, not a new revision: the canvas keeps which revision a slot shows (ui-state.ts `CanvasPin`), and
 * the agent hears of it with the person's next message. A client that draws no canvas shows a replacing block where it
 * was shown, as before; the terminal prints its text version with a line naming what it replaced.
 */

/** Show's input: the id of an earlier block of this session that this one takes the place of. */
export const replacesInputSchema = z
  .string()
  .regex(BLOCK_ID)
  .describe("optional: the block_id of an earlier block this one takes the place of (a chart redrawn as a table); to change a block, Show it again with its own block_id instead");

/** The envelope's: what the engine checked this block replaced. */
export const replacesSchema = z.object({ block_id: z.string().regex(BLOCK_ID), revision: z.number().int().positive() }).strict();
export type Replaces = z.infer<typeof replacesSchema>;

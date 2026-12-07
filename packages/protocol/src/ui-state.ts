import { z } from "zod";
import { BLOCK_ID } from "./display/catalog.js";
import { displayEnvelopeSchema, type DisplayEnvelope } from "./display/envelope.js";
import { plainText } from "./display/fields.js";
import { HOME_BLOCK_SIZES, type HomeBlockSize } from "./home-authoring.js";

/**
 * W3-C, home to session: what a person changes on the HOP's home and on a session's canvas, kept apart from what the
 * HOP's author declared (DISPLAY-PROTOCOL-v0 §11.4, prototype 11). Three layers, each stored in its own place:
 *
 * - the author's: `ui.home` and `ui.personalise` in hop.yaml (home.ts), changed only by a HOP release;
 * - the person's: a `HomeOverlay` per person per HOP, kept by the serve (`get_home_overlay` / `set_home_overlay`);
 * - the session's: a `SessionCanvas` per session, kept by the serve beside the session (`get_canvas` / `set_canvas`).
 *   The blocks themselves stay in the session's history: the canvas holds only what the person chose about them.
 *
 * Both documents are written whole with the version they were read at (`base_version`); a write from an older read is
 * refused `ui_state_stale`, so two tabs never silently overwrite each other. Additive: a
 * client that reads none of this draws today's home and transcript.
 */

/** Bounds the serve enforces on every write; a client checks them first. */
export const UI_STATE_LIMITS = {
  /** One session's canvas, as compact UTF-8 JSON. */
  canvasBytes: 16 * 1024,
  /** Pins, seen marks and hidden ids on one canvas, each. */
  canvasEntries: 64,
  boardTitleChars: 80,
  /** Canvases kept as boards, per person per workspace: a new one past this is refused `ui_state_full`. */
  boards: 50,
  /** Other canvases kept per person per workspace; past it the least recently written are dropped. */
  canvases: 500,
  /** One person's overlay of one HOP, as compact UTF-8 JSON. */
  overlayBytes: 512 * 1024,
  /** Blocks a person keeps on one home. */
  kept: 12,
  /** One kept block's display, as compact UTF-8 JSON. */
  keptBytes: 64 * 1024,
  /** Ids in an overlay's `order`, and in its `hidden`. */
  orderIds: 32,
  /** HOPs with an overlay, per person per workspace. */
  overlays: 20,
} as const;

/** A kept block's id: `k-` and 4 to 24 lowercase letters and digits. Never an author's block id (those have no `k-`
 *  prefix by convention, and a collision is refused). */
export const KEPT_ID = /^k-[a-z0-9]{4,24}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const HOP_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HOP_LABEL = /^[a-z0-9][a-z0-9-]{0,63}(@\d+\.\d+\.\d+)?$/;

// ── The author's layer: what a person may change ─────────────────────────────────────────────────────────────────

/** What `ui.personalise.allow` may name. `keep`: a person may keep a session's block on their home (and remove it);
 *  `hide`: take one of the author's blocks off their home; `order`: arrange the home's blocks. */
export const PERSONALISE_ALLOW = ["keep", "hide", "order"] as const;
export type PersonaliseAllow = (typeof PERSONALISE_ALLOW)[number];

/**
 * `ui.personalise` as the home carries it (`HomeView.personalise`). `false`: the home is the author's alone (no
 * overlay is read or written). Absent: everything is allowed and nothing is locked. `lock` names home blocks a person
 * can neither hide nor move.
 */
export type HomePersonalise = false | { allow: PersonaliseAllow[]; lock: string[] };

/** The default when hop.yaml says nothing. */
export const PERSONALISE_DEFAULT: Exclude<HomePersonalise, false> = { allow: [...PERSONALISE_ALLOW], lock: [] };

// ── The person's layer: the home overlay ─────────────────────────────────────────────────────────────────────────

const isoTime = z.string().datetime({ offset: true });

/** 0.39.0 (live-blocks.ts, capability `home_live`): the serve keeps this kept block current with a refresh script of
 *  the person's own. Written only by the serve; a client keeps it as read, or removes it (back to a snapshot). */
const keptLiveSchema = z
  .object({
    refresh: z.string().regex(/^\d{1,4}[mh]$/),
    since: isoTime,
  })
  .strict();

export interface KeptLive {
  /** How often the serve refreshes it, as `ui.home.blocks[].refresh` (`15m`). */
  refresh: string;
  /** When the serve made it live. */
  since: string;
}

/** A block a person kept from a session: a snapshot of the display as it was when kept, and (0.39.0) with `live`, the
 *  snapshot the home draws until the block's own refresh lands. */
export const keptBlockSchema = z
  .object({
    id: z.string().regex(KEPT_ID),
    title: plainText(120),
    display: z.unknown(),
    from: z.object({ session_id: z.string().regex(SESSION_ID), block_id: z.string().regex(BLOCK_ID), revision: z.number().int().positive() }).strict(),
    kept_at: isoTime,
    live: keptLiveSchema.optional(),
  })
  .strict();

export interface KeptBlock {
  id: string;
  title: string;
  /** The block as it was drawn when kept: `level` block (or text, a block shown as its fallback). */
  display: DisplayEnvelope;
  from: { session_id: string; block_id: string; revision: number };
  kept_at: string;
  /** 0.39.0: present when the serve keeps it live (live-blocks.ts). */
  live?: KeptLive;
}

const homeOverlaySchema = z
  .object({
    v: z.literal(1),
    hop: z.string().regex(HOP_NAME),
    /** The HOP (`name@version`) whose home the person last changed: a later version may differ under the overlay. */
    based_on: z.string().regex(HOP_LABEL),
    /** The person's order of the home's blocks, author block ids and kept ids; a block not listed follows in the
     *  author's order. Empty: the author's layout. */
    order: z.array(z.string().max(40)).max(UI_STATE_LIMITS.orderIds),
    /** Author blocks the person took off their home. */
    hidden: z.array(z.string().regex(BLOCK_ID)).max(UI_STATE_LIMITS.orderIds),
    kept: z.array(keptBlockSchema).max(UI_STATE_LIMITS.kept),
    /** 0.37.0 (home-authoring.ts, capability `home_sizes`): the person's size for a block, author or kept, by id;
     *  a block not listed keeps its author's size. */
    sizes: z.record(z.string().max(40), z.enum(HOME_BLOCK_SIZES)).optional(),
  })
  .strict();

export interface HomeOverlay {
  v: 1;
  hop: string;
  based_on: string;
  order: string[];
  hidden: string[];
  kept: KeptBlock[];
  /** 0.37.0: written only to a serve that lists `home_sizes`. */
  sizes?: Record<string, HomeBlockSize>;
}

// ── The session's layer: the canvas ──────────────────────────────────────────────────────────────────────────────

/** Which revision of which block a canvas slot shows after Undo. A slot is the place a block holds on the canvas, keyed
 *  by its first block's id; it keeps every revision of that block and of a block that `replaces` it. `while_latest`:
 *  how many revisions the slot held when the person undid; a newer one (a later answer changed it again) ends the pin. */
const pinSchema = z.object({ block_id: z.string().regex(BLOCK_ID), revision: z.number().int().positive(), while_latest: z.number().int().positive() }).strict();
export type CanvasPin = z.infer<typeof pinSchema>;

const sessionCanvasSchema = z
  .object({
    v: z.literal(1),
    /** Which side is wide: the conversation (the canvas beside it) or the canvas. */
    focus: z.enum(["conversation", "canvas"]),
    /** In canvas focus, whether the thread is shown beside the canvas or hidden (replies land in the tray). */
    thread: z.enum(["shown", "hidden"]),
    /** The session was started from the HOP's home: the home folds into a strip above the thread. */
    origin: z.literal("home").optional(),
    /** The canvas was kept as a board: it opens canvas first. */
    board: z.object({ title: plainText(UI_STATE_LIMITS.boardTitleChars), kept_at: isoTime }).strict().optional(),
    /** By slot (its first block's id): what Undo put back. */
    pins: z.record(z.string().regex(BLOCK_ID), pinSchema).optional(),
    /** By slot: how many of its revisions the person has seen; a newer one is marked as changed, a new slot as added. */
    seen: z.record(z.string().regex(BLOCK_ID), z.number().int().nonnegative()).optional(),
    /** Slots the person took off the canvas. */
    hidden: z.array(z.string().regex(BLOCK_ID)).max(UI_STATE_LIMITS.canvasEntries).optional(),
  })
  .strict();

export interface SessionCanvas {
  v: 1;
  focus: "conversation" | "canvas";
  thread: "shown" | "hidden";
  origin?: "home";
  board?: { title: string; kept_at: string };
  pins?: Record<string, CanvasPin>;
  seen?: Record<string, number>;
  hidden?: string[];
}

// ── Checks, shared by the serve (the trust boundary) and a client (before it writes) ─────────────────────────────

export type UiStateCheck<T> = { ok: true; value: T } | { ok: false; code: UiStateErrorCode; message: string };

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;
const fault = (code: UiStateErrorCode, message: string): { ok: false; code: UiStateErrorCode; message: string } => ({ ok: false, code, message });
const firstIssue = (e: z.ZodError): string => {
  const i = e.issues[0]!;
  return `${i.path.join(".") || "document"}: ${i.message}`;
};

export function checkSessionCanvas(raw: unknown): UiStateCheck<SessionCanvas> {
  if (bytes(raw) > UI_STATE_LIMITS.canvasBytes) return fault("ui_state_too_large", `a canvas is at most ${UI_STATE_LIMITS.canvasBytes} bytes`);
  const r = sessionCanvasSchema.safeParse(raw);
  if (!r.success) return fault("ui_state_invalid", firstIssue(r.error));
  const c = r.data;
  for (const [field, n] of [["pins", Object.keys(c.pins ?? {}).length], ["seen", Object.keys(c.seen ?? {}).length]] as const)
    if (n > UI_STATE_LIMITS.canvasEntries) return fault("ui_state_too_large", `${field}: at most ${UI_STATE_LIMITS.canvasEntries}`);
  return { ok: true, value: c as SessionCanvas };
}

export interface OverlayCheckOptions {
  /** The author's rules for this HOP's home; a write against them is refused. */
  personalise: HomePersonalise;
  /** The author's home block ids now: a hidden or locked id must name one. */
  authorBlocks: readonly string[];
}

/**
 * An overlay as the serve may store it: its shape and bounds, every kept display a valid envelope, ids unique and not
 * an author's, and the author's rules kept (`personalisation_off`, `locked_by_author`). An order or hidden id that no
 * longer names a block is not a fault: the home changes under an overlay (a HOP release), and the client composes
 * what is left (`composeHome` in a client).
 */
export function checkHomeOverlay(raw: unknown, o: OverlayCheckOptions): UiStateCheck<HomeOverlay> {
  if (o.personalise === false) return fault("personalisation_off", "this HOP's author does not let a person change its home");
  if (bytes(raw) > UI_STATE_LIMITS.overlayBytes) return fault("ui_state_too_large", `an overlay is at most ${UI_STATE_LIMITS.overlayBytes} bytes`);
  const r = homeOverlaySchema.safeParse(raw);
  if (!r.success) return fault("ui_state_invalid", firstIssue(r.error));
  const ov = r.data;
  const allow = new Set(o.personalise.allow);
  const locked = new Set(o.personalise.lock);
  const authors = new Set(o.authorBlocks);
  const kept: KeptBlock[] = [];
  for (const [i, k] of ov.kept.entries()) {
    if (bytes(k.display) > UI_STATE_LIMITS.keptBytes) return fault("ui_state_too_large", `kept.${i}.display: at most ${UI_STATE_LIMITS.keptBytes} bytes`);
    const d = displayEnvelopeSchema.safeParse(k.display);
    if (!d.success || (d.data.level !== "block" && d.data.level !== "text")) return fault("ui_state_invalid", `kept.${i}.display: not a block's display`);
    kept.push({ ...k, display: d.data });
  }
  const keptIds = kept.map((k) => k.id);
  if (new Set(keptIds).size !== keptIds.length) return fault("ui_state_invalid", "kept: an id is used twice");
  if (keptIds.some((id) => authors.has(id))) return fault("ui_state_invalid", "kept: an id is one of the author's blocks");
  if (kept.length && !allow.has("keep")) return fault("locked_by_author", "this HOP's author does not let a person keep blocks on its home");
  if (ov.hidden.length && !allow.has("hide")) return fault("locked_by_author", "this HOP's author does not let a person hide its blocks");
  const hiddenLocked = ov.hidden.find((id) => locked.has(id));
  if (hiddenLocked) return fault("locked_by_author", `${hiddenLocked} is locked by the HOP's author`);
  if (new Set(ov.order).size !== ov.order.length) return fault("ui_state_invalid", "order: an id is listed twice");
  if (ov.order.length && !allow.has("order")) return fault("locked_by_author", "this HOP's author does not let a person arrange its home");
  if (lockedMoved(ov.order, o.authorBlocks, locked)) return fault("locked_by_author", "a locked block keeps the place the author gave it");
  const sized = Object.keys(ov.sizes ?? {});
  if (sized.length > UI_STATE_LIMITS.orderIds) return fault("ui_state_too_large", `sizes: at most ${UI_STATE_LIMITS.orderIds}`);
  if (sized.length && !allow.has("order")) return fault("locked_by_author", "this HOP's author does not let a person arrange its home");
  const sizedLocked = sized.find((id) => locked.has(id));
  if (sizedLocked) return fault("locked_by_author", `${sizedLocked} is locked by the HOP's author: it keeps the size the author gave it`);
  return { ok: true, value: { ...ov, kept } };
}

/** Whether `order` moves a locked block: each locked block must keep its index among the author's blocks listed. */
function lockedMoved(order: readonly string[], authorBlocks: readonly string[], locked: ReadonlySet<string>): boolean {
  if (!locked.size || !order.length) return false;
  const listed = order.filter((id) => authorBlocks.includes(id));
  const authorOrder = authorBlocks.filter((id) => listed.includes(id));
  return listed.some((id, i) => locked.has(id) && authorOrder[i] !== id);
}

/**
 * 0.39.0: `kept[].live` is the serve's to write (`make_live`). A client's overlay may keep each one exactly as stored,
 * or drop it (the block goes back to a snapshot); adding or changing one is refused (`ui_state_invalid`). `stored` is
 * the overlay as the serve holds it now (null: none).
 */
export function liveEditFault(stored: HomeOverlay | null, next: HomeOverlay): string | null {
  const before = new Map((stored?.kept ?? []).map((k) => [k.id, k.live]));
  for (const [i, k] of next.kept.entries()) {
    if (!k.live) continue;
    const had = before.get(k.id);
    if (!had || had.refresh !== k.live.refresh || had.since !== k.live.since) return `kept.${i}.live is written by the serve (make_live), never by a client`;
  }
  return null;
}

// ── Messages ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Capability "session_canvas": `get_canvas` → `canvas`, `set_canvas` → `canvas`. Capability "home_overlay":
 * `get_home_overlay` → `home_overlay`, `set_home_overlay` → `home_overlay`; `overlay: null` resets the person's layer
 * (the author's home again). `version` is 0 when nothing is stored.
 */
export type UiStateClientMessage =
  | { type: "get_canvas"; requestId: string; sessionId: string }
  | { type: "set_canvas"; requestId: string; sessionId: string; base_version: number; canvas: SessionCanvas }
  | { type: "get_home_overlay"; requestId: string; hop: string }
  | { type: "set_home_overlay"; requestId: string; hop: string; base_version: number; overlay: HomeOverlay | null };

export type UiStateServerMessage =
  | { type: "canvas"; requestId: string; sessionId: string; version: number; canvas: SessionCanvas | null }
  | { type: "home_overlay"; requestId: string; hop: string; version: number; overlay: HomeOverlay | null };

/**
 * Why a ui-state message was refused; nothing was written.
 * - `ui_state_stale`: `base_version` is not the stored version: read it again, apply the change to it, and write.
 * - `ui_state_invalid`: the document's shape (the message names the field).
 * - `ui_state_too_large`: over a byte or count bound of UI_STATE_LIMITS.
 * - `ui_state_full`: a new board, or a new HOP's overlay, past the per-person bound; remove one first.
 * - `personalisation_off`: the HOP's author set `ui.personalise: false`.
 * - `locked_by_author`: the write hides or moves a locked block, or does what `allow` does not list.
 * - `ui_state_unavailable`: the serve could not read or write its store (a full disk, a permission): retry later.
 */
export type UiStateErrorCode = "ui_state_stale" | "ui_state_invalid" | "ui_state_too_large" | "ui_state_full" | "personalisation_off" | "locked_by_author" | "ui_state_unavailable";

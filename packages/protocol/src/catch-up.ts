/**
 * 0.37.0 (capability "catch_up"): the "Since you left" summary of a session that went on while the person was away.
 * The serve writes it on the cheapest model the HOP allows, from the session's entries after the person's last look,
 * and falls back to a text it builds from those entries alone when no model answers. It is kept per (session, last
 * look, newest entry): asked again with nothing new it is the same summary, and no model call is made.
 *
 * `text` is plain text of a fixed shape, what a client shows and what a voice reads aloud: `happened`, then `waiting`
 * when something waits on the person, then `cost`, each one or two sentences ending in a full stop, joined by a space.
 * No markdown, no line breaks, no quotes of the conversation beyond a few words.
 */

/** Client → server: the summary since `since`, the person's last look at the session (ISO 8601). */
export interface CatchUpRequest {
  type: "catch_up";
  requestId: string;
  sessionId: string;
  since: string;
}

export interface CatchUp {
  sessionId: string;
  since: string;
  /** The newest entry it covers (its uuid): with `since`, what it is kept by. */
  through: string;
  /** What happened since `since`. */
  happened: string;
  /** What waits on the person now (a question, an approval, a paused budget), or null. */
  waiting: string | null;
  /** "Cost so far: $1.20." for the whole session; "Cost so far is not metered." without a gateway meter. */
  cost: string;
  /** happened + waiting + cost, joined by a space (catchUpText). */
  text: string;
  /** `model`: a model wrote happened and waiting; `events`: the fallback built them from the entries. */
  source: "model" | "events";
  /** `source: model`: the model that wrote it. */
  model?: string;
  /** When it was written (ISO 8601). */
  at: string;
}

/** Server → client: the answer to a catch_up; `catchUp` null when nothing was added to the session since `since`. */
export interface CatchUpFrame {
  type: "catch_up";
  requestId: string;
  sessionId: string;
  catchUp: CatchUp | null;
}

/** `catch_up_invalid`: a catch_up whose `since` is not an ISO 8601 instant. */
export type CatchUpErrorCode = "catch_up_invalid";

/** The one text of a catch-up, in its fixed shape. */
export function catchUpText(parts: Pick<CatchUp, "happened" | "waiting" | "cost">): string {
  return [parts.happened, parts.waiting, parts.cost].filter((p): p is string => Boolean(p && p.trim())).map((p) => p.trim()).join(" ");
}

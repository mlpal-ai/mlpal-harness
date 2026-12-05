/**
 * Capability "spoken_catchup" (0.37.0, additive): a short spoken summary of a session, or of the inbox, since a point.
 * Two requests beside the page, behind the same cookie as `voice-input`:
 *
 * - `POST voice-catchup` with a `SpokenCatchupRequest` (JSON) answers a `SpokenCatchup` at once: the words, cleaned
 *   for speech, and where their audio will be. The serve starts reading them aloud with its own gateway credential.
 *   This is the only request that can spend.
 * - `GET voice-catchup/<id>` answers that audio (`audio/mpeg` or `audio/ogg`), waiting for it while it is made, with
 *   byte ranges for seeking. It never makes audio: an id the serve no longer keeps is `expired` (410).
 *
 * The serve keeps a catch-up's words and audio for at most SPOKEN_CATCHUP_TTL_S, keyed by (session or inbox, since);
 * nothing is written to disk. A refusal is a `SpokenCatchupFailure` with an HTTP status that matches its code. When
 * the words could be made but the audio cannot, the page still shows the words: they are the captions, and the
 * fallback where nothing can be heard.
 *
 * A serve offers the capability only while its gateway lists a speech model for its key, and only on the person's own
 * workspace.
 */

export const SPOKEN_CATCHUP_PATH = "voice-catchup";

/** The most characters read aloud for one catch-up: the gateway's own bound for one speech request, with room. */
export const SPOKEN_CATCHUP_MAX_CHARS = 4000;
/** How long a serve keeps a catch-up's words and audio. */
export const SPOKEN_CATCHUP_TTL_S = 600;

/** Exactly one of `sessionId` and `inbox`. `since`: an ISO 8601 time; absent, the session from its start, or the inbox
 *  over the last day. */
export interface SpokenCatchupRequest {
  sessionId?: string;
  inbox?: true;
  since?: string;
}

/** 200 to the POST. */
export interface SpokenCatchup {
  /** The audio's id: `GET voice-catchup/<id>`. */
  id: string;
  /** What the catch-up is about: the session's title, or "Your catch-up". */
  title: string;
  /** The words read aloud, in reading order: the captions. Their joined length is at most SPOKEN_CATCHUP_MAX_CHARS. */
  sentences: string[];
  /** When the serve forgets it (ISO 8601). */
  expiresAt: string;
}

/**
 * Why there is no catch-up, or no audio for one, with its status:
 * `bad_request` 400 (not exactly one of sessionId and inbox, or a `since` that is not a time), `not_found` 404 (no such
 * session), `expired` 410 (an audio id the serve no longer keeps), `out_of_credit` 402, `not_allowed` 403 (the serve's
 * key may not make speech), `too_long` 413 (the gateway refused the length), `busy` 429 (the serve or the gateway is at
 * its limit), `unavailable` 502/503 (no speech model, the gateway unreachable or failing), `timeout` 504.
 */
export type SpokenCatchupErrorCode = "bad_request" | "not_found" | "expired" | "out_of_credit" | "not_allowed" | "too_long" | "busy" | "unavailable" | "timeout";

export interface SpokenCatchupFailure {
  error: { code: SpokenCatchupErrorCode; message: string };
}

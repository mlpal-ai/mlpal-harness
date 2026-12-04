/**
 * Capability "voice_input" (unreleased, additive): `POST voice-input` beside the page, behind the same cookie as
 * `attachments/`. The body is one short recording, its `Content-Type` one of VOICE_INPUT_TYPES (codec parameters
 * allowed); the serve transcribes it with its own gateway credential and answers `VoiceInputText`, or a
 * `VoiceInputFailure` with an HTTP status that matches its code. The page never holds a credential and never sends
 * the text anywhere: the person edits it in the composer before anything is sent.
 *
 * A serve offers the capability only while it can transcribe (its gateway lists a transcription model for its key),
 * and only on the person's own workspace.
 */

export const VOICE_INPUT_PATH = "voice-input";

/** The longest recording a client makes; the serve bounds the body by bytes (VOICE_INPUT_MAX_BYTES), not by time. */
export const VOICE_INPUT_MAX_SECONDS = 120;
/** The largest body a serve reads: two minutes at a browser's default bitrate for speech, with room. */
export const VOICE_INPUT_MAX_BYTES = 4 * 1024 * 1024;

/** What browsers' MediaRecorder writes for audio (Chromium and Firefox: WebM or Ogg Opus; Safari: MP4/AAC). */
export const VOICE_INPUT_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"] as const;
export type VoiceInputType = (typeof VOICE_INPUT_TYPES)[number];

/** 200: the words heard, trimmed and never empty. */
export interface VoiceInputText {
  text: string;
}

/**
 * Why a recording gave no text, with its status:
 * `empty` 400 (no bytes), `too_long` 413, `unsupported_type` 415, `no_speech` 422 (nothing was said),
 * `unreadable` 422 (the audio could not be decoded), `out_of_credit` 402, `not_allowed` 403 (the serve's key may not
 * transcribe), `busy` 429 (the serve or the gateway is at its limit), `unavailable` 502/503 (no transcription model,
 * the gateway unreachable or failing), `timeout` 504.
 */
export type VoiceInputErrorCode = "empty" | "too_long" | "unsupported_type" | "no_speech" | "unreadable" | "out_of_credit" | "not_allowed" | "busy" | "unavailable" | "timeout";

export interface VoiceInputFailure {
  error: { code: VoiceInputErrorCode; message: string };
}

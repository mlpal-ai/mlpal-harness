import { describe, expect, test } from "bun:test";
import { type ServerCapability, VOICE_INPUT_DURATION_HEADER, VOICE_INPUT_DURATION_SLACK_MS, VOICE_INPUT_MAX_BYTES, VOICE_INPUT_MAX_SECONDS, VOICE_INPUT_PATH, VOICE_INPUT_TYPES, type VoiceInputFailure, type VoiceInputText } from "../src/index";

describe("voice_input (one short recording in, its words out; additive)", () => {
  test("a serve with capability voice_input answers the words or a typed failure", () => {
    const cap: ServerCapability = "voice_input";
    const ok: VoiceInputText = { text: "open the deploy log" };
    const refused: VoiceInputFailure = { error: { code: "out_of_credit", message: "out of credit" } };
    // @ts-expect-error a failure's code is one the protocol names
    const unknown: VoiceInputFailure = { error: { code: "teapot", message: "x" } };
    expect([cap, VOICE_INPUT_PATH, ok.text, refused.error.code, unknown.error.message]).toEqual(["voice_input", "voice-input", "open the deploy log", "out_of_credit", "x"]);
  });

  test("the bounds hold two minutes of speech at a browser's default bitrate", () => {
    // Chromium's default for an audio-only MediaRecorder is 128 kbit/s, the highest any browser picks by default.
    expect(VOICE_INPUT_MAX_BYTES).toBeGreaterThanOrEqual((VOICE_INPUT_MAX_SECONDS * 128_000) / 8);
    expect(VOICE_INPUT_TYPES).toContain("audio/webm");
    expect(VOICE_INPUT_TYPES).toContain("audio/mp4");
    expect(VOICE_INPUT_DURATION_HEADER).toBe("x-recording-ms");
    expect(VOICE_INPUT_DURATION_SLACK_MS).toBeLessThan(VOICE_INPUT_MAX_SECONDS * 1000);
  });
});

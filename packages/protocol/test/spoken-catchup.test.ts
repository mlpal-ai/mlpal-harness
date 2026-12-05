import { describe, expect, test } from "bun:test";
import { type ServerCapability, SPOKEN_CATCHUP_MAX_CHARS, SPOKEN_CATCHUP_PATH, SPOKEN_CATCHUP_TTL_S, type SpokenCatchup, type SpokenCatchupFailure, type SpokenCatchupRequest } from "../src/index";

describe("spoken_catchup (0.37.0: a catch-up's words, then their audio; additive)", () => {
  test("a serve with capability spoken_catchup answers the words and the audio's id, or a typed failure", () => {
    const cap: ServerCapability = "spoken_catchup";
    const asks: SpokenCatchupRequest[] = [{ sessionId: "s-1", since: "2026-12-05T11:30:00Z" }, { inbox: true }];
    const ok: SpokenCatchup = { id: "c1", title: "Deploy checkout", sentences: ["It finished.", "Nothing waits on you."], expiresAt: "2026-12-05T12:00:00Z" };
    const refused: SpokenCatchupFailure = { error: { code: "expired", message: "this catch-up is no longer kept" } };
    // @ts-expect-error a failure's code is one the protocol names
    const unknown: SpokenCatchupFailure = { error: { code: "teapot", message: "x" } };
    expect([cap, SPOKEN_CATCHUP_PATH, asks.length, ok.sentences.length, refused.error.code, unknown.error.message]).toEqual(["spoken_catchup", "voice-catchup", 2, 2, "expired", "x"]);
  });

  test("one catch-up fits one speech request, and is kept minutes, not hours", () => {
    expect(SPOKEN_CATCHUP_MAX_CHARS).toBeLessThanOrEqual(4096);
    expect(SPOKEN_CATCHUP_TTL_S).toBeGreaterThanOrEqual(60);
    expect(SPOKEN_CATCHUP_TTL_S).toBeLessThanOrEqual(3600);
  });
});

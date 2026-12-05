import { describe, expect, test } from "bun:test";
import {
  briefFaults,
  budgetFraction,
  budgetOffer,
  budgetReason,
  budgetState,
  budgetUse,
  catchUpText,
  limitWords,
  offerWords,
  reachedLimits,
  type BudgetSpent,
  type ClientMessage,
  type ServerMessage,
} from "../src/index";

const spent = (s: Partial<BudgetSpent>): BudgetSpent => ({ computeUnits: 0, minutes: 0, turns: 0, metered: true, ...s });

describe("0.37.0 briefs (additive)", () => {
  test("a brief needs one limit, each above 0 and within bounds, turns whole", () => {
    expect(briefFaults({ limits: { computeUnits: 1 } })).toEqual([]);
    expect(briefFaults({ goal: "g", limits: { turns: 20, minutes: 30 }, spendShownAs: "cu" })).toEqual([]);
    expect(briefFaults({ limits: {} })).toEqual(["limits must name at least one limit"]);
    expect(briefFaults({ limits: { turns: 2.5 } })).toEqual(["limits.turns must be a whole number"]);
    expect(briefFaults({ limits: { computeUnits: -1, dollars: 3 } })).toEqual(["limits.dollars is not a limit", "limits.computeUnits must be a number above 0"]);
    expect(briefFaults({ limits: { minutes: Number.POSITIVE_INFINITY } })).toEqual(["limits.minutes must be a number above 0"]);
    expect(briefFaults({ limits: { turns: 10_001 } })).toEqual(["limits.turns must be at most 10000"]);
    expect(briefFaults(null)).toEqual(["brief must be an object"]);
    expect(briefFaults({ limits: { turns: 1 }, goal: 3 })).toEqual(["goal must be a string"]);
  });

  test("near at 80 % of any limit, reached at 100 %; spend only once metered", () => {
    const limits = { computeUnits: 1, turns: 10 };
    expect(budgetState(limits, spent({ turns: 7 }))).toBe("within");
    expect(budgetState(limits, spent({ turns: 8 }))).toBe("near");
    expect(budgetState(limits, spent({ computeUnits: 0.85, metered: false }))).toBe("within");
    expect(reachedLimits(limits, spent({ turns: 10 }))).toEqual(["turns"]);
    expect(reachedLimits(limits, spent({ computeUnits: 1.2, turns: 10 }))).toEqual(["computeUnits", "turns"]);
    expect(reachedLimits(limits, spent({ computeUnits: 1.2, metered: false }))).toEqual([]);
    expect(budgetUse(limits, spent({ computeUnits: 0.5, turns: 9 }))).toEqual({ computeUnits: 0.5, turns: 0.9 });
    expect(budgetFraction({ used: { computeUnits: 0.5, turns: 0.9 } })).toBe(0.9);
    expect(budgetFraction({ used: {} })).toBe(0);
  });

  test("the offer is half of each reached limit, rounded to what a person reads, and covers an overrun", () => {
    expect(budgetOffer({ computeUnits: 1, turns: 10, minutes: 30 }, spent({ computeUnits: 1.02, turns: 10 }), ["computeUnits", "turns"])).toEqual({ computeUnits: 0.5, turns: 5 });
    expect(budgetOffer({ computeUnits: 0.33 }, spent({ computeUnits: 0.34 }), ["computeUnits"])).toEqual({ computeUnits: 0.17 });
    expect(budgetOffer({ turns: 1 }, spent({ turns: 1 }), ["turns"])).toEqual({ turns: 1 });
    expect(budgetOffer({ minutes: 10 }, spent({ minutes: 25 }), ["minutes"])).toEqual({ minutes: 23 });
  });

  test("words: dollars by default, compute units when given so, time in h and min", () => {
    expect(limitWords("computeUnits", 1.25)).toBe("$12.50");
    expect(limitWords("computeUnits", 1.25, "cu")).toBe("1.25 CU");
    expect(limitWords("minutes", 90)).toBe("1 h 30 min");
    expect(limitWords("minutes", 45)).toBe("45 min");
    expect(limitWords("turns", 1)).toBe("1 turn");
    expect(offerWords({ computeUnits: 0.5, minutes: 15, turns: 5 })).toBe("+$5.00, +15 min and +5 turns");
    expect(budgetReason({ computeUnits: 1 }, spent({ computeUnits: 1.02 }), ["computeUnits"])).toBe("Budget reached: $10.20 of $10.00");
  });

  test("the wire: run.brief, budget_response, budget and catch_up frames", () => {
    const run = { type: "run", requestId: "r", prompt: "p", brief: { limits: { turns: 3 } } } satisfies ClientMessage;
    const answer = { type: "budget_response", requestId: "r2", sessionId: "s", decision: "continue", add: { turns: 2 } } satisfies ClientMessage;
    const ask = { type: "catch_up", requestId: "r3", sessionId: "s", since: "2026-12-05T10:00:00.000Z" } satisfies ClientMessage;
    const frame = {
      type: "budget",
      sessionId: "s",
      budget: { goal: "g", limits: { turns: 3 }, spent: spent({ turns: 3 }), used: { turns: 1 }, state: "paused", reached: ["turns"], offer: { turns: 2 }, setAt: "t", updatedAt: "t" },
    } satisfies ServerMessage;
    const caught = { type: "catch_up", requestId: "r3", sessionId: "s", catchUp: null } satisfies ServerMessage;
    expect([run.type, answer.type, ask.type, frame.type, caught.type]).toEqual(["run", "budget_response", "catch_up", "budget", "catch_up"]);
  });

  test("a catch-up's text is happened, waiting and cost in that order, one space apart", () => {
    expect(catchUpText({ happened: "It ran 4 steps.", waiting: "It asks you a question.", cost: "Cost so far: $1.20." })).toBe("It ran 4 steps. It asks you a question. Cost so far: $1.20.");
    expect(catchUpText({ happened: " It finished. ", waiting: null, cost: "Cost so far: $0.10." })).toBe("It finished. Cost so far: $0.10.");
  });
});

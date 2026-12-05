import { describe, expect, test } from "bun:test";
import {
  checkShowInput,
  CRITERIA_LIMITS,
  criteriaCounts,
  criteriaDisplaySchema,
  criteriaDone,
  criteriaFallback,
  criteriaOpen,
  displayEnvelopeSchema,
  foldCriteria,
  HOST_OWNED_KINDS,
  parseCriteriaWaivers,
  parseRunCriteria,
  readCriteriaSpec,
  type CriteriaSpec,
} from "../src/index.js";

const two = [
  { id: "green", text: "The suite passes three times in a row" },
  { id: "docs", text: "The README says how to run it" },
];

describe("run.criteria at the boundary", () => {
  test("short plain sentences are taken, trimmed; an empty list clears", () => {
    expect(parseRunCriteria([{ id: "green", text: "  The suite passes  " }])).toEqual({ ok: true, value: [{ id: "green", text: "The suite passes" }] });
    expect(parseRunCriteria([])).toEqual({ ok: true, value: [] });
  });

  test("capped: at most 12 criteria, each at most 200 characters", () => {
    const many = Array.from({ length: CRITERIA_LIMITS.items + 1 }, (_, i) => ({ id: `c${i}`, text: "Done" }));
    expect(parseRunCriteria(many)).toEqual({ ok: false, error: "at most 12 criteria" });
    expect(parseRunCriteria(many.slice(0, 12)).ok).toBe(true);
    expect(parseRunCriteria([{ id: "a", text: "x".repeat(200) }]).ok).toBe(true);
    expect(parseRunCriteria([{ id: "a", text: "x".repeat(201) }])).toEqual({ ok: false, error: "criteria[0].text is at most 200 characters" });
  });

  test("refuses what would read differently or collide: duplicate ids, bad ids, line breaks, hidden characters, extra fields", () => {
    const refused = (x: unknown) => (parseRunCriteria(x) as { ok: boolean; error?: string }).error;
    expect(refused([...two, two[0]])).toBe("criteria id green is used twice");
    expect(refused([{ id: "Green", text: "ok" }])).toContain("lowercase");
    expect(refused([{ id: "a", text: "line one\\nline two".replace("\\n", "\n") }])).toContain("line break");
    expect(refused([{ id: "a", text: "pay ‮evil" }])).toContain("invisible");
    expect(refused([{ id: "a", text: "   " }])).toBe("criteria[0].text is empty");
    expect(refused([{ id: "a", text: "ok", status: "met" }])).toBe("criteria[0] has an unknown field status");
    expect(refused({ id: "a" })).toBe("criteria is a list of {id, text}");
  });

  test("waivers: ids unique, an optional one-line note", () => {
    expect(parseCriteriaWaivers([{ id: "docs", note: "Not needed for the hotfix" }, { id: "green" }])).toEqual({ ok: true, value: [{ id: "docs", note: "Not needed for the hotfix" }, { id: "green" }] });
    expect(parseCriteriaWaivers([{ id: "docs" }, { id: "docs" }]).ok).toBe(false);
    expect(parseCriteriaWaivers([{ id: "docs", note: "x".repeat(301) }]).ok).toBe(false);
  });
});

describe("the criteria block", () => {
  const spec: CriteriaSpec = {
    items: [
      { id: "green", text: two[0]!.text, status: "met", by: "agent", evidence: [{ text: "3 runs, 0 failures", ref: { tool_use_id: "toolu_1" }, verified: true }] },
      { id: "docs", text: two[1]!.text, status: "not_met", by: "agent", note: "No README in this package" },
      { id: "perf", text: "No test takes over a second", status: "waived", by: "person", note: "Later" },
      { id: "lint", text: "Lint is clean", status: "open" },
    ],
    working_on: "lint",
  };

  test("is host-owned: Show refuses it, the envelope schema takes it", () => {
    expect(HOST_OWNED_KINDS.has("criteria")).toBe(true);
    const shown = checkShowInput({ block_id: "done", kind: "criteria", spec, fallback: { text: "Done when: 1 of 4 met, with the evidence beside each one." } });
    expect(shown.ok ? null : shown.error.code).toBe("HOST_OWNED_KIND");
    const envelope = { v: 1, block_id: "criteria", revision: 2, op: "snapshot", level: "block", kind: "criteria", catalog: "harness.v1/1", spec, fallback: { text: criteriaFallback(spec) }, source: { by: "engine", tool_use_ids: ["toolu_9"] }, status: "ok" };
    expect(criteriaDisplaySchema.safeParse(envelope).success).toBe(true);
    expect(displayEnvelopeSchema.safeParse(envelope).success).toBe(true);
  });

  test("counts, and the text a client without the kind shows", () => {
    const c = criteriaCounts(spec);
    expect(c).toEqual({ total: 4, met: 1, not_met: 1, waived: 1 });
    expect(criteriaOpen(c)).toBe(1);
    expect(criteriaDone(c)).toBe(false);
    expect(criteriaDone({ total: 2, met: 1, not_met: 0, waived: 1 })).toBe(true);
    expect(criteriaFallback(spec).split("\n")).toEqual([
      "Done when: 1 of 4 met, 1 not met, 1 waived.",
      "",
      "- [x] The suite passes three times in a row (met). Evidence: 3 runs, 0 failures.",
      "- [!] The README says how to run it (not met). Why: No README in this package",
      "- [~] No test takes over a second (waived). Waived: Later",
      "- [ ] Lint is clean (open).",
    ]);
  });

  test("a client reads a spec without validators: malformed evidence is dropped alone, a malformed item refuses the spec", () => {
    const read = readCriteriaSpec({ items: [{ id: "a", text: "A", status: "met", evidence: [{ text: "ok", ref: { block_id: "fig-1" } }, { text: "no ref" }], extra: 1 }], working_on: "zzz" });
    expect(read).toEqual({ items: [{ id: "a", text: "A", status: "met", evidence: [{ text: "ok", ref: { block_id: "fig-1" } }] }] });
    expect(readCriteriaSpec({ items: [{ id: "a", text: "A", status: "done" }] })).toBeNull();
    expect(readCriteriaSpec({ items: [{ id: "a", text: "A", status: "open" }, { id: "a", text: "B", status: "open" }] })).toBeNull();
  });
});

describe("foldCriteria: the session's criteria from its record", () => {
  const user = (over: Record<string, unknown>) => ({ type: "user", message: { role: "user", content: "go" }, author: { type: "human" }, ts: "2026-12-05T10:00:00.000Z", ...over });
  const step = (spec: CriteriaSpec) => ({ type: "tool_result", toolUseId: "t", toolName: "Criteria", content: "", isError: false, ts: "x", criteria: spec });

  test("a person's list opens every criterion; none: null", () => {
    expect(foldCriteria([user({})])).toBeNull();
    expect(foldCriteria([user({ criteria: two })])).toEqual({ items: two.map((c) => ({ ...c, status: "open" })) });
  });

  test("a step's state is the whole state; a later list keeps a criterion with the same id and text, resets a rewritten one", () => {
    const met = { items: [{ id: "green", text: two[0]!.text, status: "met" as const, by: "agent" as const, evidence: [{ text: "ok", ref: { tool_use_id: "t1" }, verified: true }] }, { id: "docs", text: two[1]!.text, status: "open" as const }], working_on: "docs" };
    const after = foldCriteria([user({ criteria: two }), step(met)]);
    expect(after).toEqual(met);
    const rewritten = foldCriteria([user({ criteria: two }), step(met), user({ criteria: [{ id: "green", text: "The suite passes ten times" }, two[1]] })]);
    expect(rewritten?.items.map((i) => i.status)).toEqual(["open", "open"]);
    const kept = foldCriteria([user({ criteria: two }), step(met), user({ criteria: two })]);
    expect(kept?.items[0]?.status).toBe("met");
    expect(foldCriteria([user({ criteria: two }), user({ criteria: [] })])).toBeNull();
  });

  test("a waiver is the person's and stands: no later step changes it", () => {
    const waived = [user({ criteria: two }), user({ waived: [{ id: "docs", note: "Out of scope" }], ts: "2026-12-05T11:00:00.000Z" })];
    const items = foldCriteria(waived)!.items;
    expect(items[1]).toEqual({ id: "docs", text: two[1]!.text, status: "waived", by: "person", note: "Out of scope", at: "2026-12-05T11:00:00.000Z" });
    const reopened = foldCriteria([...waived, step({ items: [{ id: "green", text: two[0]!.text, status: "open" }, { id: "docs", text: two[1]!.text, status: "met", evidence: [{ text: "x", ref: { tool_use_id: "t" } }] }], working_on: "docs" })]);
    expect(reopened?.items[1]?.status).toBe("waived");
    expect(reopened?.working_on).toBeUndefined();
  });
});

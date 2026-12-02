import { describe, expect, test } from "bun:test";
import { formOutcome, initialFormValues, type AskForm } from "@mlpal/harness-protocol";
import { createAskUserQuestionTool, formatOutcome, type AskOutcome, type AskQuestion } from "../src/tools/builtin/ask";
import type { ToolContext, ToolResult } from "../src/tools/types";

const FORM = {
  title: "Leave request",
  intro: "I prefilled what your calendar shows.",
  fields: [
    { id: "start", label: "First day", type: "date", required: true, value: "2026-12-21" },
    { id: "days", label: "Working days", type: "number", min: 0.5, max: 30, step: 0.5, unit: "days", required: true, value: 3 },
    { id: "kind", label: "Kind of leave", type: "select", options: ["Annual", "Sick", "Parental"], value: "Annual" },
    { id: "cover", label: "Who covers", type: "text", placeholder: "A name" },
  ],
};

interface Harness {
  call: (input: unknown, run?: string) => Promise<ToolResult>;
  asked: AskQuestion[][];
}

/** The tool as the loop runs it: the input through its zod schema, then the call, with a presenter that answers. */
function harness(answer: (qs: AskQuestion[]) => AskOutcome | { parked: true }): Harness {
  const asked: AskQuestion[][] = [];
  const tool = createAskUserQuestionTool(async (qs) => {
    asked.push(qs);
    return answer(qs);
  });
  return {
    asked,
    call: async (input, run = "run-1") => {
      const parsed = tool.schema.safeParse(input);
      if (!parsed.success) return { content: `zod: ${parsed.error.issues.map((i) => i.message).join("; ")}`, isError: true };
      return tool.call(parsed.data, { cwd: "/w", runId: run } as ToolContext);
    },
  };
}

const text = (r: ToolResult) => (typeof r.content === "string" ? r.content : r.content.map((c) => ("text" in c ? c.text : "")).join(""));
const filled = (qs: AskQuestion[], patch: Record<string, unknown> = {}): AskOutcome => {
  const form = qs[0]!.form!;
  return formOutcome(qs[0]!, form, { ...initialFormValues(form), ...patch } as never);
};

describe("multiple choice, unchanged", () => {
  test("questions reach the presenter as before and the model reads the same lines", async () => {
    const h = harness((qs) => ({ declined: false, answers: [{ question: qs[0]!.question, answers: ["release/9.0"] }] }));
    const r = await h.call({ questions: [{ question: "Which branch?", options: [{ label: "master" }, { label: "release/9.0" }] }] });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toBe("The user answered:\n- Which branch? → release/9.0");
    expect(h.asked[0]).toEqual([{ question: "Which branch?", header: "Which branch", options: [{ label: "master" }, { label: "release/9.0" }] }]);
    expect(h.asked[0]![0]!.form).toBeUndefined();
  });

  test("a form key inside a question is dropped, never presented", async () => {
    const h = harness(() => ({ declined: true, answers: [] }));
    await h.call({ questions: [{ question: "Name?", form: FORM }] });
    expect(h.asked[0]![0]!.form).toBeUndefined();
  });

  test("the schema the model sees keeps questions as it was and adds form beside it", () => {
    const tool = createAskUserQuestionTool(async () => ({ declined: true, answers: [] }));
    const props = tool.jsonSchema.properties as Record<string, { type?: string; items?: { properties?: object }; required?: string[]; properties?: Record<string, unknown> }>;
    expect(Object.keys(props.questions!.items!.properties!)).toEqual(["question", "header", "multiSelect", "options"]);
    expect(props.form!.required).toEqual(["title", "fields"]);
    expect(JSON.stringify(tool.jsonSchema)).not.toMatch(/oneOf|additionalProperties|\$ref|"const"/);
    expect(tool.declaredArgs).toEqual(new Set(["questions", "form"]));
  });

  test("neither or both is refused with what to pass", async () => {
    const h = harness(() => ({ declined: true, answers: [] }));
    expect(text(await h.call({}))).toBe("Pass questions (choices to pick from) or form (fields to fill in).");
    expect(text(await h.call({ questions: [{ question: "Q?" }], form: FORM }))).toContain("not both");
    expect(h.asked).toHaveLength(0);
  });
});

describe("a form", () => {
  test("is presented as one question: its text version, a tab label, no options, the checked form", async () => {
    const h = harness((qs) => filled(qs));
    await h.call({ form: FORM });
    const [q] = h.asked[0]!;
    expect(q!.question.split("\n")[0]).toBe("Leave request");
    expect(q!.question).toContain("- Working days (a number from 0.5 to 30 days, required) Suggested: 3 days.");
    expect(q!.header).toBe("Leave");
    expect(q!.options).toEqual([]);
    expect(q!.form!.fields.map((f) => f.id)).toEqual(["start", "days", "kind", "cover"]);
  });

  test("answers round-trip: readable lines and the values as JSON", async () => {
    const h = harness((qs) => filled(qs, { days: 2.5, cover: "Priya" }));
    const r = await h.call({ form: FORM });
    const out = text(r);
    expect(out.split("\n").slice(0, 5)).toEqual(['The user filled in the form "Leave request":', "- First day: 21 Dec 2026", "- Working days: 2.5 days", "- Kind of leave: Annual", "- Who covers: Priya"]);
    const json = out.split("\n").find((l) => l.startsWith("Values as JSON: "))!.slice("Values as JSON: ".length);
    expect(JSON.parse(json)).toEqual({ start: "2026-12-21", days: 2.5, kind: "Annual", cover: "Priya" });
  });

  test("a form sent as a JSON string is read", async () => {
    const h = harness((qs) => filled(qs));
    const r = await h.call({ form: JSON.stringify(FORM) });
    expect(r.isError).toBeUndefined();
    expect(h.asked).toHaveLength(1);
  });

  test("values that fail the form's checks are named as unconfirmed; keys outside it are dropped", async () => {
    const h = harness((qs) => ({ declined: false, answers: [{ question: qs[0]!.question, answers: ["x"], values: { start: "2026-12-21", days: 40, kind: "Annual", admin: true } as never }] }));
    const out = text(await h.call({ form: FORM }));
    expect(out).toContain("These values did not pass the form's checks, so treat them as unconfirmed: Working days: Enter at most 30 days.");
    expect(out).not.toContain("admin");
  });

  test("a client that drew it as text: the person's words are accepted", async () => {
    const h = harness((qs) => ({ declined: false, answers: [{ question: qs[0]!.question, answers: ["from the 21st, three days, annual"] }] }));
    const out = text(await h.call({ form: FORM }));
    expect(out).toBe('The user answered the form "Leave request" in their own words (their screen showed it as text):\nfrom the 21st, three days, annual\nRead the values from their words; ask in chat for any that are missing or unclear.');
  });

  test("skipped, and parked", async () => {
    expect(text(await harness(() => ({ declined: true, answers: [] })).call({ form: FORM }))).toMatch(/^The user skipped the form without submitting it/);
    expect(text(await harness(() => ({ parked: true })).call({ form: FORM }))).toContain("PARKED");
  });
});

describe("a form the engine refuses: one repair a turn, like Show", () => {
  const BAD = { title: "Leave request", fields: [{ id: "Start", label: "First day", type: "date" }, { id: "days", label: "Days", type: "number", min: 5, max: 1 }] };

  test("the refusal lists every fault and offers one repair; nothing is shown", async () => {
    const h = harness((qs) => filled(qs));
    const r = await h.call({ form: BAD });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("The form was not shown: 2 faults.");
    expect(text(r)).toContain("- fields[0].id must be lowercase");
    expect(text(r)).toContain("- fields[1].min is above its max; swap them.");
    expect(text(r)).toContain("it is the one repair this form gets this turn");
    expect(h.asked).toHaveLength(0);
  });

  test("a second refusal ends forms for the turn; a third call is refused unseen; the next turn starts again", async () => {
    const h = harness((qs) => filled(qs));
    await h.call({ form: BAD });
    const second = text(await h.call({ form: BAD }));
    expect(second).toContain("The repair failed too. Do not call AskUserQuestion with a form again this turn");
    const third = await h.call({ form: FORM });
    expect(third.isError).toBe(true);
    expect(text(third)).toMatch(/^Forms were refused twice this turn/);
    expect(h.asked).toHaveLength(0);
    expect((await h.call({ form: FORM }, "run-2")).isError).toBeUndefined();
    expect(h.asked).toHaveLength(1);
  });

  test("a repaired form is shown and clears the count", async () => {
    const h = harness((qs) => filled(qs));
    await h.call({ form: BAD });
    expect((await h.call({ form: FORM })).isError).toBeUndefined();
    await h.call({ form: BAD });
    expect(text(await h.call({ form: BAD }))).toContain("The repair failed too");
    expect(h.asked).toHaveLength(1);
  });
});

describe("formatOutcome without the questions reads as before", () => {
  test("a form outcome given no questions is an ordinary answer", () => {
    const form: AskForm = { title: "T", fields: [{ id: "a", label: "A", type: "text" }] };
    expect(formatOutcome(formOutcome({ question: "T" }, form, { a: "x" }))).toBe("The user answered:\n- T → A: x");
  });
});

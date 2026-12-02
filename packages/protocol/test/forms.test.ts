import { describe, expect, test } from "bun:test";
import {
  type AskForm,
  checkForm,
  checkFormValues,
  fieldError,
  type FormField,
  FORM_LIMITS,
  formAnswerLine,
  formFallbackText,
  formatFormValue,
  formOutcome,
  initialFormValues,
  parseFieldText,
} from "../src/index";

/** The gallery's transfer order (prototype 10, block 23), as a form. */
const TRANSFER = {
  title: "Transfer order",
  intro: "Prefilled from option B. Check it, then send it for approval.",
  submitLabel: "Send for approval",
  fields: [
    { id: "from", label: "Ship from", type: "select", options: ["Reno DC", "Dallas DC"], value: "Reno DC" },
    { id: "qty", label: "Quantity", type: "number", min: 100, max: 1720, step: 100, unit: "units", required: true, value: 1200 },
    { id: "ship", label: "Ship date", type: "date", min: "2026-11-30", max: "2026-12-09", required: true, value: "2026-12-02" },
    { id: "po", label: "PO number", type: "text", pattern: "PO-\\d{4}", patternMessage: "Use a PO number like PO-1234." },
    { id: "regions", label: "Regions", type: "multiselect", options: ["West", "Central", "East"], max: 2 },
    { id: "note", label: "Note for the Reno team", type: "textarea", maxLength: 400, help: "Optional" },
    { id: "rush", label: "Rush it", type: "checkbox" },
  ],
};

const accepted = (raw: unknown): AskForm => {
  const r = checkForm(raw);
  if (!r.ok) throw new Error(JSON.stringify(r.faults));
  return r.form;
};
const faultsOf = (raw: unknown) => {
  const r = checkForm(raw);
  if (r.ok) throw new Error("accepted");
  return r;
};
const one = (field: Record<string, unknown>) => ({ title: "T", fields: [{ id: "f", label: "F", ...field }] });

describe("checkForm: a definition the engine accepts", () => {
  test("the transfer order is accepted as written, every type of field included", () => {
    const form = accepted(TRANSFER);
    expect(form.fields.map((f) => f.type)).toEqual(["select", "number", "date", "text", "multiselect", "textarea", "checkbox"]);
    expect(form.fields[1]).toEqual(TRANSFER.fields[1] as FormField);
    expect(form.submitLabel).toBe("Send for approval");
    expect(form.allowSkip).toBeUndefined();
  });

  test("strings are trimmed; allowSkip false is kept", () => {
    const form = accepted({ title: "  Leave request ", allowSkip: false, fields: [{ id: "why", label: " Reason ", type: "text" }] });
    expect(form.title).toBe("Leave request");
    expect(form.fields[0]?.label).toBe("Reason");
    expect(form.allowSkip).toBe(false);
  });
});

describe("checkForm: what it refuses, and the words it tells the model", () => {
  test("not an object", () => {
    for (const x of [null, "form", 3, []]) expect(faultsOf(x).faults[0]?.path).toBe("form");
  });

  test("bounded field count: 12 is accepted, 13 and 0 are not", () => {
    const fields = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, label: `F${i}`, type: "text" }));
    expect(checkForm({ title: "T", fields: fields(FORM_LIMITS.fields) }).ok).toBe(true);
    expect(faultsOf({ title: "T", fields: fields(13) }).faults[0]?.message).toContain("1 to 12 fields; it has 13");
    expect(faultsOf({ title: "T", fields: [] }).faults[0]?.path).toBe("fields");
  });

  test("bounded size: a form over 16,384 characters of JSON is refused whole", () => {
    const big = { title: "T", fields: [{ id: "f", label: "F", type: "text", help: "x".repeat(17_000) }] };
    const r = faultsOf(big);
    expect(r.faults).toHaveLength(1);
    expect(r.faults[0]?.message).toContain("at most 16384");
  });

  test("bounded options: a select needs 2 to 20 distinct choices", () => {
    expect(faultsOf(one({ type: "select", options: ["only"] })).faults[0]?.message).toContain("2 to 20 choices");
    expect(faultsOf(one({ type: "select", options: Array.from({ length: 21 }, (_, i) => `o${i}`) })).faults[0]?.path).toBe("fields[0].options");
    expect(faultsOf(one({ type: "select", options: ["a", "a"] })).faults[0]?.message).toContain('"a" twice');
    expect(faultsOf(one({ type: "select" })).faults[0]?.path).toBe("fields[0].options");
  });

  test("bounded text: a title over 120 characters, a label over 80", () => {
    expect(faultsOf({ title: "t".repeat(121), fields: [{ id: "f", label: "F", type: "text" }] }).faults[0]?.message).toContain("121 characters; at most 120");
    expect(faultsOf(one({ type: "text", label: "l".repeat(81) })).faults[0]?.path).toBe("fields[0].label");
  });

  test("ids: lowercase, unique", () => {
    expect(faultsOf(one({ id: "Ship Date", type: "date" })).faults[0]?.path).toBe("fields[0].id");
    const dup = faultsOf({ title: "T", fields: [{ id: "a", label: "A", type: "text" }, { id: "a", label: "B", type: "text" }] });
    expect(dup.faults[0]).toEqual({ path: "fields[1].id", message: 'fields[1].id "a" is used by another field; ids must be unique.' });
  });

  test("an unknown type names the types; currency says to use number with a unit", () => {
    expect(faultsOf(one({ type: "email" })).faults[0]?.message).toContain("text, textarea, number, date, select, multiselect, checkbox");
    expect(faultsOf(one({ type: "currency" })).faults[0]?.message).toContain('number with unit ("USD")');
  });

  test("unknown keys and keys of another type are named; default says to use value", () => {
    expect(faultsOf(one({ type: "text", default: "x" })).faults[0]?.message).toContain("Use value for a suggested value");
    expect(faultsOf(one({ type: "text", options: ["a", "b"] })).faults[0]?.message).toBe("fields[0].options does not apply to a text field; drop it.");
    expect(faultsOf(one({ type: "checkbox", unit: "kg" })).faults[0]?.path).toBe("fields[0].unit");
    expect(faultsOf({ title: "T", fields: [{ id: "f", label: "F", type: "text" }], submit: "Go" }).faults[0]?.message).toContain("not a form key");
  });

  test("validation rules are checked: a pattern must compile and carry its words; bounds must be in order", () => {
    expect(faultsOf(one({ type: "text", pattern: "(" , patternMessage: "No." })).faults[0]?.message).toContain("not a valid regular expression");
    expect(faultsOf(one({ type: "text", pattern: "\\d+" })).faults[0]?.path).toBe("fields[0].patternMessage");
    expect(faultsOf(one({ type: "text", patternMessage: "No." })).faults[0]?.message).toContain("only goes with a pattern");
    expect(faultsOf(one({ type: "number", min: 10, max: 1 })).faults[0]?.message).toContain("above its max");
    expect(faultsOf(one({ type: "date", min: "2026-02-30" })).faults[0]?.message).toContain("YYYY-MM-DD");
    expect(faultsOf(one({ type: "number", step: 0 })).faults[0]?.path).toBe("fields[0].step");
    expect(faultsOf(one({ type: "text", maxLength: 501 })).faults[0]?.message).toContain("1 to 500");
    expect(checkForm(one({ type: "textarea", maxLength: 4000 })).ok).toBe(true);
    expect(faultsOf(one({ type: "multiselect", options: ["a", "b"], max: 3 })).faults[0]?.message).toContain("0 to 2");
  });

  test("a suggestion must be one the person could send", () => {
    expect(faultsOf(one({ type: "number", max: 2000, value: 2500 })).faults[0]?.message).toContain("Enter at most 2,000.");
    expect(faultsOf(one({ type: "number", value: "1200" })).faults[0]?.message).toContain("must be a number");
    expect(faultsOf(one({ type: "select", options: ["a", "b"], value: "c" })).faults[0]?.path).toBe("fields[0].value");
    expect(faultsOf(one({ type: "date", value: "next Tuesday" })).faults[0]?.path).toBe("fields[0].value");
    expect(accepted(one({ type: "text", value: null })).fields[0]?.value).toBeUndefined();
  });

  test("every fault is listed, up to 10, the rest counted", () => {
    const fields = Array.from({ length: 12 }, (_, i) => ({ id: `F${i}`, label: "", type: "nope" }));
    const r = faultsOf({ title: "", fields });
    expect(r.faults).toHaveLength(FORM_LIMITS.faults);
    expect(r.omitted).toBeGreaterThan(20);
    expect(r.faults[0]?.path).toBe("title");
  });

  test("the accepted form is a copy: changing the input later changes nothing", () => {
    const raw = structuredClone(TRANSFER);
    const form = accepted(raw);
    (raw.fields[1] as { max: number }).max = 5;
    (raw.fields[0] as { options: string[] }).options.push("Austin DC");
    expect(form.fields[1]?.max).toBe(1720);
    expect(form.fields[0]?.options).toEqual(["Reno DC", "Dallas DC"]);
  });
});

describe("fieldError: the words next to the field", () => {
  const form = accepted(TRANSFER);
  const f = (id: string) => form.fields.find((x) => x.id === id)!;

  test("required, per type", () => {
    expect(fieldError(f("qty"), null)).toBe("Enter a number.");
    expect(fieldError(f("ship"), "")).toBe("Choose a date.");
    expect(fieldError({ id: "a", label: "A", type: "checkbox", required: true }, false)).toBe("Tick this box to continue.");
    expect(fieldError({ id: "a", label: "A", type: "multiselect", options: ["x", "y"], required: true }, [])).toBe("Choose at least one.");
    expect(fieldError(f("note"), "")).toBeUndefined();
  });

  test("range, step, unit", () => {
    expect(fieldError(f("qty"), 50)).toBe("Enter at least 100 units.");
    expect(fieldError(f("qty"), 1800)).toBe("Enter at most 1,720 units.");
    expect(fieldError(f("qty"), 1250)).toBe("Use steps of 100 from 100.");
    expect(fieldError(f("qty"), 1200)).toBeUndefined();
    expect(fieldError({ id: "a", label: "A", type: "number", step: 0.1 }, 0.3)).toBeUndefined();
  });

  test("dates in words", () => {
    expect(fieldError(f("ship"), "2026-11-29")).toBe("Choose 30 Nov 2026 or later.");
    expect(fieldError(f("ship"), "2026-12-10")).toBe("Choose 9 Dec 2026 or earlier.");
    expect(fieldError(f("ship"), "2026-02-30")).toBe("Enter a date as YYYY-MM-DD.");
  });

  test("pattern and length", () => {
    expect(fieldError(f("po"), "PO-12")).toBe("Use a PO number like PO-1234.");
    expect(fieldError(f("po"), "PO-1234")).toBeUndefined();
    expect(fieldError(f("po"), "xPO-1234")).toBe("Use a PO number like PO-1234.");
    expect(fieldError(f("note"), "x".repeat(401))).toBe("Use at most 400 characters.");
    expect(fieldError({ id: "a", label: "A", type: "text", minLength: 3 }, "ab")).toBe("Use at least 3 characters.");
  });

  test("choices", () => {
    expect(fieldError(f("from"), "Austin DC")).toBe("Choose one of the options.");
    expect(fieldError(f("regions"), ["West", "Central", "East"])).toBe("Choose at most 2.");
    expect(fieldError(f("regions"), ["North"])).toBe("Choose from the options.");
  });
});

describe("values: checked again, formatted, sent", () => {
  const form = accepted(TRANSFER);

  test("initial values are the suggestions, else empty", () => {
    expect(initialFormValues(form)).toEqual({ from: "Reno DC", qty: 1200, ship: "2026-12-02", po: null, regions: [], note: null, rush: false });
  });

  test("checkFormValues keeps only the form's fields, nulls the wrong kinds, and names each fault", () => {
    const r = checkFormValues(form, { from: "Reno DC", qty: "1200", ship: "2026-12-20", po: " PO-1234 ", extra: "x", rush: true });
    expect(r.values).toEqual({ from: "Reno DC", qty: null, ship: "2026-12-20", po: "PO-1234", regions: null, note: null, rush: true });
    expect(r.faults).toEqual([
      { id: "qty", label: "Quantity", message: "Not a number." },
      { id: "ship", label: "Ship date", message: "Choose 9 Dec 2026 or earlier." },
    ]);
    expect(checkFormValues(form, "not values").faults.map((x) => x.id)).toEqual(["qty", "ship"]);
  });

  test("formatted for a person", () => {
    const v = { ...initialFormValues(form), regions: ["West", "East"], note: "Dock 4\nafter 9am" };
    expect(formAnswerLine(form, v)).toBe("Ship from: Reno DC; Quantity: 1,200 units; Ship date: 2 Dec 2026; PO number: (blank); Regions: West, East; Note for the Reno team: Dock 4 after 9am; Rush it: No");
    expect(formatFormValue(form.fields[6]!, true)).toBe("Yes");
  });

  test("formOutcome: the readable line as the answer, the values beside it", () => {
    const v = initialFormValues(form);
    expect(formOutcome({ question: "q" }, form, v)).toEqual({ declined: false, answers: [{ question: "q", answers: [formAnswerLine(form, v)], values: v }] });
  });

  test("the text version names every field, what it takes, and the suggestion", () => {
    const text = formFallbackText(form);
    expect(text.split("\n")[0]).toBe("Transfer order");
    expect(text).toContain("- Quantity (a number from 100 to 1,720 units, required) Suggested: 1,200 units.");
    expect(text).toContain("- Ship date (a date from 30 Nov 2026 to 9 Dec 2026, required) Suggested: 2 Dec 2026.");
    expect(text).toContain("- Ship from (one of Reno DC, Dallas DC) Suggested: Reno DC.");
    expect(text).toContain("- Note for the Reno team (text, a few lines at most): Optional");
    expect(text).toContain("- Rush it (yes or no)");
  });
});

describe("parseFieldText: what a person types at a terminal", () => {
  const form = accepted(TRANSFER);
  const f = (id: string) => form.fields.find((x) => x.id === id)!;

  test("numbers with commas or the unit; dates; yes and no; choices by words or number", () => {
    expect(parseFieldText(f("qty"), "1,200 units")).toEqual({ value: 1200 });
    expect(parseFieldText(f("qty"), "lots")).toEqual({ error: "Enter a number." });
    expect(parseFieldText(f("ship"), "2026-12-03")).toEqual({ value: "2026-12-03" });
    expect(parseFieldText(f("ship"), "3 Dec")).toEqual({ error: "Enter a date as YYYY-MM-DD." });
    expect(parseFieldText(f("rush"), "y")).toEqual({ value: true });
    expect(parseFieldText(f("rush"), "")).toEqual({ value: false });
    expect(parseFieldText(f("from"), "2")).toEqual({ value: "Dallas DC" });
    expect(parseFieldText(f("from"), "reno dc")).toEqual({ value: "Reno DC" });
    expect(parseFieldText(f("regions"), "1, East")).toEqual({ value: ["West", "East"] });
    expect(parseFieldText(f("regions"), "North")).toEqual({ error: "Choose from the options, separated by commas." });
    expect(parseFieldText(f("po"), "  ")).toEqual({ value: null });
    const sizes: FormField = { id: "size", label: "Size", type: "select", options: ["1", "2", "4"] };
    expect(parseFieldText(sizes, "4")).toEqual({ value: "4" });
    expect(parseFieldText(sizes, "3")).toEqual({ value: "4" });
  });
});

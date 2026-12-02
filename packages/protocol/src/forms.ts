/**
 * A form on AskUserQuestion (DISPLAY-PROTOCOL-v0 §7.4): typed fields the person fills in, where a question would only
 * offer choices. The engine checks a definition before anyone sees it (`checkForm`); every client draws or prompts it
 * from the same definition and checks each value with the same words (`fieldError`); the engine checks the values
 * again when they come back (`checkFormValues`), because a client is a trust boundary.
 *
 * Plain functions with no zod, so a client's first page can hold them without a schema library.
 */

export const FORM_FIELD_TYPES = ["text", "textarea", "number", "date", "select", "multiselect", "checkbox"] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

export interface FormField {
  /** The key of this field's value in the answer's JSON: lowercase letters, digits and `_`, starting with a letter. */
  id: string;
  label: string;
  type: FormFieldType;
  /** One line under the field. */
  help?: string;
  /** Text, textarea and number fields. */
  placeholder?: string;
  required?: boolean;
  /** The model's suggested value: prefilled, and marked as suggested until the person changes it. */
  value?: FormValue;
  /** Text and textarea: characters. */
  minLength?: number;
  maxLength?: number;
  /** Text and textarea: the whole value must match (anchored). Always with `patternMessage`. */
  pattern?: string;
  /** The words shown when the value does not match `pattern`. */
  patternMessage?: string;
  /** Number: the value's bounds. Date: YYYY-MM-DD bounds. Multiselect: how many may be picked. */
  min?: number | string;
  max?: number | string;
  /** Number: the value is `min` (or 0) plus a whole number of steps. */
  step?: number;
  /** Number: shown after the value ("units", "kg", "USD"). */
  unit?: string;
  /** Select and multiselect. */
  options?: string[];
}

export interface AskForm {
  title: string;
  /** A sentence or two above the fields. */
  intro?: string;
  fields: FormField[];
  /** The submit button's words; clients default to "Send answer". */
  submitLabel?: string;
  /** False: the person can only submit (or answer in chat). Default true. */
  allowSkip?: boolean;
}

/** A field's value: text and dates as strings (YYYY-MM-DD), numbers, a multiselect's picks, a checkbox's state. */
export type FormValue = string | number | boolean | string[];
/** The answer's JSON: every field's id, `null` for one left empty. */
export type FormValues = Record<string, FormValue | null>;

export interface FormFault {
  /** Where in the form: `title`, `fields[2].options`. */
  path: string;
  /** What is wrong and what to do instead, for the model. */
  message: string;
}

export const FORM_LIMITS = {
  fields: 12,
  formChars: 16_384,
  titleChars: 120,
  introChars: 600,
  labelChars: 80,
  helpChars: 300,
  placeholderChars: 80,
  submitLabelChars: 30,
  idChars: 32,
  options: 20,
  optionChars: 80,
  unitChars: 16,
  patternChars: 200,
  patternMessageChars: 120,
  /** The longest value a text field takes, and its default `maxLength`. */
  textChars: 500,
  textareaChars: 4_000,
  /** Faults listed in one refusal; the rest are counted. */
  faults: 10,
} as const;

const ID = /^[a-z][a-z0-9_]*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const FORM_KEYS = new Set(["title", "intro", "fields", "submitLabel", "allowSkip"]);
const COMMON_KEYS = ["id", "label", "type", "help", "required", "value"];
const TYPE_KEYS: Record<FormFieldType, string[]> = {
  text: ["placeholder", "minLength", "maxLength", "pattern", "patternMessage"],
  textarea: ["placeholder", "minLength", "maxLength", "pattern", "patternMessage"],
  number: ["placeholder", "min", "max", "step", "unit"],
  date: ["min", "max"],
  select: ["options"],
  multiselect: ["options", "min", "max"],
  checkbox: [],
};
const ALL_FIELD_KEYS = new Set([...COMMON_KEYS, ...Object.values(TYPE_KEYS).flat()]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFieldType = (v: unknown): v is FormFieldType => typeof v === "string" && (FORM_FIELD_TYPES as readonly string[]).includes(v);
const isWhole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A real calendar date written YYYY-MM-DD. */
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !ISO_DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function numberText(n: number, unit?: string): string {
  return unit ? `${NUMBER.format(n)} ${unit}` : NUMBER.format(n);
}

/** "2 Dec 2026", the same in every client and time zone. */
export function dateText(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** A pattern as a whole-value test, or null when it does not compile. */
function anchored(pattern: string): RegExp | null {
  try {
    return new RegExp(`^(?:${pattern})$`, "u");
  } catch {
    return null;
  }
}

// ── the definition ──────────────────────────────────────────────────────────────────────────────────────────────

class Faults {
  readonly list: FormFault[] = [];
  omitted = 0;
  add(path: string, message: string): void {
    if (this.list.length < FORM_LIMITS.faults) this.list.push({ path, message });
    else this.omitted++;
  }
}

/** A trimmed string of 1..max characters at `path`, or undefined (with a fault when it was required or malformed). */
function text(f: Faults, path: string, v: unknown, max: number, required: boolean): string | undefined {
  if (v === undefined) {
    if (required) f.add(path, `${path} is required: a string of 1 to ${max} characters.`);
    return undefined;
  }
  if (typeof v !== "string" || !v.trim()) {
    f.add(path, `${path} must be a non-empty string of at most ${max} characters.`);
    return undefined;
  }
  const t = v.trim();
  if (t.length > max) {
    f.add(path, `${path} is ${t.length} characters; at most ${max}. Shorten it.`);
    return undefined;
  }
  return t;
}

function checkOptions(f: Faults, path: string, v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length < 2 || v.length > FORM_LIMITS.options) {
    f.add(`${path}.options`, `${path}.options must list 2 to ${FORM_LIMITS.options} choices as strings.`);
    return undefined;
  }
  const out: string[] = [];
  v.forEach((o, i) => {
    const t = text(f, `${path}.options[${i}]`, o, FORM_LIMITS.optionChars, true);
    if (t === undefined) return;
    if (out.includes(t)) f.add(`${path}.options[${i}]`, `${path}.options has "${t}" twice; each choice must be distinct.`);
    else out.push(t);
  });
  return out.length === v.length ? out : undefined;
}

function checkBounds(f: Faults, path: string, field: FormField, raw: Record<string, unknown>): void {
  const { min, max } = raw;
  if (field.type === "number") {
    if (min !== undefined && !isFiniteNumber(min)) f.add(`${path}.min`, `${path}.min must be a number.`);
    if (max !== undefined && !isFiniteNumber(max)) f.add(`${path}.max`, `${path}.max must be a number.`);
    if (raw.step !== undefined && !(isFiniteNumber(raw.step) && raw.step > 0)) f.add(`${path}.step`, `${path}.step must be a number above 0.`);
  } else if (field.type === "date") {
    if (min !== undefined && !isIsoDate(min)) f.add(`${path}.min`, `${path}.min must be a date written YYYY-MM-DD.`);
    if (max !== undefined && !isIsoDate(max)) f.add(`${path}.max`, `${path}.max must be a date written YYYY-MM-DD.`);
  } else if (field.type === "multiselect") {
    const n = field.options?.length ?? FORM_LIMITS.options;
    for (const [k, b] of [["min", min], ["max", max]] as const) {
      if (b !== undefined && !(isWhole(b) && b <= n)) f.add(`${path}.${k}`, `${path}.${k} counts picks: a whole number from 0 to ${n}.`);
    }
  }
  const lo = field.type === "multiselect" || field.type === "number" ? (isFiniteNumber(min) ? min : undefined) : isIsoDate(min) ? min : undefined;
  const hi = field.type === "multiselect" || field.type === "number" ? (isFiniteNumber(max) ? max : undefined) : isIsoDate(max) ? max : undefined;
  if (lo !== undefined && hi !== undefined && lo > hi) f.add(`${path}.min`, `${path}.min is above its max; swap them.`);
  else {
    if (lo !== undefined) field.min = lo;
    if (hi !== undefined) field.max = hi;
  }
}

function checkLengths(f: Faults, path: string, field: FormField, raw: Record<string, unknown>): void {
  const cap = field.type === "textarea" ? FORM_LIMITS.textareaChars : FORM_LIMITS.textChars;
  const { minLength, maxLength, pattern, patternMessage } = raw;
  if (minLength !== undefined && !(isWhole(minLength) && minLength <= cap)) f.add(`${path}.minLength`, `${path}.minLength must be a whole number from 0 to ${cap}.`);
  if (maxLength !== undefined && !(isWhole(maxLength) && maxLength >= 1 && maxLength <= cap)) f.add(`${path}.maxLength`, `${path}.maxLength must be a whole number from 1 to ${cap}.`);
  if (isWhole(minLength) && isWhole(maxLength) && minLength > maxLength) f.add(`${path}.minLength`, `${path}.minLength is above its maxLength.`);
  else {
    if (isWhole(minLength) && minLength <= cap) field.minLength = minLength;
    if (isWhole(maxLength) && maxLength >= 1 && maxLength <= cap) field.maxLength = maxLength;
  }
  if (pattern === undefined) {
    if (patternMessage !== undefined) f.add(`${path}.patternMessage`, `${path}.patternMessage only goes with a pattern; drop it or add the pattern.`);
    return;
  }
  const p = text(f, `${path}.pattern`, pattern, FORM_LIMITS.patternChars, true);
  if (p !== undefined && !anchored(p)) f.add(`${path}.pattern`, `${path}.pattern is not a valid regular expression (JavaScript, u flag).`);
  const m = text(f, `${path}.patternMessage`, patternMessage, FORM_LIMITS.patternMessageChars, true);
  if (p !== undefined && m !== undefined && anchored(p)) {
    field.pattern = p;
    field.patternMessage = m;
  }
}

function checkField(f: Faults, raw: unknown, i: number, ids: Set<string>): FormField | undefined {
  const path = `fields[${i}]`;
  if (!isRecord(raw)) {
    f.add(path, `${path} must be an object with id, label and type.`);
    return undefined;
  }
  const before = f.list.length + f.omitted;
  const type = raw.type;
  if (!isFieldType(type)) {
    const hint = type === "currency" ? " For money, use number with unit (\"USD\")." : "";
    f.add(`${path}.type`, `${path}.type must be one of ${FORM_FIELD_TYPES.join(", ")}.${hint}`);
  }
  const id = raw.id;
  if (typeof id !== "string" || !ID.test(id) || id.length > FORM_LIMITS.idChars) {
    f.add(`${path}.id`, `${path}.id must be lowercase letters, digits and _, starting with a letter, at most ${FORM_LIMITS.idChars} characters ("ship_date").`);
  } else if (ids.has(id)) {
    f.add(`${path}.id`, `${path}.id "${id}" is used by another field; ids must be unique.`);
  } else ids.add(id);
  const label = text(f, `${path}.label`, raw.label, FORM_LIMITS.labelChars, true);
  for (const k of Object.keys(raw)) {
    if (!ALL_FIELD_KEYS.has(k)) {
      const hint = k === "default" ? " Use value for a suggested value." : "";
      f.add(`${path}.${k}`, `${path}.${k} is not a field key.${hint} A field takes ${[...ALL_FIELD_KEYS].join(", ")}.`);
    } else if (isFieldType(type) && !COMMON_KEYS.includes(k) && !TYPE_KEYS[type].includes(k)) {
      f.add(`${path}.${k}`, `${path}.${k} does not apply to a ${type} field; drop it.`);
    }
  }
  if (!isFieldType(type) || typeof id !== "string" || label === undefined) return undefined;
  const field: FormField = { id, label, type };
  const help = text(f, `${path}.help`, raw.help, FORM_LIMITS.helpChars, false);
  if (help !== undefined) field.help = help;
  if (TYPE_KEYS[type].includes("placeholder")) {
    const placeholder = text(f, `${path}.placeholder`, raw.placeholder, FORM_LIMITS.placeholderChars, false);
    if (placeholder !== undefined) field.placeholder = placeholder;
  }
  if (raw.required !== undefined) {
    if (typeof raw.required !== "boolean") f.add(`${path}.required`, `${path}.required must be true or false.`);
    else if (raw.required) field.required = true;
  }
  if (type === "text" || type === "textarea") checkLengths(f, path, field, raw);
  if (type === "select" || type === "multiselect") {
    const options = checkOptions(f, path, raw.options);
    if (options) field.options = options;
  }
  if (type === "number" || type === "date" || type === "multiselect") checkBounds(f, path, field, raw);
  if (type === "number") {
    if (isFiniteNumber(raw.step) && raw.step > 0) field.step = raw.step;
    const unit = text(f, `${path}.unit`, raw.unit, FORM_LIMITS.unitChars, false);
    if (unit !== undefined) field.unit = unit;
  }
  if (f.list.length + f.omitted > before) return undefined;
  if (raw.value !== undefined && raw.value !== null) {
    const shaped = valueOfShape(field, raw.value);
    const why = shaped === undefined ? `must be ${shapeWords(field)}` : fieldError(field, shaped);
    if (why) f.add(`${path}.value`, `${path}.value (your suggestion) ${shaped === undefined ? why : `fails the field's own check: ${why}`} Fix the suggestion or drop it.`);
    else if (shaped !== undefined) field.value = shaped;
  }
  return field;
}

export type FormCheck = { ok: true; form: AskForm } | { ok: false; faults: FormFault[]; omitted: number };

/** Check a form definition. A refusal lists every fault (up to `FORM_LIMITS.faults`) so one repair can fix them all;
 *  an accepted form is returned trimmed, with only the keys its fields' types take. Never throws. */
export function checkForm(raw: unknown): FormCheck {
  const f = new Faults();
  if (!isRecord(raw)) {
    f.add("form", "form must be an object with a title and fields.");
    return { ok: false, faults: f.list, omitted: 0 };
  }
  const size = JSON.stringify(raw).length;
  if (size > FORM_LIMITS.formChars) {
    f.add("form", `form is ${size} characters of JSON; at most ${FORM_LIMITS.formChars}. Use fewer fields or shorter help and options.`);
    return { ok: false, faults: f.list, omitted: 0 };
  }
  for (const k of Object.keys(raw)) if (!FORM_KEYS.has(k)) f.add(k, `${k} is not a form key; a form takes ${[...FORM_KEYS].join(", ")}.`);
  const title = text(f, "title", raw.title, FORM_LIMITS.titleChars, true);
  const intro = text(f, "intro", raw.intro, FORM_LIMITS.introChars, false);
  const submitLabel = text(f, "submitLabel", raw.submitLabel, FORM_LIMITS.submitLabelChars, false);
  if (raw.allowSkip !== undefined && typeof raw.allowSkip !== "boolean") f.add("allowSkip", "allowSkip must be true or false.");
  const fields: FormField[] = [];
  if (!Array.isArray(raw.fields) || raw.fields.length < 1 || raw.fields.length > FORM_LIMITS.fields) {
    f.add("fields", `fields must list 1 to ${FORM_LIMITS.fields} fields${Array.isArray(raw.fields) ? `; it has ${raw.fields.length}` : ""}.`);
  } else {
    const ids = new Set<string>();
    raw.fields.forEach((x, i) => {
      const field = checkField(f, x, i, ids);
      if (field) fields.push(field);
    });
  }
  if (f.list.length || title === undefined) return { ok: false, faults: f.list, omitted: f.omitted };
  return {
    ok: true,
    form: { title, ...(intro !== undefined ? { intro } : {}), fields, ...(submitLabel !== undefined ? { submitLabel } : {}), ...(raw.allowSkip === false ? { allowSkip: false } : {}) },
  };
}

// ── values ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** `v` as this field's kind of value, or undefined when it is not one (a string for a number, a list for a select). */
function valueOfShape(field: FormField, v: unknown): FormValue | undefined {
  switch (field.type) {
    case "text":
    case "textarea":
    case "date":
    case "select":
      return typeof v === "string" ? v : undefined;
    case "number":
      return isFiniteNumber(v) ? v : undefined;
    case "multiselect":
      return Array.isArray(v) && v.every((x) => typeof x === "string") ? [...(v as string[])] : undefined;
    case "checkbox":
      return typeof v === "boolean" ? v : undefined;
  }
}

function shapeWords(field: FormField): string {
  switch (field.type) {
    case "number":
      return "a number.";
    case "multiselect":
      return "a list of its options.";
    case "checkbox":
      return "true or false.";
    case "date":
      return "a date written YYYY-MM-DD.";
    default:
      return "a string.";
  }
}

export function isEmptyValue(v: FormValue | null | undefined): boolean {
  return v === undefined || v === null || v === false || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);
}

const REQUIRED: Record<FormFieldType, string> = {
  text: "Enter a value.",
  textarea: "Enter a value.",
  number: "Enter a number.",
  date: "Choose a date.",
  select: "Choose an option.",
  multiselect: "Choose at least one.",
  checkbox: "Tick this box to continue.",
};

/**
 * Why this value cannot be sent, in the words shown next to the field, or undefined when it can. An empty optional
 * field is fine. The same check runs in every client and in the engine.
 */
export function fieldError(field: FormField, v: FormValue | null | undefined): string | undefined {
  if (isEmptyValue(v)) return field.required ? REQUIRED[field.type] : undefined;
  switch (field.type) {
    case "text":
    case "textarea": {
      if (typeof v !== "string") return REQUIRED[field.type];
      const max = field.maxLength ?? (field.type === "textarea" ? FORM_LIMITS.textareaChars : FORM_LIMITS.textChars);
      if (field.minLength !== undefined && v.length < field.minLength) return `Use at least ${NUMBER.format(field.minLength)} characters.`;
      if (v.length > max) return `Use at most ${NUMBER.format(max)} characters.`;
      if (field.pattern && !anchored(field.pattern)?.test(v)) return field.patternMessage ?? "This is not in the expected format.";
      return undefined;
    }
    case "number": {
      if (!isFiniteNumber(v)) return "Enter a number.";
      const min = typeof field.min === "number" ? field.min : undefined;
      const max = typeof field.max === "number" ? field.max : undefined;
      if (min !== undefined && v < min) return `Enter at least ${numberText(min, field.unit)}.`;
      if (max !== undefined && v > max) return `Enter at most ${numberText(max, field.unit)}.`;
      if (field.step !== undefined) {
        const steps = (v - (min ?? 0)) / field.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-9) return min ? `Use steps of ${NUMBER.format(field.step)} from ${NUMBER.format(min)}.` : `Use a multiple of ${NUMBER.format(field.step)}.`;
      }
      return undefined;
    }
    case "date": {
      if (!isIsoDate(v)) return "Enter a date as YYYY-MM-DD.";
      if (typeof field.min === "string" && v < field.min) return `Choose ${dateText(field.min)} or later.`;
      if (typeof field.max === "string" && v > field.max) return `Choose ${dateText(field.max)} or earlier.`;
      return undefined;
    }
    case "select":
      return typeof v === "string" && field.options?.includes(v) ? undefined : "Choose one of the options.";
    case "multiselect": {
      if (!Array.isArray(v) || !v.every((x) => field.options?.includes(x)) || new Set(v).size !== v.length) return "Choose from the options.";
      if (typeof field.min === "number" && v.length < field.min) return `Choose at least ${field.min}.`;
      if (typeof field.max === "number" && v.length > field.max) return `Choose at most ${field.max}.`;
      return undefined;
    }
    case "checkbox":
      return typeof v === "boolean" ? undefined : "Tick the box or leave it.";
  }
}

/** The values a form starts with: the suggestions, else empty. */
export function initialFormValues(form: AskForm): FormValues {
  return Object.fromEntries(form.fields.map((f) => [f.id, f.value ?? (f.type === "checkbox" ? false : f.type === "multiselect" ? [] : null)]));
}

export interface FormValueFault {
  id: string;
  label: string;
  message: string;
}

/** The values a client sent, checked against the form: every field's id (null when absent or not its kind of value),
 *  nothing else, and the faults in the field's own words. */
export function checkFormValues(form: AskForm, raw: unknown): { values: FormValues; faults: FormValueFault[] } {
  const given = isRecord(raw) ? raw : {};
  const values: FormValues = {};
  const faults: FormValueFault[] = [];
  for (const field of form.fields) {
    const v = given[field.id];
    const shaped = v === undefined || v === null ? null : (valueOfShape(field, v) ?? null);
    const value = typeof shaped === "string" && field.type !== "textarea" ? shaped.trim() : shaped;
    values[field.id] = field.type === "checkbox" ? value === true : isEmptyValue(value) ? null : value;
    const why = v !== undefined && v !== null && shaped === null ? `Not ${shapeWords(field).replace(/\.$/, "")}.` : fieldError(field, value);
    if (why) faults.push({ id: field.id, label: field.label, message: why });
  }
  return { values, faults };
}

/** A value as the person reads it: "1,200 units", "2 Dec 2026", "Yes", "(blank)". */
export function formatFormValue(field: FormField, v: FormValue | null | undefined): string {
  if (field.type === "checkbox") return v === true ? "Yes" : "No";
  if (isEmptyValue(v)) return "(blank)";
  if (field.type === "number" && typeof v === "number") return numberText(v, field.unit);
  if (field.type === "date" && isIsoDate(v)) return dateText(v);
  if (Array.isArray(v)) return v.join(", ");
  return String(v);
}

/** One "Label: value" per field. */
export function formAnswerLines(form: AskForm, values: FormValues): string[] {
  return form.fields.map((f) => `${f.label}: ${formatFormValue(f, values[f.id])}`);
}

/** The answer's readable line, the text a client with no form puts beside the values. */
export function formAnswerLine(form: AskForm, values: FormValues): string {
  return formAnswerLines(form, values)
    .map((l) => l.replace(/\s*\n\s*/g, " "))
    .join("; ");
}

/** What a field takes, in words, for the text version. */
function describeField(field: FormField): string {
  const range = (lo: string | undefined, hi: string | undefined) => (lo && hi ? ` from ${lo} to ${hi}` : lo ? ` of at least ${lo}` : hi ? ` of at most ${hi}` : "");
  switch (field.type) {
    case "text":
      return "text";
    case "textarea":
      return "text, a few lines at most";
    case "number": {
      const n = (b: number | string | undefined) => (typeof b === "number" ? NUMBER.format(b) : undefined);
      return `a number${range(n(field.min), n(field.max))}${field.unit ? ` ${field.unit}` : ""}`;
    }
    case "date": {
      const d = (b: number | string | undefined) => (typeof b === "string" ? dateText(b) : undefined);
      return `a date${range(d(field.min), d(field.max))}`;
    }
    case "select":
      return `one of ${field.options?.join(", ")}`;
    case "multiselect":
      return `any of ${field.options?.join(", ")}`;
    case "checkbox":
      return "yes or no";
  }
}

/**
 * The form as text, for a client that cannot draw it: the person answers in their own words, which the engine
 * accepts. Its first line is the title.
 */
export function formFallbackText(form: AskForm): string {
  const lines = form.fields.map((f) => {
    const suggested = f.value !== undefined ? ` Suggested: ${formatFormValue(f, f.value)}.` : "";
    return `- ${f.label} (${describeField(f)}${f.required ? ", required" : ""})${f.help ? `: ${f.help}` : ""}${suggested}`;
  });
  return [form.title, ...(form.intro ? [form.intro] : []), "Reply with a value for each:", ...lines].join("\n");
}

/** What a client sends for a filled-in form: the readable line as the answer, the values beside it. */
export function formOutcome(question: { question: string }, form: AskForm, values: FormValues): { declined: false; answers: [{ question: string; answers: string[]; values: FormValues }] } {
  return { declined: false, answers: [{ question: question.question, answers: [formAnswerLine(form, values)], values }] };
}

/**
 * A person's typed text as this field's value (a terminal prompt): numbers with commas or the unit, dates as
 * YYYY-MM-DD, yes/no, a choice by its words or its number, several separated by commas. Empty text is an empty value.
 */
export function parseFieldText(field: FormField, raw: string): { value: FormValue | null } | { error: string } {
  const t = raw.trim();
  if (field.type === "textarea") return { value: raw.trim() ? raw : null };
  if (!t) return { value: field.type === "checkbox" ? false : null };
  switch (field.type) {
    case "text":
      return { value: t };
    case "number": {
      const bare = field.unit && t.toLowerCase().endsWith(field.unit.toLowerCase()) ? t.slice(0, -field.unit.length) : t;
      const n = Number(bare.replace(/[,\s_]/g, ""));
      return Number.isFinite(n) && /\d/.test(bare) ? { value: n } : { error: "Enter a number." };
    }
    case "date":
      return isIsoDate(t) ? { value: t } : { error: "Enter a date as YYYY-MM-DD." };
    case "checkbox":
      if (/^(y|yes|true|1|x)$/i.test(t)) return { value: true };
      if (/^(n|no|false|0)$/i.test(t)) return { value: false };
      return { error: "Answer yes or no." };
    case "select": {
      const pick = optionOf(field.options ?? [], t);
      return pick === undefined ? { error: "Choose one of the options." } : { value: pick };
    }
    case "multiselect": {
      const picks = t.split(",").map((p) => optionOf(field.options ?? [], p.trim()));
      if (picks.some((p) => p === undefined)) return { error: "Choose from the options, separated by commas." };
      return { value: [...new Set(picks as string[])] };
    }
  }
}

/** An option by its words, else by its number: an option that is itself a number ("2") is read as its words. */
function optionOf(options: string[], t: string): string | undefined {
  const named = options.find((o) => o.toLowerCase() === t.toLowerCase());
  if (named !== undefined) return named;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 && n <= options.length ? options[n - 1] : undefined;
}

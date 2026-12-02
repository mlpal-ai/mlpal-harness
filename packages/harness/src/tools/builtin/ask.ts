import { checkForm, checkFormValues, formAnswerLines, formFallbackText, type AskForm, type FormFault, type FormValues } from "@mlpal/harness-protocol";
import { z } from "zod";
import { parseJsonLenient } from "../json";
import { defineTool, type Tool, type ToolContext, type ToolResult } from "../types";

/**
 * AskUserQuestion — structured questions when a decision is genuinely the developer's to make.
 *
 * The tool is a thin seam: the engine owns the schema and the result contract; the HOST injects
 * `present`, which renders the interactive questionnaire (tabs, options, previews, free text,
 * notes) and returns the answers. Headless hosts don't register this tool at all, and the
 * prompt tells the model to decide-and-proceed there.
 *
 * Result contract (what the model sees):
 * - answered: one line per question — "Q → answer[, answer…]" plus "(note: …)" when the user
 *   attached free text to a selection.
 * - declined: a clear sentence that the user closed the form and wants to discuss in chat —
 *   the model should continue the conversation, not re-ask the same form.
 * - a form (`form` in place of `questions`): the values as readable lines and as JSON, checked again here against
 *   the form; a form answered as text (a client that cannot draw forms shows its text version) as the person's words.
 *
 * A form is checked before anyone sees it (protocol forms.ts). A refusal lists every fault; as with Show, the model
 * gets one repair a turn, a second refusal ends forms for the turn, and a form shown clears the count.
 */

const optionSchema = z.object({
  label: z.string().min(1).max(60).describe("1–5 words shown on the choice"),
  description: z.string().max(300).optional().describe("one line of explanation / trade-offs"),
  preview: z
    .string()
    .max(4_000)
    .optional()
    .describe(
      "optional monospace preview (ASCII mockup, code snippet, config) rendered beside the options; use only to compare concrete artifacts — single-select questions only",
    ),
});

const questionSchema = z.object({
  question: z.string().min(1).describe("the complete question, ending with a question mark"),
  // Clamped, not validated: weaker models reliably blow a hard max-length and burn whole turns
  // on the retry (observed: 3 consecutive too_big failures). The tab simply truncates.
  header: z
    .string()
    .optional()
    .transform((h) => (h ?? "").trim().slice(0, 12))
    .describe("short chip label shown on the tab (~12 chars; longer is truncated, omitted is derived)"),
  multiSelect: z.boolean().optional().describe("true = checkboxes (several answers), false/omitted = pick one"),
  options: z
    .array(optionSchema)
    .max(5)
    .default([])
    .describe(
      '0–5 distinct choices. OMIT (or pass []) for an open-ended question — the form shows a free-text field. With choices, do NOT add an "Other"/"Type something" option — the UI adds free-text entry itself',
    ),
});

export type AskOption = z.infer<typeof optionSchema>;
/** `form`: set by the engine for a form call (never by the model in `questions`); the question is its text version. */
export type AskQuestion = z.infer<typeof questionSchema> & { form?: AskForm };

/** Models routinely stringify nested arrays in tool calls — and botch the inner escaping once the
 *  payload carries prose (descriptions, previews), which a strict JSON.parse cannot recover.
 *  Recovering here beats burning a whole model turn on a zod "expected array, received string"
 *  retry. The assertion narrows ZodEffects' `unknown` input back to the validated shape —
 *  runtime validation is unchanged. */
const questionsField = z.preprocess((v) => {
  if (typeof v !== "string") return v;
  const parsed = parseJsonLenient(v);
  return parsed.ok ? parsed.value : v; // on failure, let zod produce the real error
}, z.array(questionSchema).min(1).max(4)) as unknown as z.ZodType<AskQuestion[]>;

/** The form is checked by `checkForm`, which names every fault, not by zod; a stringified one is parsed first. */
const formField = z.preprocess((v) => {
  if (typeof v !== "string") return v;
  const parsed = parseJsonLenient(v);
  return parsed.ok ? parsed.value : v;
}, z.unknown());

export interface AskAnswer {
  question: string;
  /** Selected labels and/or the free text the user typed. Empty when skipped. */
  answers: string[];
  /** Free-text note attached to the selection (preview layout's `n`). */
  note?: string;
  /** A form's values by field id; `answers` then holds their readable line. */
  values?: FormValues;
}

export interface AskOutcome {
  /** User closed the form to keep talking instead — surface that, don't re-ask. */
  declined: boolean;
  answers: AskAnswer[];
}

/** The host renders the questionnaire. `ctx` names the asking session, so a host serving many
 *  sessions (yodex serve) routes the form to the right connection. */
export type PresentQuestions = (questions: AskQuestion[], ctx?: ToolContext) => Promise<AskOutcome | { parked: true }>;

/** Render the outcome the model reads. Kept deterministic and compact — it lands in context. */
/** The start of a parked ask's tool result: how a reader of the transcript (the verifier, D-54) knows the run ended
 *  waiting on the person's answer. */
const PARKED_PREFIX = "No user is attached to this session right now (headless/scheduled run).";

export function isParkedAskResult(content: string): boolean {
  return content.startsWith(PARKED_PREFIX);
}

const FORM_SKIPPED =
  "The user skipped the form without submitting it — they may want to talk it through in chat instead. " +
  "Continue the conversation; do not ask the same form again.";

/** What the model reads of a form's answer. Values come from a client, so they are checked again against the form:
 *  only its fields, each its kind of value, and any that fail the form's own checks are named as unconfirmed. */
export function formatFormAnswer(form: AskForm, answer: Pick<AskAnswer, "answers" | "values" | "note">): string {
  if (answer.values === undefined) {
    const text = answer.answers.join("\n").trim();
    if (!text) return `The user sent the form "${form.title}" back without filling it in. Continue the conversation; do not ask the same form again.`;
    return `The user answered the form "${form.title}" in their own words (their screen showed it as text):\n${text}\nRead the values from their words; ask in chat for any that are missing or unclear.`;
  }
  const { values, faults } = checkFormValues(form, answer.values);
  const bad = faults.length ? `\nThese values did not pass the form's checks, so treat them as unconfirmed: ${faults.map((f) => `${f.label}: ${f.message}`).join(" ")}` : "";
  return [`The user filled in the form "${form.title}":`, ...formAnswerLines(form, values).map((l) => `- ${l}`), `Values as JSON: ${JSON.stringify(values)}`].join("\n") + bad + (answer.note ? `\n(note: ${answer.note})` : "");
}

/** The form a question set asks, when it is a form call. */
export function formOf(questions: readonly AskQuestion[] | undefined): AskForm | undefined {
  return questions?.length === 1 ? questions[0]?.form : undefined;
}

/** `asked`: the questions the outcome answers, so a form's answer reads against its form. */
export function formatOutcome(outcome: AskOutcome | { parked: true }, asked?: readonly AskQuestion[]): string {
  if ("parked" in outcome) {
    return (
      PARKED_PREFIX + " Your questions were " +
      "PARKED for the user — they get a notification and will see them the next time they open this " +
      "session. Do as much as you responsibly can without the answers, then end the run with a clear " +
      "summary of what is done and exactly which decision is blocked on which question. Do not guess " +
      "the answers and do not re-ask."
    );
  }
  const form = formOf(asked);
  if (outcome.declined) {
    if (form) return FORM_SKIPPED;
    return (
      "The user closed the question form without submitting — they want to discuss this in chat instead. " +
      "Continue the conversation; do not re-ask the same form."
    );
  }
  if (form) return formatFormAnswer(form, outcome.answers[0] ?? { answers: [] });
  const lines = outcome.answers.map((a) => {
    const ans = a.answers.length > 0 ? a.answers.join(", ") : "(skipped)";
    return `- ${a.question} → ${ans}${a.note ? `  (note: ${a.note})` : ""}`;
  });
  return `The user answered:\n${lines.join("\n")}`;
}

/** Refused forms per run: the first refusal is repaired, the second ends forms for that run. Bounded, so a tool that
 *  outlives many runs forgets the oldest. */
class FormRepairs {
  private readonly byRun = new Map<string, number>();
  failuresOf(run: string): number {
    return this.byRun.get(run) ?? 0;
  }
  fail(run: string): number {
    const n = this.failuresOf(run) + 1;
    this.byRun.delete(run);
    this.byRun.set(run, n);
    if (this.byRun.size > 64) this.byRun.delete(this.byRun.keys().next().value as string);
    return n;
  }
  clear(run: string): void {
    this.byRun.delete(run);
  }
}

function faultLines(faults: FormFault[], omitted: number): string {
  return faults.map((f) => `- ${f.message}`).join("\n") + (omitted ? `\n(and ${omitted} more)` : "");
}

/** A tab label of at most 12 characters from the title, cut at a word where it can be. */
function headerOf(title: string): string {
  if (title.length <= 12) return title;
  const space = title.slice(0, 13).lastIndexOf(" ");
  return (space > 0 ? title.slice(0, space) : title.slice(0, 12)).trim();
}

/** The form's question: its text version (for a client that draws no forms), a tab label, no options. */
function formQuestion(form: AskForm): AskQuestion {
  return { question: formFallbackText(form), header: headerOf(form.title), options: [], form };
}

/** The model's schema for `form`, hand-written to the providers' common subset (display/schema.ts): no oneOf, one
 *  type name each, a free-form value described only. checkForm is the authority. */
const str = (description: string) => ({ type: "string", description });
const FORM_JSON_SCHEMA = {
  type: "object",
  description:
    "A short form in place of questions, for details to fill in (an order, a request, a profile, dates and amounts). Pass questions or form, not both.",
  properties: {
    title: str("what the form is for, e.g. 'Transfer order'"),
    intro: str("optional: a sentence above the fields"),
    submitLabel: str("optional: the submit button's words, e.g. 'Send for approval'"),
    allowSkip: { type: "boolean", description: "false hides Skip (the person can still answer in chat); default true" },
    fields: {
      type: "array",
      description: "1 to 12 fields, in the order asked",
      items: {
        type: "object",
        properties: {
          id: str("the key of this value in the answer's JSON: lowercase letters, digits and _, e.g. 'ship_date'"),
          label: str("the field's label"),
          type: { type: "string", enum: ["text", "textarea", "number", "date", "select", "multiselect", "checkbox"], description: "textarea is multi-line text; checkbox is one yes/no" },
          required: { type: "boolean" },
          value: { description: "your suggested value, prefilled and marked as suggested: text, a number, YYYY-MM-DD, one option, a list of options, or true/false" },
          help: str("optional: one line under the field"),
          placeholder: str("text, textarea and number only"),
          minLength: { type: "integer", description: "text and textarea" },
          maxLength: { type: "integer", description: "text (up to 500) and textarea (up to 4000)" },
          pattern: str("text and textarea: a regular expression the whole value must match; always with patternMessage"),
          patternMessage: str("the words shown when the value does not match, e.g. 'Use a PO number like PO-1234.'"),
          min: { description: "number: the smallest value; date: the earliest YYYY-MM-DD; multiselect: the fewest picks" },
          max: { description: "number: the largest value; date: the latest YYYY-MM-DD; multiselect: the most picks" },
          step: { type: "number", description: "number only" },
          unit: str("number only, e.g. 'units', 'kg', 'USD'"),
          options: { type: "array", items: { type: "string" }, description: "select and multiselect: 2 to 20 distinct choices" },
        },
        required: ["id", "label", "type"],
      },
    },
  },
  required: ["title", "fields"],
};

export function createAskUserQuestionTool(present: PresentQuestions): Tool<{ questions?: AskQuestion[]; form?: unknown }> {
  const repairs = new FormRepairs();
  const askForm = async (raw: unknown, ctx?: ToolContext): Promise<ToolResult> => {
    const run = ctx?.runId ?? "";
    if (repairs.failuresOf(run) >= 2) {
      return { content: "Forms were refused twice this turn and none was shown. Do not call AskUserQuestion with a form again this turn; ask for the details in your reply.", isError: true };
    }
    const check = checkForm(raw);
    if (!check.ok) {
      const count = check.faults.length + check.omitted;
      const head = `The form was not shown: ${count} fault${count === 1 ? "" : "s"}.`;
      const body = faultLines(check.faults, check.omitted);
      return repairs.fail(run) === 1
        ? { content: `${head}\n${body}\nFix all of them and call AskUserQuestion again with the corrected form; it is the one repair this form gets this turn.`, isError: true }
        : { content: `${head}\n${body}\nThe repair failed too. Do not call AskUserQuestion with a form again this turn; ask for the details in your reply.`, isError: true };
    }
    repairs.clear(run);
    const asked = [formQuestion(check.form)];
    return { content: formatOutcome(await present(asked, ctx), asked) };
  };
  const tool = defineTool({
    name: "AskUserQuestion",
    hands: "pure",
    description:
      "Ask the developer up to 4 structured questions when you are blocked on a decision that is genuinely theirs to make — ambiguous requirements, a fork between approaches, missing context you cannot read from the repo. Each question is its own tab and picks its shape: 2–5 labeled options for a choice (put your recommended one FIRST with '(Recommended)' appended to its label), multiSelect for several answers, option previews to compare concrete artifacts (UI mockups, code variants, configs), or NO options at all for an open-ended question — the form then shows a free-text field. Every choice question also gets free-text entry and notes automatically, so answers may contain text you didn't list. Batch related decisions into ONE call rather than asking serially. For details to fill in rather than choices (an order, a request, dates and amounts), pass form instead of questions: typed fields, your suggested values prefilled. Do NOT use it for choices with an obvious default, facts the code answers, or permission to proceed.",
    readOnly: true,
    schema: z.object({ questions: questionsField.optional(), form: formField.optional() }),
    async call(input, ctx) {
      if (input.form !== undefined) {
        if (input.questions?.length) return { content: "Pass questions or form, not both: ask the choices as select fields of the form.", isError: true };
        return askForm(input.form, ctx);
      }
      if (!input.questions?.length) return { content: "Pass questions (choices to pick from) or form (fields to fill in).", isError: true };
      const questions = input.questions.map((q) => ({
        ...q,
        // An empty/omitted header derives from the question itself — never a blank tab.
        header: q.header || q.question.replace(/\?+$/, "").trim().slice(0, 12),
      }));
      // Preview is a single-select affordance (the pane tracks the highlighted option) — enforce
      // the CC rule here so the model learns it from the error instead of a broken layout.
      for (const q of questions) {
        if (q.multiSelect && q.options.some((o) => o.preview)) {
          return {
            content: `Question "${q.header}": previews are single-select only — drop multiSelect or the previews.`,
            isError: true,
          };
        }
        if (q.multiSelect && q.options.length === 0) {
          return {
            content: `Question "${q.header}": multiSelect needs options — for an open-ended question, omit both.`,
            isError: true,
          };
        }
      }
      const outcome = await present(questions, ctx);
      return { content: formatOutcome(outcome) };
    },
  });
  const properties = { ...(tool.jsonSchema.properties as Record<string, unknown>), form: FORM_JSON_SCHEMA };
  return { ...tool, jsonSchema: { ...tool.jsonSchema, properties } };
}

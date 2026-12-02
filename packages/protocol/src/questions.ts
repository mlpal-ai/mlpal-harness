import type { AskForm, FormValues } from "./forms.js";

/**
 * Structured questions on the wire: what AskUserQuestion (harness tools/builtin/ask.ts) asks
 * and what the person answers. The engine's own zod schema is stricter (a header is always
 * derived, options default to []); these are the shapes a frontend sees and sends.
 */
export interface AskOption {
  label: string;
  description?: string;
  /** Monospace preview rendered beside the options; single-select questions only. */
  preview?: string;
}

export interface AskQuestion {
  question: string;
  /** Short chip label for the question's tab (~12 chars). */
  header?: string;
  multiSelect?: boolean;
  options?: AskOption[];
  /** A form in place of choices (forms.ts): the question is then its text version, options are empty, and a client
   *  that draws forms answers with `AskAnswer.values`. */
  form?: AskForm;
}

export interface AskAnswer {
  question: string;
  /** Selected labels and/or the free text the person typed. Empty when skipped. */
  answers: string[];
  /** Free-text note attached to a selection. */
  note?: string;
  /** A form's values by field id (`answers` then holds their readable line). Absent for a form answered as text. */
  values?: FormValues;
}

export interface AskOutcome {
  /** The person closed the form to keep talking instead; the model must not re-ask the form. */
  declined: boolean;
  answers: AskAnswer[];
}

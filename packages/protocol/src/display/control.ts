/**
 * The character classes every plain-text rule reads, in a module of their own with no zod, so a client's first page
 * can check text (criteria.ts) without the schemas (fields.ts re-exports them).
 */

/** C0 and C1 controls except tab and newline, and the invisible characters that reorder or hide text (bidirectional
 *  marks, embeddings, overrides and isolates, the zero-width space, the BOM): "\u202e0041" shows as "1400". The
 *  zero-width joiner and non-joiner stay, since emoji and several scripts need them. */
export const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u180e\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u;
/** CONTROL with tab and newline, for engine-written text that is stripped rather than refused. */
export const CONTROL_ALL = /[\u0000-\u001f\u007f-\u009f\u061c\u180e\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]+/gu;

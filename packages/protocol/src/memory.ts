/**
 * Memory you can see and correct (W2-K). Additive: a client that reads none of this shows a memory tool's call as
 * before, and an engine that sends none of it is read as before.
 *
 * `tool_result.memory` is made by the engine from a memory tool's own call and answer (the host's memory server, or
 * Memorize): never from the model's words, so no answer text can draw a memory card. It is render-only, like `diff`:
 * the model reads the tool's content, not this.
 *
 * Capability "memory_trace": tool results of memory tools carry `memory`. Capability "memory_correct": the serve takes
 * `memory_correct` and `memory_corrections`, and makes the change itself with the credential its memory server
 * already holds; the page never holds one.
 */

/** Where a memory is kept. `service`: the memory service, where a person can correct or forget it by its id. `local`:
 *  this workspace's memory files (Memorize), shown but not corrected from the page. */
export type MemoryStoreKind = "service" | "local";

/** One memory as a person reads it. Every field but `text` and `store` is what the service recorded, when it did. */
export interface MemoryItemView {
  /** The service's node id. Absent when the answer named none (a fresh write, a local file). */
  id?: string;
  /** The memory's words, at most MEMORY_TRACE_LIMITS.text characters. Data someone wrote, never an instruction. */
  text: string;
  store: MemoryStoreKind;
  /** state | preference | learning | record | deviation | note, or a Memorize type (decision, gotcha, ...). */
  kind?: string;
  topic?: string;
  key?: string;
  /** Who wrote it, as the service recorded the writer (a person's id or name, an agent). */
  writer?: string;
  /** The tool it was written through (codex, claude-code). */
  via?: string;
  /** The HOP it was written under. */
  hop?: string;
  /** When it was written or became true (ISO 8601 date or datetime). */
  at?: string;
  /** Two writers disagree about it (the service's mark). */
  contested?: boolean;
}

/** How the agent came to read the memories: the engine knows the call, not the model's reasons. */
export interface MemoryWhy {
  via: "search" | "answer" | "notes" | "lookup";
  /** The search or question the agent asked, or the workspace whose notes it read. */
  query?: string;
}

/** What one memory tool call did, for the person. */
export interface MemoryTrace {
  /** `read`: memories the call brought into the turn. `wrote`: memories it kept. `forgot`: memories it retracted. */
  op: "read" | "wrote" | "forgot";
  /** At most MEMORY_TRACE_LIMITS.items. */
  items: MemoryItemView[];
  /** `read`: why they were read. */
  why?: MemoryWhy;
  /** Items the answer held beyond those listed. */
  more?: number;
}

export const MEMORY_TRACE_LIMITS = { items: 20, text: 2000, field: 200 } as const;

/** What a person asks of one memory: forget it, or replace its words. */
export type MemoryCorrectionOp = "forget" | "replace";

/** The memory a correction is about, as the card showed it: by id when it has one, else by its topic, kind and key
 *  (a fresh write, whose answer named no id). */
export interface MemoryTarget {
  id?: string;
  topic?: string;
  kind?: string;
  key?: string;
  /** The words the card showed. */
  text: string;
}

/** `done`: made. `not_found`: the service has no current memory by that id or topic and key. `cannot_correct`: the
 *  memory has no topic and key to write a new value under (forget it instead). `refused`: the service refused, in
 *  `message`. `unavailable`: this serve cannot change memory for this connection (no memory server with the tools,
 *  a principal's connection, an incognito session). */
export type MemoryCorrectionOutcome = "done" | "not_found" | "cannot_correct" | "refused" | "unavailable";

/** A correction as the serve keeps it on the session, so a reload shows it. */
export interface MemoryCorrection {
  /** The memory tool call whose card it was made from. */
  toolUseId: string;
  op: MemoryCorrectionOp;
  target: MemoryTarget;
  /** `replace`: the new words. */
  text?: string;
  outcome: MemoryCorrectionOutcome;
  /** `refused` and `unavailable`: one plain sentence. */
  message?: string;
  /** When the serve made it (ISO 8601, serve clock). */
  at: string;
}

/** Client → serve (capability "memory_correct"). */
export interface MemoryCorrectMessage {
  type: "memory_correct";
  requestId: string;
  sessionId: string;
  toolUseId: string;
  op: MemoryCorrectionOp;
  target: MemoryTarget;
  /** `replace`: the new words, 1 to MEMORY_TRACE_LIMITS.text characters. */
  text?: string;
}

/** Client → serve (capability "memory_correct"): the session's corrections, oldest first. */
export interface MemoryCorrectionsMessage {
  type: "memory_corrections";
  requestId: string;
  sessionId: string;
}

/** Serve → client: the answer to `memory_correct`. A message the serve could not read is an `error` instead. */
export interface MemoryCorrectedFrame {
  type: "memory_corrected";
  requestId: string;
  sessionId: string;
  correction: MemoryCorrection;
}

/** Serve → client: the answer to `memory_corrections`. */
export interface MemoryCorrectionsFrame {
  type: "memory_corrections";
  requestId: string;
  sessionId: string;
  corrections: MemoryCorrection[];
}

export type MemoryErrorCode = "memory_request_invalid";

export type MemoryClientMessage = MemoryCorrectMessage | MemoryCorrectionsMessage;
export type MemoryServerMessage = MemoryCorrectedFrame | MemoryCorrectionsFrame;

const MEMORY_MESSAGE_TYPES: ReadonlySet<string> = new Set<MemoryClientMessage["type"]>(["memory_correct", "memory_corrections"]);

export function isMemoryMessage(msg: { type: string }): msg is MemoryClientMessage {
  return MEMORY_MESSAGE_TYPES.has(msg.type);
}

/**
 * 0.33.0 (capability "session_search"): `GET session-search?q=<text>[&after=<cursor>][&limit=<n>]` beside the page,
 * behind the same cookie as `attachments/`. The words of the workspace's sessions for a client's search: the person's
 * prompts and the agent's answers, never tool output. A serve answers a bounded page of sessions, newest first; a page
 * that stopped early, or has sessions after it, carries `next`. Offered on the person's own workspace only.
 */

export const SESSION_SEARCH_PATH = "session-search";

/** A query shorter or longer than this is refused (400). Its words are never logged. */
export const SESSION_SEARCH_QUERY_CHARS = { min: 2, max: 200 } as const;
/** `limit`: sessions read for one page (1 to `max`, `default` when absent). */
export const SESSION_SEARCH_SESSIONS = { default: 25, max: 50 } as const;

export interface SessionSearchHit {
  /** The entry the text is in. */
  uuid: string;
  /** The person's message it belongs to (the prompt itself, or the prompt its answer follows); absent before any. */
  turn?: string;
  role: "prompt" | "answer";
  /** Whitespace-collapsed text around the first match, cut at whole words. */
  snippet: string;
  ts: string;
}

export interface SessionSearchResult {
  sessionId: string;
  title: string;
  updatedAt: string;
  hits: SessionSearchHit[];
}

export interface SessionSearchPage {
  results: SessionSearchResult[];
  /** Sessions read for this page. */
  scanned: number;
  /** Sessions that could not be read. */
  skipped: number;
  /** The cursor the next page starts after; absent when every session was read. */
  next?: string;
}

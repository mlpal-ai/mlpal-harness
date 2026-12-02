/**
 * W2-K: what a memory tool's call read, kept or forgot, for the person (`tool_result.memory`, protocol memory.ts).
 *
 * Made from the call's input and the tool's own answer, never from the model's words: the answer is the memory
 * server's (or Memorize's), so no text the model writes can draw a memory card. Pure; an answer this does not
 * recognise is no trace, never an error. The shapes read are the memory service's MCP answers: `memory_search` and
 * `memory_get` (`{nodes, edges}`, each node's writer in `props`), `memory_answer` (a Markdown packet whose facts are
 * `- [text](memory://node/<id>): labels — summary`), `memory_notes` (`# Workspace <w> (vN · updated <date> by <who>
 * via <tool>)`), `memory_write`, `memory_checkpoint`, `memory_retract`, and the builtin Memorize.
 */
import { MEMORY_TRACE_LIMITS, type MemoryItemView, type MemoryTrace } from "@mlpal/harness-protocol";

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const field = (v: unknown): string | undefined => str(v)?.slice(0, MEMORY_TRACE_LIMITS.field);
const words = (v: string): string => v.trim().slice(0, MEMORY_TRACE_LIMITS.text);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The bare tool name: `mcp__memory__memory_search` → `memory_search`. */
export function bareMemoryToolName(name: string): string {
  return name.startsWith("mcp__") ? name.slice(name.lastIndexOf("__") + 2) : name;
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

/** A tool whose answer is text may still come wrapped as `{"result": "<text>"}`. */
function textOf(content: string): string {
  const j = parseJson(content);
  return isObj(j) && typeof j.result === "string" ? j.result : content;
}

/** Items over the limit are counted, not listed. */
function capped(op: MemoryTrace["op"], items: MemoryItemView[], why?: MemoryTrace["why"]): MemoryTrace | undefined {
  if (!items.length) return undefined;
  const over = items.length - MEMORY_TRACE_LIMITS.items;
  return { op, items: items.slice(0, MEMORY_TRACE_LIMITS.items), ...(why ? { why } : {}), ...(over > 0 ? { more: over } : {}) };
}

/** Optional fields, each only when present. */
function view(base: { text: string; store: MemoryItemView["store"] }, fields: Omit<MemoryItemView, "text" | "store">): MemoryItemView {
  const out: MemoryItemView = { ...base };
  for (const [k, v] of Object.entries(fields) as Array<[keyof typeof fields, unknown]>) if (v !== undefined && v !== false) (out as unknown as Json)[k] = v;
  return out;
}

/** When a node became true: its own mark, else the earliest live edge that touches it. */
function nodeTime(node: Json, edges: Json[]): string | undefined {
  const props = isObj(node.props) ? node.props : {};
  const own = field(props.since) ?? field(props.valid_at) ?? field(node.valid_at);
  if (own) return own;
  const times = edges
    .filter((e) => (e.src_id === node.id || e.dst_id === node.id) && !e.invalid_at)
    .map((e) => field(e.valid_at))
    .filter((t): t is string => Boolean(t))
    .sort();
  return times[0];
}

function nodeItems(answer: unknown): MemoryItemView[] {
  if (!isObj(answer) || !Array.isArray(answer.nodes)) return [];
  const edges = Array.isArray(answer.edges) ? answer.edges.filter(isObj) : [];
  const out: MemoryItemView[] = [];
  for (const node of answer.nodes.filter(isObj)) {
    const props = isObj(node.props) ? node.props : {};
    const status = str(node.status);
    if (status && status !== "committed") continue;
    const text = str(props.statement) ?? str(node.summary) ?? str(node.name);
    if (!text) continue;
    out.push(
      view(
        { text: words(text), store: "service" },
        {
          id: field(node.id),
          kind: field(props.kind) ?? field(node.type),
          topic: field(props.topic),
          key: field(props.claim_key),
          writer: field(props.written_by),
          via: field(props.client),
          hop: field(props.hop),
          at: nodeTime(node, edges),
          contested: node.contested === true,
        },
      ),
    );
  }
  return out;
}

const FACT_LINE = /^- \[(.+?)\]\(memory:\/\/node\/([^)\s]+)\):\s*(.*)$/;

/** A packet's facts and contested points, each once. */
function packetItems(markdown: string): MemoryItemView[] {
  const seen = new Map<string, MemoryItemView>();
  for (const line of markdown.split("\n")) {
    const m = FACT_LINE.exec(line.trim());
    if (!m) continue;
    const [, name, id, rest] = m as unknown as [string, string, string, string];
    const was = seen.get(id);
    const contested = /contested/.test(rest);
    if (was) {
      if (contested) was.contested = true;
      continue;
    }
    seen.set(id, view({ text: words(name), store: "service" }, { id: id.slice(0, MEMORY_TRACE_LIMITS.field), contested }));
  }
  return [...seen.values()];
}

const NOTE_HEAD = /^# Workspace (.+?) \(v\d+ · updated (\S+) by (.+?)(?: via (.+?))?\)\s*$/;

/** One item per workspace note, its sections as its words. */
function noteItems(markdown: string): MemoryItemView[] {
  const out: MemoryItemView[] = [];
  let cur: { head: RegExpExecArray; body: string[] } | undefined;
  const close = () => {
    if (!cur) return;
    const body = cur.body.join("\n").trim();
    if (body) {
      const [, workspace, at, writer, via] = cur.head as unknown as [string, string, string, string, string | undefined];
      out.push(view({ text: words(body), store: "service" }, { kind: "note", topic: field(workspace), at: field(at), writer: field(writer), via: field(via) }));
    }
  };
  for (const line of markdown.split("\n")) {
    const head = NOTE_HEAD.exec(line);
    if (head) {
      close();
      cur = { head, body: [] };
    } else if (cur) cur.body.push(line);
  }
  close();
  return out;
}

function claimItem(claim: unknown): MemoryItemView | undefined {
  if (!isObj(claim)) return undefined;
  const text = str(claim.value);
  if (!text) return undefined;
  return view({ text: words(text), store: "service" }, { kind: field(claim.kind), topic: field(claim.topic), key: field(claim.key) });
}

function writeTrace(input: Json, answer: unknown): MemoryTrace | undefined {
  if (!isObj(answer) || !isObj(answer.written) || count(answer.written.accepted) < 1) return undefined;
  const item = claimItem(input);
  return item ? capped("wrote", [item]) : undefined;
}

function checkpointTrace(input: Json, answer: unknown): MemoryTrace | undefined {
  if (!isObj(answer)) return undefined;
  const items: MemoryItemView[] = [];
  const claims = isObj(answer.claims) ? answer.claims : {};
  if (count(claims.accepted) > 0 && Array.isArray(input.claims)) {
    const rejected = new Set((Array.isArray(claims.rejected) ? claims.rejected : []).filter(isObj).map((r) => r.index));
    input.claims.forEach((c, i) => {
      const item = rejected.has(i) ? undefined : claimItem(c);
      if (item) items.push(item);
    });
  }
  if (answer.note_applied === true && isObj(input.note)) {
    const sections = Object.entries(input.note).filter((e): e is [string, string] => Boolean(str(e[1])));
    if (sections.length) items.push(view({ text: words(sections.map(([k, v]) => `${k}: ${v.trim()}`).join("\n")), store: "service" }, { kind: "note", topic: field(input.workspace) }));
  }
  return capped("wrote", items);
}

function retractTrace(input: Json, answer: unknown): MemoryTrace | undefined {
  if (!isObj(answer) || count(answer.retracted) < 1 || !Array.isArray(input.node_ids)) return undefined;
  const ids = input.node_ids.map(field).filter((id): id is string => Boolean(id));
  return capped("forgot", ids.map((id) => ({ id, text: id, store: "service" as const })));
}

function memorizeTrace(input: Json, content: string): MemoryTrace | undefined {
  const text = str(input.content);
  if (!text || !/^(saved|updated) memory /.test(content)) return undefined;
  return capped("wrote", [view({ text: words(text), store: "local" }, { kind: field(input.type) ?? "fact", key: field(input.slug), topic: field(input.scope) ?? "project" })]);
}

/**
 * The trace of one finished memory tool call, or undefined when it read, kept and forgot nothing (or failed, or is
 * not a memory call this knows). `name` may carry the MCP prefix.
 */
export function memoryTrace(name: string, input: unknown, content: string, isError: boolean): MemoryTrace | undefined {
  if (isError || typeof content !== "string") return undefined;
  const args = isObj(input) ? input : {};
  switch (bareMemoryToolName(name)) {
    case "memory_search": {
      const q = field(args.query);
      return capped("read", nodeItems(parseJson(content)), { via: "search", ...(q ? { query: q } : {}) });
    }
    case "memory_get": {
      const id = field(args.node_id);
      return capped("read", nodeItems(parseJson(content)), { via: "lookup", ...(id ? { query: id } : {}) });
    }
    case "memory_answer": {
      const q = field(args.query);
      return capped("read", packetItems(textOf(content)), { via: "answer", ...(q ? { query: q } : {}) });
    }
    case "memory_notes": {
      const w = field(args.workspace);
      return capped("read", noteItems(textOf(content)), { via: "notes", ...(w ? { query: w } : {}) });
    }
    case "memory_write":
      return writeTrace(args, parseJson(content));
    case "memory_checkpoint":
      return checkpointTrace(args, parseJson(content));
    case "memory_retract":
      return retractTrace(args, parseJson(content));
    case "Memorize":
      return memorizeTrace(args, content);
    default:
      return undefined;
  }
}

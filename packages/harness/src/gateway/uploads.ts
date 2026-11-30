/**
 * Upload references (protocol 0.29.0) are read back to their bytes as a model is called, here, the last step before a
 * request leaves (GatewayClient.stream): every caller of the gateway (the loop, a sub-agent, compaction, the judge)
 * sends what the person attached while its history holds only the reference. A reference that cannot be read (the
 * file deleted or edited in the workspace, an engine with no workspace) becomes a text block that says so and is
 * reported, so the call goes on and the model is told the truth instead of seeing nothing. An inline source never
 * carries its `name` to a model: no provider takes the field.
 */
import type { ContentBlock, Message, UploadSource } from "@mlpal/harness-protocol";
import type { UploadReader } from "../store/uploads";

/** `no_reader`: this client was given no store; `missing`: the store has no file that matches the reference. */
export type UnresolvedUpload = "missing" | "no_reader";

type Attachment = Extract<ContentBlock, { type: "image" | "document" }>;

const isAttachment = (b: ContentBlock): b is Attachment => b.type === "image" || b.type === "document";
const needsWork = (b: ContentBlock): boolean => isAttachment(b) && (b.source.type === "upload" || b.source.name !== undefined);

/** The line a reference that cannot be read becomes. The name is the person's own, quoted as data. */
export function unresolvedUploadText(s: UploadSource): string {
  return `[attachment ${JSON.stringify(s.name)} (${s.media_type}, ${s.size} bytes) is no longer in the workspace's uploads/, so it cannot be shown here]`;
}

async function resolveBlock(b: Attachment, reader: UploadReader | undefined, onUnresolved: (s: UploadSource, why: UnresolvedUpload) => void): Promise<ContentBlock> {
  const s = b.source;
  if (s.type === "base64") {
    const { name: _name, ...inline } = s;
    return { ...b, source: inline } as Attachment;
  }
  const bytes = reader ? await reader.read(s) : null;
  if (!bytes) {
    onUnresolved(s, reader ? "missing" : "no_reader");
    return { type: "text", text: unresolvedUploadText(s) };
  }
  return { type: b.type, source: { type: "base64", media_type: s.media_type, data: Buffer.from(bytes).toString("base64") } } as Attachment;
}

/** `messages` with every upload reference read back to inline bytes; the same array when none needs it. */
export async function resolveUploads(messages: Message[], reader: UploadReader | undefined, onUnresolved: (s: UploadSource, why: UnresolvedUpload) => void): Promise<Message[]> {
  if (!messages.some((m) => Array.isArray(m.content) && m.content.some(needsWork))) return messages;
  return Promise.all(
    messages.map(async (m) => {
      if (!Array.isArray(m.content) || !m.content.some(needsWork)) return m;
      const content = await Promise.all(m.content.map((b) => (needsWork(b) ? resolveBlock(b as Attachment, reader, onUnresolved) : b)));
      return { ...m, content };
    }),
  );
}

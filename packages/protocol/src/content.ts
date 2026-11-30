import { z } from "zod";

/**
 * Anthropic-Messages content blocks. This is yodex's internal canonical message
 * format — the gateway translates these to/from each provider, so the engine only
 * ever speaks this one shape. See docs/02 and docs/03.
 */

export const cacheControlSchema = z.object({ type: z.literal("ephemeral") });
export type CacheControl = z.infer<typeof cacheControlSchema>;

export const textBlockSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  cache_control: cacheControlSchema.optional(),
});
export type TextBlock = z.infer<typeof textBlockSchema>;

export const thinkingBlockSchema = z.object({
  type: z.literal("thinking"),
  thinking: z.string(),
  signature: z.string().optional(),
});
export type ThinkingBlock = z.infer<typeof thinkingBlockSchema>;

export const toolUseBlockSchema = z.object({
  type: z.literal("tool_use"),
  id: z.string(),
  name: z.string(),
  input: z.record(z.unknown()),
});
export type ToolUseBlock = z.infer<typeof toolUseBlockSchema>;

/** An attachment's bytes inline. `name` (0.29.0, capability "attachment_files") is the file's name as the person
 *  attached it, on `run.blocks` only: serve moves it onto the upload reference and strips it before anything is
 *  stored or sent to a model, which takes no such field. */
export const base64SourceSchema = z.object({
  type: z.literal("base64"),
  media_type: z.string(),
  data: z.string(),
  name: z.string().optional(),
});
export type Base64Source = z.infer<typeof base64SourceSchema>;

/** The one shape of an upload's content address: lowercase hex sha256, nothing else. */
export const UPLOAD_SHA256 = /^[0-9a-f]{64}$/;

/**
 * 0.29.0 (capability "attachment_files"): an attachment kept as a file in the workspace's `uploads/`, named by the
 * sha256 of its bytes. The history carries this reference instead of the bytes; the engine reads the file back when
 * it calls a model, and a page fetches it at `attachments/<sha256>` beside it (attachmentPath).
 */
export const uploadSourceSchema = z.object({
  type: z.literal("upload"),
  sha256: z.string().regex(UPLOAD_SHA256),
  media_type: z.string(),
  /** The file's name as the person attached it: untrusted text, for display only. */
  name: z.string(),
  /** The file's size in bytes. */
  size: z.number().int().nonnegative(),
});
export type UploadSource = z.infer<typeof uploadSourceSchema>;

const attachmentSourceSchema = z.discriminatedUnion("type", [base64SourceSchema, uploadSourceSchema]);

/** Where a page fetches an upload's bytes, relative to the page's own base (as `daemon/` is). */
export const attachmentPath = (sha256: string): string => `attachments/${sha256}`;

/** An image whose bytes are inline: what a tool result carries and what a model receives. */
export const inlineImageBlockSchema = z.object({ type: z.literal("image"), source: base64SourceSchema });
export type InlineImageBlock = z.infer<typeof inlineImageBlockSchema>;

/** An image in a message: inline, or (0.29.0) an upload reference. */
export const imageBlockSchema = z.object({ type: z.literal("image"), source: attachmentSourceSchema });
export type ImageBlock = z.infer<typeof imageBlockSchema>;

/** Documents (e.g. PDFs) the model can read natively, inline. */
export const inlineDocumentBlockSchema = z.object({ type: z.literal("document"), source: base64SourceSchema });
export type InlineDocumentBlock = z.infer<typeof inlineDocumentBlockSchema>;

/** A document in a message: inline, or (0.29.0) an upload reference. */
export const documentBlockSchema = z.object({ type: z.literal("document"), source: attachmentSourceSchema });
export type DocumentBlock = z.infer<typeof documentBlockSchema>;

/** tool_result content can be a plain string or a list of text/image/document blocks. */
export const toolResultBlocksSchema = z.array(
  z.union([textBlockSchema, inlineImageBlockSchema, inlineDocumentBlockSchema]),
);
export type ToolResultBlocks = z.infer<typeof toolResultBlocksSchema>;

export const toolResultContentSchema = z.union([z.string(), toolResultBlocksSchema]);

export const toolResultBlockSchema = z.object({
  type: z.literal("tool_result"),
  tool_use_id: z.string(),
  content: toolResultContentSchema,
  is_error: z.boolean().optional(),
  cache_control: cacheControlSchema.optional(),
});
export type ToolResultBlock = z.infer<typeof toolResultBlockSchema>;

export const contentBlockSchema = z.discriminatedUnion("type", [
  textBlockSchema,
  thinkingBlockSchema,
  toolUseBlockSchema,
  toolResultBlockSchema,
  imageBlockSchema,
  documentBlockSchema,
]);
export type ContentBlock = z.infer<typeof contentBlockSchema>;

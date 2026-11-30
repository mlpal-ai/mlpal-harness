/**
 * Attachments as files (protocol 0.29.0, capability "attachment_files"). An image or a PDF the person attaches is
 * written once into the workspace's `uploads/`, named by the sha256 of its bytes and an extension for its type, and
 * the session's history keeps an upload reference instead of the bytes: replaying a long session to a page no longer
 * carries every photo in it, and the page fetches each by its hash. A reader (the gateway as it calls a model, serve's
 * `attachments/<sha256>` route) gets the bytes only while they still hash to the name: a file edited, swapped or
 * replaced by a link in the workspace reads as missing, never as another file.
 *
 * Invariants:
 * - only the types in UPLOAD_TYPES are stored, each under its own extensions, so the type a file is served or sent as
 *   comes from this table, never from a request: nothing here is ever an SVG or HTML;
 * - `uploads/` is a plain folder directly under the real workspace root, never reached through a link, and a file is
 *   opened without following one;
 * - a write is a temporary file renamed into place: a reader sees a whole file or none, and two writers of the same
 *   bytes leave the same file.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { UPLOAD_SHA256, type UploadSource } from "@mlpal/harness-protocol";
import { IMAGE_MAX_BYTES, PDF_MAX_BYTES } from "../context/attachments";

export const UPLOADS_DIR = "uploads";

export interface UploadType {
  /** The first is the one a file is saved under when its own name has none of them. */
  extensions: readonly [string, ...string[]];
  maxBytes: number;
}

/** What may be stored, as the composer attaches it: the harness's own caps per kind. */
export const UPLOAD_TYPES: Readonly<Record<string, UploadType>> = {
  "image/png": { extensions: ["png"], maxBytes: IMAGE_MAX_BYTES },
  "image/jpeg": { extensions: ["jpg", "jpeg"], maxBytes: IMAGE_MAX_BYTES },
  "image/gif": { extensions: ["gif"], maxBytes: IMAGE_MAX_BYTES },
  "image/webp": { extensions: ["webp"], maxBytes: IMAGE_MAX_BYTES },
  "application/pdf": { extensions: ["pdf"], maxBytes: PDF_MAX_BYTES },
};

/** A reference's display name, at most this many characters. */
export const UPLOAD_NAME_MAX = 255;

export type UploadErrorCode = "unsupported_type" | "empty" | "too_large";

/** A file the store refuses to keep: the caller's to report, never a fault of the store. */
export class UploadError extends Error {
  override name = "UploadError";
  constructor(
    readonly code: UploadErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** A stored upload as read back: bytes that hash to its name, and the type its extension stands for. */
export interface StoredUpload {
  bytes: Uint8Array;
  mediaType: string;
  /** `<sha256>.<extension>`, inside `uploads/`. */
  fileName: string;
}

/** What a model call needs of the store: the bytes behind a reference, or null when they are not there. */
export interface UploadReader {
  read(source: UploadSource): Promise<Uint8Array | null>;
}

const typeOf = (mediaType: string): UploadType | undefined => (Object.hasOwn(UPLOAD_TYPES, mediaType) ? UPLOAD_TYPES[mediaType] : undefined);
const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** The person's file name as a reference shows it: its last path segment, no control characters, bounded. */
export function uploadName(name: string | undefined, mediaType: string): string {
  const last = (name ?? "").split(/[\\/]/).at(-1) ?? "";
  const clean = last.replace(/\p{Cc}/gu, "").trim().slice(0, UPLOAD_NAME_MAX);
  return clean || `attachment.${typeOf(mediaType)?.extensions[0] ?? "bin"}`;
}

/** The name's own extension when its type keeps files under it, else the type's first. */
function extensionFor(name: string, type: UploadType): string {
  const own = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  return type.extensions.includes(own) ? own : type.extensions[0];
}

const ABSENT: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);
const absent = (e: unknown): boolean => ABSENT.has((e as NodeJS.ErrnoException).code ?? "");

/**
 * A regular file's bytes, or null when the name holds anything else (absent, a link, a FIFO, a device, a folder) or
 * more than `maxBytes`. Never blocks on what the name holds: the path must be a regular file before it is opened (an
 * open of a FIFO waits for a writer), the open neither follows a link nor waits, and the handle must be that same file
 * (device and inode), so a swap between the check and the open reads as absent.
 */
async function readPlainFile(path: string, maxBytes: number): Promise<Uint8Array | null> {
  const before = await lstat(path).catch((e) => {
    if (absent(e)) return null;
    throw e;
  });
  if (!before?.isFile() || before.size > maxBytes) return null;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e) => {
    if (absent(e)) return null;
    throw e;
  });
  if (!handle) return null;
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino || st.size > maxBytes) return null;
    return new Uint8Array(await handle.readFile());
  } finally {
    await handle.close();
  }
}

/** The one write the store makes, a seam so a test can fail it part-way (a full disk, a quota). */
export interface UploadWrites {
  writeFile(path: string, bytes: Uint8Array, o: { flag: "wx"; mode: number }): Promise<void>;
}

export class UploadStore implements UploadReader {
  /** `root`: the workspace root; uploads live in `<root>/uploads/`. */
  constructor(
    private readonly root: string,
    private readonly writes: UploadWrites = { writeFile },
  ) {}

  static accepts(mediaType: string): boolean {
    return typeOf(mediaType) !== undefined;
  }

  /** Keeps `bytes` (once: the same bytes already kept are not written again) and returns their reference. */
  async put(bytes: Uint8Array, o: { mediaType: string; name?: string }): Promise<UploadSource> {
    const type = typeOf(o.mediaType);
    if (!type) throw new UploadError("unsupported_type", `${o.mediaType} is not a type an attachment is kept as`);
    if (bytes.length === 0) throw new UploadError("empty", "the attachment is empty");
    if (bytes.length > type.maxBytes) throw new UploadError("too_large", `the attachment is ${bytes.length} bytes; a ${o.mediaType} attachment may be at most ${type.maxBytes}`);
    const sha256 = sha256Of(bytes);
    const name = uploadName(o.name, o.mediaType);
    const kept = await this.load(sha256);
    if (kept) return { type: "upload", sha256, media_type: kept.mediaType, name, size: bytes.length };
    const dir = await this.dir({ create: true });
    const tmp = join(dir, `.${randomUUID()}.tmp`);
    try {
      await this.writes.writeFile(tmp, bytes, { flag: "wx", mode: 0o644 });
      await rename(tmp, join(dir, `${sha256}.${extensionFor(name, type)}`));
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    return { type: "upload", sha256, media_type: o.mediaType, name, size: bytes.length };
  }

  /** The upload whose bytes hash to `sha256`, or null: an invalid hash, no such file, or one that no longer matches. */
  async load(sha256: string): Promise<StoredUpload | null> {
    if (!UPLOAD_SHA256.test(sha256)) return null;
    const dir = await this.dir({ create: false });
    if (!dir) return null;
    for (const [mediaType, type] of Object.entries(UPLOAD_TYPES)) {
      for (const extension of type.extensions) {
        const fileName = `${sha256}.${extension}`;
        const bytes = await readPlainFile(join(dir, fileName), type.maxBytes);
        if (bytes && sha256Of(bytes) === sha256) return { bytes, mediaType, fileName };
      }
    }
    return null;
  }

  async read(source: UploadSource): Promise<Uint8Array | null> {
    const kept = await this.load(source.sha256);
    return kept && kept.mediaType === source.media_type ? kept.bytes : null;
  }

  /** `<real root>/uploads` when it is a plain folder (made first with `create`); null when absent and not made. */
  private async dir(o: { create: true }): Promise<string>;
  private async dir(o: { create: false }): Promise<string | null>;
  private async dir(o: { create: boolean }): Promise<string | null> {
    const dir = join(await realpath(this.root), UPLOADS_DIR);
    if (o.create) {
      await mkdir(dir, { mode: 0o755 }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
    }
    const st = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    if (st?.isDirectory() && !st.isSymbolicLink()) return dir;
    if (o.create) throw new Error(`${UPLOADS_DIR}/ is not a plain folder in the workspace`);
    return null;
  }
}

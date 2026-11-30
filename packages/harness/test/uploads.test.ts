import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Message, UploadSource } from "@mlpal/harness-protocol";
import { GatewayClient } from "../src/gateway/client";
import { resolveUploads } from "../src/gateway/uploads";
import { IMAGE_MAX_BYTES } from "../src/context/attachments";
import { UploadError, UploadStore, uploadName } from "../src/store/uploads";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

let root: string;
beforeEach(async () => {
  root = join(tmpdir(), `uploads-${crypto.randomUUID()}`);
  await mkdir(root, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("UploadStore", () => {
  test("put writes the bytes once at uploads/<sha256>.<ext> and returns the reference; the same bytes again write nothing new", async () => {
    const store = new UploadStore(root);
    const ref = await store.put(PNG, { mediaType: "image/png", name: "Photo.PNG" });
    expect(ref).toEqual({ type: "upload", sha256: sha(PNG), media_type: "image/png", name: "Photo.PNG", size: PNG.length });
    expect(await readFile(join(root, "uploads", `${sha(PNG)}.png`))).toEqual(PNG);
    const again = await store.put(PNG, { mediaType: "image/png", name: "other.png" });
    expect(again).toEqual({ ...ref, name: "other.png" });
    expect((await readdir(join(root, "uploads"))).sort()).toEqual([`${sha(PNG)}.png`]); // no temporary file left either
    expect((await stat(join(root, "uploads", `${sha(PNG)}.png`))).mode & 0o777).toBe(0o644);
  });

  test("the extension is the name's own when its type keeps it (jpeg), else the type's first; load finds either", async () => {
    const store = new UploadStore(root);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    await store.put(jpeg, { mediaType: "image/jpeg", name: "a.jpeg" });
    const pdf = Buffer.from("%PDF-1.4 x");
    await store.put(pdf, { mediaType: "application/pdf", name: "report.exe" });
    expect((await readdir(join(root, "uploads"))).sort()).toEqual([`${sha(jpeg)}.jpeg`, `${sha(pdf)}.pdf`].sort());
    expect(await store.load(sha(jpeg))).toMatchObject({ mediaType: "image/jpeg", fileName: `${sha(jpeg)}.jpeg` });
    expect(await store.load(sha(pdf))).toMatchObject({ mediaType: "application/pdf" });
  });

  test("refuses a type it does not keep (SVG, HTML), an empty file and one over the attach cap", async () => {
    const store = new UploadStore(root);
    for (const mediaType of ["image/svg+xml", "text/html", "application/octet-stream", "__proto__"]) {
      await expect(store.put(Buffer.from("<svg/>"), { mediaType })).rejects.toMatchObject({ code: "unsupported_type" });
    }
    await expect(store.put(new Uint8Array(), { mediaType: "image/png" })).rejects.toMatchObject({ code: "empty" });
    const err = await store.put(new Uint8Array(IMAGE_MAX_BYTES + 1), { mediaType: "image/png" }).catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect(err.code).toBe("too_large");
    expect(UploadStore.accepts("image/svg+xml")).toBe(false);
  });

  test("load takes only 64 lowercase hex characters: no path is ever built from anything else", async () => {
    const store = new UploadStore(root);
    await store.put(PNG, { mediaType: "image/png" });
    await writeFile(join(root, "secret.png"), PNG);
    for (const bad of ["../secret", `${sha(PNG).toUpperCase()}`, `${sha(PNG)}.png`, `../uploads/${sha(PNG)}`, "", sha(PNG).slice(1)]) {
      expect(await store.load(bad)).toBeNull();
    }
    expect(await store.load(sha(PNG))).not.toBeNull();
  });

  test("a file edited after it was kept reads as missing, never as other bytes; so does one that is gone", async () => {
    const store = new UploadStore(root);
    const ref = await store.put(PNG, { mediaType: "image/png" });
    await writeFile(join(root, "uploads", `${ref.sha256}.png`), Buffer.from("not the photo"));
    expect(await store.load(ref.sha256)).toBeNull();
    expect(await store.read(ref)).toBeNull();
    await rm(join(root, "uploads"), { recursive: true });
    expect(await store.read(ref)).toBeNull();
  });

  test("a link is never followed: neither a linked file nor a linked uploads/ folder", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, `${sha(PNG)}.png`), PNG);
    const work = join(root, "work");
    await mkdir(join(work, "uploads"), { recursive: true });
    await symlink(join(outside, `${sha(PNG)}.png`), join(work, "uploads", `${sha(PNG)}.png`));
    expect(await new UploadStore(work).load(sha(PNG))).toBeNull();

    const linked = join(root, "linked");
    await mkdir(linked);
    await symlink(outside, join(linked, "uploads"));
    const store = new UploadStore(linked);
    expect(await store.load(sha(PNG))).toBeNull();
    await expect(store.put(PNG, { mediaType: "image/png" })).rejects.toThrow("not a plain folder");
    expect((await lstat(join(linked, "uploads"))).isSymbolicLink()).toBe(true);
  });

  test("a FIFO at an upload's name reads as missing at once, never waiting for a writer; a put replaces it", async () => {
    const store = new UploadStore(root);
    await mkdir(join(root, "uploads"));
    const fifo = join(root, "uploads", `${sha(PNG)}.png`);
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    expect(await store.load(sha(PNG))).toBeNull();
    expect(await store.read({ type: "upload", sha256: sha(PNG), media_type: "image/png", name: "p.png", size: PNG.length })).toBeNull();
    await store.put(PNG, { mediaType: "image/png" });
    expect((await lstat(fifo)).isFile()).toBe(true);
    expect(await store.load(sha(PNG))).toMatchObject({ mediaType: "image/png" });
  }, 3_000);

  test("a folder at an upload's name reads as missing; a put there fails and leaves no temporary file", async () => {
    const store = new UploadStore(root);
    await mkdir(join(root, "uploads", `${sha(PNG)}.png`), { recursive: true });
    await writeFile(join(root, "uploads", `${sha(PNG)}.png`, "x"), "x");
    expect(await store.load(sha(PNG))).toBeNull();
    await expect(store.put(PNG, { mediaType: "image/png" })).rejects.toThrow();
    expect(await readdir(join(root, "uploads"))).toEqual([`${sha(PNG)}.png`]);
  }, 3_000);

  test("a write that fails part-way (a full disk) leaves no temporary file and no upload", async () => {
    const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    const store = new UploadStore(root, {
      writeFile: async (path, bytes) => {
        await writeFile(path, bytes.subarray(0, 10));
        throw full;
      },
    });
    await expect(store.put(PNG, { mediaType: "image/png" })).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await readdir(join(root, "uploads"))).toEqual([]);
    expect(await store.load(sha(PNG))).toBeNull();
  });

  test("read wants the reference's own type", async () => {
    const store = new UploadStore(root);
    const ref = await store.put(PNG, { mediaType: "image/png" });
    expect(await store.read(ref)).toEqual(new Uint8Array(PNG));
    expect(await store.read({ ...ref, media_type: "application/pdf" })).toBeNull();
  });

  test("a reference's name is the file's last segment, without control characters, bounded; a default otherwise", () => {
    expect(uploadName("../../etc/passwd", "image/png")).toBe("passwd");
    expect(uploadName("C:\\Users\\me\\shot.png", "image/png")).toBe("shot.png");
    expect(uploadName("a\nb\u0000c.png", "image/png")).toBe("abc.png");
    expect(uploadName("x".repeat(400), "image/png")).toHaveLength(255);
    expect(uploadName(undefined, "application/pdf")).toBe("attachment.pdf");
    expect(uploadName("  ", "image/jpeg")).toBe("attachment.jpg");
  });
});

describe("resolveUploads: a reference is bytes again at model-call time", () => {
  const ref = (o: Partial<UploadSource> = {}): UploadSource => ({ type: "upload", sha256: sha(PNG), media_type: "image/png", name: "p.png", size: PNG.length, ...o });

  test("an upload reference becomes the inline block it was; a message without one is returned as it is", async () => {
    const store = new UploadStore(root);
    const source = await store.put(PNG, { mediaType: "image/png", name: "p.png" });
    const plain: Message = { role: "assistant", content: [{ type: "text", text: "hi" }] };
    const messages: Message[] = [plain, { role: "user", content: [{ type: "image", source }, { type: "text", text: "what is this" }] }];
    const missed: string[] = [];
    const out = await resolveUploads(messages, store, (_s, why) => missed.push(why));
    expect(out[0]).toBe(plain);
    expect(out[1]!.content).toEqual([{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } }, { type: "text", text: "what is this" }]);
    expect(missed).toEqual([]);
    expect(messages[1]!.content).toEqual([{ type: "image", source }, { type: "text", text: "what is this" }]); // the history is untouched

    const untouched: Message[] = [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }] }];
    expect(await resolveUploads(untouched, store, () => {})).toBe(untouched);
  });

  test("a reference that cannot be read is a line naming it, reported as missing; with no store, as no_reader", async () => {
    const missed: string[] = [];
    const messages: Message[] = [{ role: "user", content: [{ type: "document", source: ref({ media_type: "application/pdf", name: "q3.pdf", size: 10 }) }] }];
    const out = await resolveUploads(messages, new UploadStore(root), (_s, why) => missed.push(why));
    expect(out[0]!.content).toEqual([{ type: "text", text: `[attachment "q3.pdf" (application/pdf, 10 bytes) is no longer in the workspace's uploads/, so it cannot be shown here]` }]);
    await resolveUploads(messages, undefined, (_s, why) => missed.push(why));
    expect(missed).toEqual(["missing", "no_reader"]);
  });

  test("an inline source never takes its name to a model", async () => {
    const out = await resolveUploads([{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA", name: "p.png" } }] }], undefined, () => {});
    expect(out[0]!.content).toEqual([{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]);
  });
});

describe("GatewayClient reads upload references at call time", () => {
  const SSE = [
    ["message_start", { type: "message_start", message: { id: "m", model: "x", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 0 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }],
    ["message_stop", { type: "message_stop" }],
  ]
    .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
    .join("");

  async function bodiesOf(client: GatewayClient, messages: Message[]): Promise<Array<{ messages: Array<{ content: unknown }> }>> {
    const bodies: Array<{ messages: Array<{ content: unknown }> }> = [];
    const original = globalThis.fetch;
    let first = true;
    globalThis.fetch = (async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      if (first) {
        first = false;
        return new Response("busy", { status: 503, headers: { "retry-after": "0" } });
      }
      return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    try {
      const gen = client.stream({ model: "x", messages, maxTokens: 10 });
      let r = await gen.next();
      while (!r.done) r = await gen.next();
    } finally {
      globalThis.fetch = original;
    }
    return bodies;
  }

  test("the request carries the file's bytes inline, on the first attempt and the retry alike", async () => {
    const store = new UploadStore(root);
    const source = await store.put(PNG, { mediaType: "image/png", name: "p.png" });
    const bodies = await bodiesOf(new GatewayClient({ baseUrl: "http://gw", apiKey: "k", uploads: store, sleep: async () => {} }), [{ role: "user", content: [{ type: "image", source }, { type: "text", text: "look" }] }]);
    expect(bodies).toHaveLength(2);
    for (const b of bodies) {
      const blocks = b.messages[0]!.content as Array<Record<string, unknown>>;
      expect(blocks[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } });
      expect(JSON.stringify(b)).not.toContain('"upload"');
    }
  });

  test("without a store a reference reaches the model as the line naming it, never as an upload source", async () => {
    const bodies = await bodiesOf(new GatewayClient({ baseUrl: "http://gw", apiKey: "k", sleep: async () => {} }), [{ role: "user", content: [{ type: "image", source: { type: "upload", sha256: "b".repeat(64), media_type: "image/png", name: "p.png", size: 3 } }] }]);
    const blocks = bodies[0]!.messages[0]!.content as Array<Record<string, unknown>>;
    expect(blocks[0]).toMatchObject({ type: "text" });
    expect(String(blocks[0]!.text)).toContain('"p.png"');
  });
});

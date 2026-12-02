import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { checkDownload, presignedUrl } from "./image-gateway-fixture";
import { displayEnvelopeSchema, type DisplayCaps, type ImageAskDetail, type Usage } from "@mlpal/harness-protocol";
import { gatewayImages, ImageGatewayError, validResolution, type ImageGateway, type ImageJob, type ImageRequest, type ImageResolution, type ImageResolveOutcome, type ImageResolveRequest, type ImageResult } from "../src/gateway/images";
import { createPolicy } from "../src/permission/engine";
import type { ModelInfo } from "../src/registry/models";
import { createGenerateImageTool, imageAskReason, type GenerateImageDeps } from "../src/tools/builtin/image";
import type { ToolResult } from "../src/tools";

/** GenerateImage against a scripted gateway: never a real call. */
type Vector = { name: string; hex: string };
const magic = JSON.parse(readFileSync(new URL("../../protocol/test/fixtures/display/media-magic.vectors.json", import.meta.url), "utf8")) as { vectors: Vector[] };
const head = (name: string) => Buffer.from(magic.vectors.find((v) => v.name === name)!.hex, "hex");
const PNG = head("png 1536x1024");
const DAY = "2026-11-28";
const now = () => new Date(`${DAY}T10:00:00Z`);

/** A scripted gateway: records every submit, answers from `script`, serves `files` by URL. */
class FakeGateway implements ImageGateway {
  submits: Array<{ req: ImageRequest; key: string }> = [];
  resolves: ImageResolveRequest[] = [];
  /** An older gateway answers the route with a 404 (`not_found`), as the real client reads it. */
  async resolve(req: ImageResolveRequest): Promise<ImageResolveOutcome> {
    this.resolves.push(req);
    const r = this.script.resolve ? this.script.resolve(req) : null;
    return r ? { outcome: "ok", status: 200, ms: 1, resolution: r } : { outcome: "not_found", status: 404, ms: 1 };
  }
  polls = 0;
  downloads: string[] = [];
  constructor(
    private readonly script: { submit?: (req: ImageRequest, key: string) => { job: ImageJob } | { result: ImageResult }; jobs?: ImageJob[]; files?: Record<string, Uint8Array | ImageGatewayError>; resolve?: (req: ImageResolveRequest) => ImageResolution | null } = {},
  ) {}
  async submit(req: ImageRequest, opts: { idempotencyKey: string }) {
    this.submits.push({ req, key: opts.idempotencyKey });
    return this.script.submit ? this.script.submit(req, opts.idempotencyKey) : { result: result(req.n) };
  }
  async job(_id: string) {
    const j = this.script.jobs?.[Math.min(this.polls, (this.script.jobs?.length ?? 1) - 1)];
    this.polls++;
    if (!j) throw new Error("no job scripted");
    return j;
  }
  async download(url: string) {
    checkDownload(url);
    this.downloads.push(url);
    const f = this.script.files?.[url] ?? PNG;
    if (f instanceof ImageGatewayError) throw f;
    return f;
  }
}
const result = (n = 1, cu = 0.04): ImageResult => ({
  data: Array.from({ length: n }, (_, i) => ({ url: presignedUrl("img", i), content_type: "image/png", size_bytes: PNG.length, ...(i === 0 ? { revised_prompt: "a red fox on fresh snow at dawn" } : {}) })),
  model: "mlpal",
  cost: { model_name: "gpt-image-2", provider: "openai", images_generated: n, compute_units: cu },
});
const IMAGE_MODEL: ModelInfo = { tag: "gpt-image-2", displayName: "GPT Image 2", provider: "openai", capabilities: { operation: "image_generation", streaming: false, tools: false, vision: false, pdf: false, audio: false }, contextLength: null, maxOutputTokens: null, deprecated: false, effortLevels: [] };

let root: string;
let spent: Usage[] = [];
beforeEach(() => {
  spent = [];
  root = mkdtempSync(join(tmpdir(), "genimg-"));
  mkdirSync(join(root, "uploads"), { recursive: true });
  writeFileSync(join(root, "uploads", "ref-a.png"), PNG);
  writeFileSync(join(root, "uploads", "ref-b.jpg"), head("jpeg 800x600, EXIF without GPS"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function tool(gw: ImageGateway, extra: Partial<GenerateImageDeps> = {}) {
  const t = createGenerateImageTool({ images: gw, models: () => [IMAGE_MODEL], now, sleep: async () => {}, ...extra });
  return (input: Record<string, unknown>, toolUseId = "toolu_01") => t.call(input as never, { cwd: root, roots: [root], toolUseId, spend: async (u) => void spent.push(u) });
}
const text = (r: ToolResult) => (typeof r.content === "string" ? r.content : "");
const code = (r: ToolResult) => (JSON.parse(text(r).split("\n")[0]!) as { error: string }).error;

describe("GenerateImage writes the result under media/<date>/ and shows it", () => {
  test("one image: the file, an engine-written image block, the cost on the step", async () => {
    const gw = new FakeGateway();
    const r = await tool(gw)({ prompt: "A red fox on snow", name: "Fox" });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toBe(`wrote media/${DAY}/fox-1.png (1536×1024, ${PNG.length} B); 0.04 CU`);
    const file = join(root, "media", DAY, "fox-1.png");
    expect(readFileSync(file).equals(PNG)).toBe(true);
    const env = r.meta!.display![0]!;
    expect(displayEnvelopeSchema.safeParse(env).success).toBe(true);
    expect(env).toMatchObject({
      level: "block", kind: "image", source: { by: "engine", tool_use_ids: ["toolu_01"] },
      spec: { media: { path: `media/${DAY}/fox-1.png`, mime: "image/png", sha256: createHash("sha256").update(PNG).digest("hex") }, width: 1536, height: 1024, alt: "a red fox on fresh snow at dawn", made_by: { kind: "generated", model: "gpt-image-2", prompt: "A red fox on snow", compute_units: 0.04 } },
    });
    expect(env.fallback.text).toContain("Cost: 0.04 CU.");
    expect(env.fallback.text).toContain(`media/${DAY}/fox-1.png`);
    expect(spent).toEqual([{ input_tokens: 0, output_tokens: 0, compute_units: 0.04 }]);
    expect(gw.submits[0]).toMatchObject({ key: "toolu_01", req: { prompt: "A red fox on snow", model: "mlpal", n: 1, size: "1024x1024", quality: "standard" } });
    // the temp file is gone
    expect(readdirSync(join(root, "media", DAY))).toEqual(["fox-1.png"]);
  });

  test("the job form: queued, running, then succeeded, polled with the tool-use id as the idempotency key", async () => {
    const gw = new FakeGateway({ submit: () => ({ job: { status: "queued", id: "job-1" } }), jobs: [{ status: "running", id: "job-1" }, { status: "succeeded", id: "job-1", result: result(1) }] });
    const r = await tool(gw)({ prompt: "fox" }, "toolu_77");
    expect(r.isError).toBeUndefined();
    expect([gw.submits.map((s) => s.key), gw.polls]).toEqual([["toolu_77"], 2]);
  });

  test("a retried call sends the same idempotency key (the gateway replays the job, so nothing is paid twice), and never overwrites", async () => {
    const gw = new FakeGateway();
    await tool(gw)({ prompt: "fox", name: "fox" }, "toolu_9");
    const original = readFileSync(join(root, "media", DAY, "fox-1.png"));
    const again = await tool(gw)({ prompt: "fox", name: "fox" }, "toolu_9");
    expect(gw.submits.map((s) => s.key)).toEqual(["toolu_9", "toolu_9"]);
    expect(text(again)).toContain(`media/${DAY}/fox-1-2.png`);
    expect(readFileSync(join(root, "media", DAY, "fox-1.png")).equals(original)).toBe(true);
  });

  test("four images make an image_set of four files", async () => {
    const r = await tool(new FakeGateway())({ prompt: "robot hero", n: 4 });
    expect(r.meta!.display![0]).toMatchObject({ kind: "image_set", spec: { images: [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }] } });
    expect(readdirSync(join(root, "media", DAY)).sort()).toEqual(["robot-hero-1.png", "robot-hero-2.png", "robot-hero-3.png", "robot-hero-4.png"]);
  });

  test("references from uploads/ go as base64 with their magic type; bad ones are refused before any call", async () => {
    const gw = new FakeGateway();
    expect((await tool(gw)({ prompt: "combine", references: ["uploads/ref-a.png", "uploads/ref-b.jpg"] })).isError).toBeUndefined();
    expect(gw.submits[0]!.req.reference_images).toEqual([{ base64: PNG.toString("base64"), mime_type: "image/png" }, { base64: head("jpeg 800x600, EXIF without GPS").toString("base64"), mime_type: "image/jpeg" }]);
    writeFileSync(join(root, "uploads", "anim.gif"), head("gif 320x200"));
    writeFileSync(join(root, "uploads", "big.png"), PNG);
    truncateSync(join(root, "uploads", "big.png"), 6 * 1024 * 1024);
    const outside = mkdtempSync(join(tmpdir(), "genimg-out-"));
    writeFileSync(join(outside, "x.png"), PNG);
    symlinkSync(join(outside, "x.png"), join(root, "uploads", "link.png"));
    const cases: Array<[string, string]> = [["../x.png", "PATH_OUTSIDE_WORKSPACE"], ["uploads/link.png", "PATH_OUTSIDE_WORKSPACE"], ["uploads/anim.gif", "MEDIA_TYPE_NOT_ALLOWED"], ["uploads/big.png", "MEDIA_TOO_LARGE"], ["uploads/none.png", "MEDIA_NOT_FOUND"]];
    const before = gw.submits.length;
    for (const [p, c] of cases) expect([p, code(await tool(gw)({ prompt: "x", references: [p] }))]).toEqual([p, c]);
    expect(gw.submits.length).toBe(before);
    rmSync(outside, { recursive: true, force: true });
  });
});

describe("GenerateImage states the size really made (the gateway's size fields: size{requested, applied, adjusted}, width, height)", () => {
  /** A PNG whose header says w×h: the signature and an IHDR chunk, enough for the probe's header read. */
  const pngOf = (w: number, h: number) => {
    const ihdr = Buffer.alloc(25);
    ihdr.writeUInt32BE(13, 0);
    ihdr.write("IHDR", 4, "ascii");
    ihdr.writeUInt32BE(w, 8);
    ihdr.writeUInt32BE(h, 12);
    ihdr.set([8, 6, 0, 0, 0], 16);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])]);
  };
  const withSize = (size: ImageResult["size"], px?: { width: number; height: number }): ImageResult => {
    const r = result(1);
    return { ...r, data: r.data.map((d) => ({ ...d, ...(px ?? {}) })), ...(size !== undefined ? { size, quality: { requested: "standard", applied: "medium", adjusted: false } } : {}) };
  };
  const run = (res: ImageResult, file: Buffer) => tool(new FakeGateway({ submit: () => ({ result: res }), files: { [presignedUrl("img", 0)]: file } }))({ prompt: "A red fox", name: "fox" });

  test("an adjusted size reads as the real pixels with the asked size beside them", async () => {
    const r = await run(withSize({ requested: "256x256", applied: "816x816", adjusted: true }, { width: 816, height: 816 }), pngOf(816, 816));
    expect(text(r)).toBe(`wrote media/${DAY}/fox-1.png (816×816, asked 256×256, ${pngOf(816, 816).length} B); 0.04 CU`);
  });

  test("a size the model took as asked reads as before, with no asked size", async () => {
    const r = await run(withSize({ requested: "1536x1024", applied: "1536x1024", adjusted: false }, { width: 1536, height: 1024 }), PNG);
    expect(text(r)).toBe(`wrote media/${DAY}/fox-1.png (1536×1024, ${PNG.length} B); 0.04 CU`);
  });

  test("an older gateway that sends none of the new fields reads exactly as today", async () => {
    const r = await run(result(1), PNG);
    expect(text(r)).toBe(`wrote media/${DAY}/fox-1.png (1536×1024, ${PNG.length} B); 0.04 CU`);
  });

  test("the saved file's pixels win when the gateway's width and height disagree with them", async () => {
    const r = await run(withSize({ requested: "256x256", applied: "816x816", adjusted: true }, { width: 816, height: 816 }), PNG);
    expect(text(r)).toBe(`wrote media/${DAY}/fox-1.png (1536×1024, asked 256×256, ${PNG.length} B); 0.04 CU`);
  });

  test("a preset or ratio the gateway adjusted is named as asked", async () => {
    const r = await run(withSize({ requested: "16:9", applied: "1536x1024", adjusted: true }, { width: 1536, height: 1024 }), PNG);
    expect(text(r)).toBe(`wrote media/${DAY}/fox-1.png (1536×1024, asked 16:9, ${PNG.length} B); 0.04 CU`);
  });
});

describe("the approval card resolves the request first (POST /v1/images/resolve), and the result says what differed", () => {
  const resolution = (o: Partial<ImageResolution>): ImageResolution => ({ resolved_model: "gpt-image-2.6-sunburst", size: { requested: "512x512", applied: "816x816", adjusted: true }, images: 1, width: 816, height: 816, ...o });
  const refine = async (gw: ImageGateway, input: Record<string, unknown>) => {
    const t = createGenerateImageTool({ images: gw, models: () => [IMAGE_MODEL], now, sleep: async () => {}, estimate: () => 0.01 });
    return t.resolveAskDetail!(input, t.askDetail!(input)!) as Promise<ImageAskDetail>;
  };

  test("an adjusted size: the model the router picks, the applied size, the pixels; the request carries no prompt or image bytes", async () => {
    const gw = new FakeGateway({ resolve: () => resolution({}) });
    const d = await refine(gw, { prompt: "a secret prompt", size: "512x512", references: ["uploads/ref-a.png"] });
    expect(d.resolved).toEqual({ model: "gpt-image-2.6-sunburst", appliedSize: "816x816", sizeAdjusted: true, width: 816, height: 816, images: 1 });
    expect(gw.resolves).toEqual([{ model: "mlpal", n: 1, size: "512x512", quality: "standard", reference_images: 1 }]);
    expect(JSON.stringify(gw.resolves)).not.toContain("secret");
  });

  test("as asked; Gemini's terms with no pixels; fewer images than asked", async () => {
    expect((await refine(new FakeGateway({ resolve: () => resolution({ size: { requested: "1024x1024", applied: "1024x1024", adjusted: false }, width: 1024, height: 1024 }) }), { prompt: "x" })).resolved).toMatchObject({ appliedSize: "1024x1024", sizeAdjusted: false });
    const gemini = await refine(new FakeGateway({ resolve: () => resolution({ resolved_model: "gemini-3.1-flash-image", size: { requested: "3:2", applied: "3:2 1K", adjusted: false }, width: null, height: null }) }), { prompt: "x", size: "3:2" });
    expect(gemini.resolved).toEqual({ model: "gemini-3.1-flash-image", appliedSize: "3:2 1K", sizeAdjusted: false, images: 1 });
    expect((await refine(new FakeGateway({ resolve: () => resolution({ images: 1 }) }), { prompt: "x", n: 4 })).resolved).toMatchObject({ images: 1 });
  });

  test("an older gateway's 404, a timeout, a 5xx, and a 403 the generation reports itself leave the card exactly as today", async () => {
    const answers: Record<string, () => Promise<Response>> = {
      "404": async () => new Response("not found", { status: 404 }),
      "503": async () => new Response(JSON.stringify({ error: { code: "model_not_priced" } }), { status: 503 }),
      "403": async () => new Response(JSON.stringify({ error: { code: "model_not_allowed" } }), { status: 403 }),
      timeout: () => new Promise<Response>(() => {}),
    };
    for (const [name, answer] of Object.entries(answers)) {
      const fake = ((_u: string, init?: RequestInit) => (name === "timeout" ? new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))) : answer())) as unknown as typeof fetch;
      const gw = gatewayImages({ baseUrl: "https://gw.test", authorization: () => "k", fetch: fake });
      const t = createGenerateImageTool({ images: gw, models: () => [IMAGE_MODEL], now, estimate: () => 0.01, resolveTimeoutMs: 50 });
      const base = t.askDetail!({ prompt: "x" })!;
      const started = Date.now();
      expect([name, await t.resolveAskDetail!({ prompt: "x" }, base)]).toEqual([name, base]);
      expect(Date.now() - started).toBeLessThan(1_000);
    }
  });

  test("the estimate follows the resolution: asked 2, resolved 1 is priced for 1; an unpriced resolved model has none; no resolution keeps today's", async () => {
    const prices = new Map([["gpt-image-2", { rateUnit: "per_image", inputCuRate: 0.04, outputCuRate: 0.04 }], ["gemini-3.1-flash-image", { rateUnit: "per_image", inputCuRate: 0.02, outputCuRate: 0.02 }]]);
    const models = () => [IMAGE_MODEL, { ...IMAGE_MODEL, tag: "gemini-3.1-flash-image" }];
    const make = (resolve: (() => ImageResolution | null) | undefined) => createGenerateImageTool({ images: new FakeGateway(resolve ? { resolve } : {}), models, prices: () => prices, now });
    const input = { prompt: "x", n: 2, model: "gpt-image-2" };
    // no resolution: today's estimate, for what was asked (2 × 0.04)
    const plain = make(undefined);
    const asked = plain.askDetail!(input) as ImageAskDetail;
    expect(asked.estimateCu).toBeCloseTo(0.08, 9);
    expect(((await plain.resolveAskDetail!(input, asked)) as ImageAskDetail).estimateCu).toBeCloseTo(0.08, 9);
    // resolved to one image of another priced model: priced for what will be made (1 × 0.02)
    const one = make(() => resolution({ resolved_model: "gemini-3.1-flash-image", size: { requested: "1024x1024", applied: "1:1 1K", adjusted: false }, images: 1, width: 1024, height: 1024 }));
    const d1 = (await one.resolveAskDetail!(input, one.askDetail!(input)!)) as ImageAskDetail;
    expect([d1.resolved?.images, d1.estimateCu]).toEqual([1, 0.02]);
    // resolved to a model the engine has no price for: no estimate on the card, never the asked one
    const unpriced = make(() => resolution({ resolved_model: "gpt-image-2.6-sunburst", images: 2 }));
    const d2 = (await unpriced.resolveAskDetail!(input, unpriced.askDetail!(input)!)) as ImageAskDetail;
    expect([d2.resolved?.model, "estimateCu" in d2]).toEqual(["gpt-image-2.6-sunburst", false]);
  });

  test("the reasons follow the refined card's estimate: a price drops no_estimate, the loss of one adds it and takes over_threshold with it", async () => {
    const prices = new Map([["gpt-image-2", { rateUnit: "per_image", inputCuRate: 0.04, outputCuRate: 0.04 }]]);
    const tokenPriced = { ...IMAGE_MODEL, tag: "gpt-image-2.6-sunburst" };
    // "mlpal" with one unpriced router model: the drafted card has no estimate, so it is asked for no_estimate
    const routed = createGenerateImageTool({ images: new FakeGateway({ resolve: () => resolution({ resolved_model: "gpt-image-2" }) }), models: () => [IMAGE_MODEL, tokenPriced], prices: () => prices, now });
    const drafted = routed.askDetail!({ prompt: "x" }) as ImageAskDetail;
    expect([drafted.estimateCu, drafted.reasons]).toEqual([undefined, ["no_estimate"]]);
    const priced = (await routed.resolveAskDetail!({ prompt: "x" }, drafted)) as ImageAskDetail;
    // the resolved price (0.04) is over the default 0.02 limit, so over_threshold replaces no_estimate (review 4)
    expect([priced.estimateCu, priced.reasons]).toEqual([0.04, ["over_threshold"]]);
    // a priced model the resolve routes to an unpriced one: the estimate goes, so over_threshold cannot be stated and
    // no_estimate takes its place; the call is still asked (its ask was decided from the request, before the card)
    const named = createGenerateImageTool({ images: new FakeGateway({ resolve: () => resolution({ resolved_model: "gpt-image-2.6-sunburst" }) }), models: () => [IMAGE_MODEL, tokenPriced], prices: () => prices, now, askOverCu: 0.01 });
    const before = named.askDetail!({ prompt: "x", model: "gpt-image-2" }) as ImageAskDetail;
    expect([before.estimateCu, before.reasons]).toEqual([0.04, ["over_threshold"]]);
    const after = (await named.resolveAskDetail!({ prompt: "x", model: "gpt-image-2" }, before)) as ImageAskDetail;
    expect(["estimateCu" in after, after.reasons]).toEqual([false, ["no_estimate"]]);
    expect(named.alwaysAsk!({ prompt: "x", model: "gpt-image-2" })).not.toBeNull();
  });

  test("one 'image resolve' event per request, for every outcome, with fixed fields and nothing from the request", async () => {
    const ok = { resolved_model: "gpt-image-2", size: { requested: "512x512", applied: "816x816", adjusted: true }, images: 1, width: 816, height: 816 };
    const answers: Array<[string, (signal?: AbortSignal | null) => Promise<Response>, { status?: number; size_adjusted: boolean }]> = [
      ["ok", async () => Response.json(ok), { status: 200, size_adjusted: true }],
      ["not_found", async () => new Response("no", { status: 404 }), { status: 404, size_adjusted: false }],
      ["refused", async () => new Response("{}", { status: 403 }), { status: 403, size_adjusted: false }],
      ["refused", async () => new Response("{}", { status: 400 }), { status: 400, size_adjusted: false }],
      ["error", async () => new Response("{}", { status: 503 }), { status: 503, size_adjusted: false }],
      ["error", async () => Response.json({ ...ok, images: 0 }), { status: 200, size_adjusted: false }],
      ["error", async () => Promise.reject(new Error("connection reset")), { size_adjusted: false }],
      ["timeout", (signal) => new Promise<Response>((_r, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))), { size_adjusted: false }],
    ];
    for (const [outcome, answer, expected] of answers) {
      const events: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
      const counted: string[] = [];
      const logger = { child: () => logger, log() {}, debug() {}, warn() {}, error() {}, info: (msg: string, fields?: Record<string, unknown>) => void events.push({ msg, ...(fields ? { fields } : {}) }) } as never;
      const metrics = { increment: (name: string, _v?: number, tags?: Record<string, string>) => void counted.push(`${name}:${tags?.outcome}`), histogram() {} };
      const fake = ((_u: string, init?: RequestInit) => answer(init?.signal)) as unknown as typeof fetch;
      const t = createGenerateImageTool({ images: gatewayImages({ baseUrl: "https://gw.test", authorization: () => "key-SECRET", fetch: fake }), models: () => [IMAGE_MODEL], now, estimate: () => 0.01, resolveTimeoutMs: 50, logger, metrics });
      const input = { prompt: "a secret prompt", size: "512x512", references: ["uploads/ref-a.png"] };
      await t.resolveAskDetail!(input, t.askDetail!(input)!);
      expect(events.length).toBe(1);
      const e = events[0]!;
      expect([e.msg, e.fields?.outcome, e.fields?.status, e.fields?.size_adjusted, e.fields?.routed, typeof e.fields?.ms]).toEqual(["image resolve", outcome, expected.status, expected.size_adjusted, true, "number"]);
      expect(Object.keys(e.fields!).sort()).toEqual(["ms", "outcome", "routed", "size_adjusted", ...(expected.status !== undefined ? ["status"] : [])].sort());
      expect(JSON.stringify(e)).not.toMatch(/secret|SECRET|512x512|816x816|mlpal|gpt-image|uploads|ref-a/i);
      expect(counted).toEqual([`image.resolve:${outcome}`]);
    }
  });

  test("a stopped turn logs 'stopped'; no request, no event (a re-save, or a gateway without the route)", async () => {
    const events: unknown[] = [];
    const logger = { child: () => logger, log() {}, debug() {}, warn() {}, error() {}, info: (_m: string, f?: unknown) => void events.push(f) } as never;
    const hang = ((_u: string, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    const t = createGenerateImageTool({ images: gatewayImages({ baseUrl: "https://gw.test", authorization: () => "k", fetch: hang }), models: () => [IMAGE_MODEL], now, estimate: () => 0.01, resolveTimeoutMs: 10_000, logger });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    await t.resolveAskDetail!({ prompt: "x" }, t.askDetail!({ prompt: "x" })!, stop.signal);
    expect((events[0] as { outcome: string }).outcome).toBe("stopped");
    events.length = 0;
    await t.resolveAskDetail!({ job: "job-1" }, t.askDetail!({ prompt: "x" })!);
    const { resolve: _r, ...noRoute } = new FakeGateway();
    const bare = createGenerateImageTool({ images: noRoute as unknown as ImageGateway, models: () => [IMAGE_MODEL], now, estimate: () => 0.01, logger });
    await bare.resolveAskDetail!({ prompt: "x" }, bare.askDetail!({ prompt: "x" })!);
    expect(events).toEqual([]);
  });

  test("over_threshold follows the price the card shows: a resolved price over the limit adds it, one under removes it", async () => {
    const prices = new Map([["gpt-image-2", { rateUnit: "per_image", inputCuRate: 0.01, outputCuRate: 0.01 }], ["gemini-3-pro-image", { rateUnit: "per_image", inputCuRate: 0.05, outputCuRate: 0.05 }]]);
    const models = () => [IMAGE_MODEL, { ...IMAGE_MODEL, tag: "gemini-3-pro-image" }];
    const make = (to: string) => createGenerateImageTool({ images: new FakeGateway({ resolve: () => resolution({ resolved_model: to }) }), models, prices: () => prices, now });
    // asked a cheap model (0.01, under 0.02); the gateway will use a dear one (0.05): over_threshold joins
    const up = make("gemini-3-pro-image");
    const cheap = up.askDetail!({ prompt: "x", model: "gpt-image-2" }) as ImageAskDetail;
    expect(cheap.reasons).toEqual([]);
    expect(((await up.resolveAskDetail!({ prompt: "x", model: "gpt-image-2" }, cheap)) as ImageAskDetail).reasons).toEqual(["over_threshold"]);
    // asked a dear one with hd; the gateway will use the cheap one: over_threshold goes, hd stays
    const down = make("gpt-image-2");
    const dear = down.askDetail!({ prompt: "x", model: "gemini-3-pro-image", quality: "hd" }) as ImageAskDetail;
    expect(dear.reasons).toEqual(["over_threshold"]);
    expect(((await down.resolveAskDetail!({ prompt: "x", model: "gemini-3-pro-image", quality: "hd" }, dear)) as ImageAskDetail).reasons).toEqual([]);
  });

  test("a logger or metrics sink that throws loses only its line: the resolution is still on the card", async () => {
    const boom = () => {
      throw new Error("sink down");
    };
    const logger = { child: () => logger, log: boom, debug: boom, warn: boom, error: boom, info: boom } as never;
    const metrics = { increment: boom, histogram: boom };
    const fake = (async () => Response.json({ resolved_model: "gpt-image-2", size: { requested: "512x512", applied: "816x816", adjusted: true }, images: 1, width: 816, height: 816 })) as unknown as typeof fetch;
    const t = createGenerateImageTool({ images: gatewayImages({ baseUrl: "https://gw.test", authorization: () => "k", fetch: fake }), models: () => [IMAGE_MODEL], now, estimate: () => 0.01, logger, metrics });
    const d = (await t.resolveAskDetail!({ prompt: "x", size: "512x512" }, t.askDetail!({ prompt: "x", size: "512x512" })!)) as ImageAskDetail;
    expect(d.resolved).toEqual({ model: "gpt-image-2", appliedSize: "816x816", sizeAdjusted: true, width: 816, height: 816, images: 1 });
  });

  test("the real client sends exactly model, n, size, quality and a count: no prompt, bytes or paths, edits included", async () => {
    const calls: Array<{ url: string; method?: string; body: Record<string, unknown> }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) });
      return Response.json({ resolved_model: "gpt-image-2", size: { requested: "1024x1024", applied: "1024x1024", adjusted: false }, images: 1, width: 1024, height: 1024 });
    }) as unknown as typeof fetch;
    const gw = gatewayImages({ baseUrl: "https://gw.test/", authorization: () => "k", fetch: fake });
    const input = { prompt: "a secret prompt", references: ["uploads/ref-a.png", "uploads/ref-b.jpg"], n: 2, quality: "hd", size: "1024x1024" };
    const t = createGenerateImageTool({ images: gw, models: () => [IMAGE_MODEL], now, estimate: () => 0.01 });
    await t.resolveAskDetail!(input, t.askDetail!(input)!);
    expect(calls.map((c) => [c.url, c.method])).toEqual([["https://gw.test/v1/images/resolve", "POST"]]);
    expect(Object.keys(calls[0]!.body).sort()).toEqual(["model", "n", "quality", "reference_images", "size"]);
    expect(calls[0]!.body).toEqual({ model: "mlpal", n: 2, size: "1024x1024", quality: "hd", reference_images: 2 });
    expect(JSON.stringify(calls[0]!.body)).not.toMatch(/secret|uploads|ref-a|base64/);
  });

  test("a malformed 200 is no resolve; an applied size of null keeps what is known and the size as asked", async () => {
    const base = { resolved_model: "gpt-image-2", size: { requested: "512x512", applied: "816x816", adjusted: true }, images: 1, width: 816, height: 816 };
    const bad: Array<[string, unknown]> = [
      ["null body", null],
      ["no size", { ...base, size: undefined }],
      ["size null", { ...base, size: null }],
      ["empty model", { ...base, resolved_model: "" }],
      ["images 0", { ...base, images: 0 }],
      ["images over n", { ...base, images: 3 }],
      ["images 1.5", { ...base, images: 1.5 }],
      ["width 0", { ...base, width: 0 }],
      ["width -5", { ...base, width: -5 }],
      ["width a string", { ...base, width: "816" }],
      ["width without height", { ...base, height: null }],
    ];
    for (const [name, body] of bad) expect([name, validResolution(body, 2)]).toEqual([name, null]);
    expect(validResolution(base, 2)).not.toBeNull();
    // applied null through the tool: the model and image count stand, the size is as asked and not adjusted
    const gw = new FakeGateway({ resolve: () => ({ ...base, size: { requested: "512x512", applied: null, adjusted: true } }) });
    const t = createGenerateImageTool({ images: gw, models: () => [IMAGE_MODEL], now, estimate: () => 0.01 });
    const d = (await t.resolveAskDetail!({ prompt: "x", size: "512x512" }, t.askDetail!({ prompt: "x", size: "512x512" })!)) as ImageAskDetail;
    expect(d.resolved).toEqual({ model: "gpt-image-2", appliedSize: "512x512", sizeAdjusted: false, width: 816, height: 816, images: 1 });
  });

  test("a stopped turn does not wait for the resolve", async () => {
    const fake = ((_u: string, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    const gw = gatewayImages({ baseUrl: "https://gw.test", authorization: () => "k", fetch: fake });
    const t = createGenerateImageTool({ images: gw, models: () => [IMAGE_MODEL], now, estimate: () => 0.01, resolveTimeoutMs: 10_000 });
    const stop = new AbortController();
    const base = t.askDetail!({ prompt: "x" })!;
    const started = Date.now();
    setTimeout(() => stop.abort(), 30);
    expect(await t.resolveAskDetail!({ prompt: "x" }, base, stop.signal)).toEqual(base);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("the render differs from the card: the result says so plainly; when it agrees, nothing is added", async () => {
    const shown = { ...createGenerateImageTool({ images: new FakeGateway(), models: () => [IMAGE_MODEL], now, estimate: () => 0.01 }).askDetail!({ prompt: "x" })!, resolved: { model: "gpt-image-2.6-sunburst", appliedSize: "816x816", sizeAdjusted: true, width: 816, height: 816, images: 1 } } as ImageAskDetail;
    const res = { ...result(1), routing: { requested_model: "mlpal", resolved_model: "gpt-image-2" } };
    const t = createGenerateImageTool({ images: new FakeGateway({ submit: () => ({ result: res }) }), models: () => [IMAGE_MODEL], now, sleep: async () => {} });
    const r = await t.call({ prompt: "A red fox", name: "fox" } as never, { cwd: root, roots: [root], toolUseId: "toolu_card", askDetail: shown });
    expect(text(r)).toBe(`wrote media/${DAY}/fox-1.png (1536×1024, ${PNG.length} B); 0.04 CU; not as the card said: gpt-image-2, not gpt-image-2.6-sunburst; 1536×1024, not 816×816`);
    const agrees = { ...shown, resolved: { ...shown.resolved!, model: "gpt-image-2", width: 1536, height: 1024 } } as ImageAskDetail;
    const same = await t.call({ prompt: "A red fox", name: "fox2" } as never, { cwd: root, roots: [root], toolUseId: "toolu_card2", askDetail: agrees });
    expect(text(same)).toBe(`wrote media/${DAY}/fox2-1.png (1536×1024, ${PNG.length} B); 0.04 CU`);
  });

  test("a 502 image_not_returned reads as the model declining with no charge, and is not tried again", async () => {
    const gw = new FakeGateway({ submit: () => { throw new ImageGatewayError(502, "You were not charged.", "image_not_returned"); } });
    const r = await tool(gw)({ prompt: "x" });
    expect([code(r), text(r).includes("nothing was charged"), text(r).includes("do not try again on your own"), gw.submits.length, spent.length]).toEqual(["IMAGE_REFUSED", true, true, 1, 0]);
    const job = new FakeGateway({ submit: () => ({ job: { status: "queued", id: "j" } }), jobs: [{ status: "failed", id: "j", error: { code: "image_not_returned", message: "You were not charged." } }] });
    expect(code(await tool(job)({ prompt: "x" }))).toBe("IMAGE_REFUSED");
  });

  test("an older gateway's 200 with no image keeps today's handling (paid and not saved)", async () => {
    const r = await tool(new FakeGateway({ submit: () => ({ result: { ...result(1), data: [] } }) }))({ prompt: "x" });
    expect([code(r), text(r).includes("the gateway returned no image")]).toEqual(["IMAGE_NOT_SAVED", true]);
  });
});

describe("GenerateImage's typed errors", () => {
  const failing = (e: ImageGatewayError) => new FakeGateway({ submit: () => { throw e; } });
  test("403, 402, 429 and 409 from the gateway", async () => {
    expect(code(await tool(failing(new ImageGatewayError(403, "needs images")))({ prompt: "x" }))).toBe("IMAGE_NOT_PERMITTED");
    expect(code(await tool(failing(new ImageGatewayError(402, "wallet empty", "wallet_empty")))({ prompt: "x" }))).toBe("IMAGE_BUDGET");
    expect(code(await tool(failing(new ImageGatewayError(429, "cap", "budget_exceeded")))({ prompt: "x" }))).toBe("IMAGE_BUDGET");
    expect(code(await tool(failing(new ImageGatewayError(409, "different body")))({ prompt: "x" }))).toBe("IMAGE_FAILED");
  });

  test("a provider's refusal is IMAGE_REFUSED with its words; a lost worker is IMAGE_FAILED, nothing billed", async () => {
    const job = (error: { code: string; message: string }) => new FakeGateway({ submit: () => ({ job: { status: "queued", id: "j" } }), jobs: [{ status: "failed", id: "j", error }] });
    const refused = await tool(job({ code: "provider_error", message: "Your request was rejected by the safety system" }))({ prompt: "x" });
    expect(code(refused)).toBe("IMAGE_REFUSED");
    expect(text(refused)).toContain("rejected by the safety system");
    expect(text(refused)).toContain("do not retry the same prompt");
    expect(code(await tool(job({ code: "worker_lost", message: "lost" }))({ prompt: "x" }))).toBe("IMAGE_FAILED");
  });

  test("a render that outlasts the limit is IMAGE_TIMEOUT", async () => {
    let t = now().getTime();
    const gw = new FakeGateway({ submit: () => ({ job: { status: "queued", id: "j" } }), jobs: [{ status: "running", id: "j" }] });
    const r = await tool(gw, { now: () => new Date((t += 60_000)), timeoutMs: 600_000 })({ prompt: "x" });
    expect(code(r)).toBe("IMAGE_TIMEOUT");
  });

  test("an expired link, and a result that is not an image, write nothing: paid and not saved, the spend recorded", async () => {
    const expired = new FakeGateway({ files: { [presignedUrl("img", 0)]: new ImageGatewayError(403, "expired") } });
    expect(code(await tool(expired)({ prompt: "x" }))).toBe("IMAGE_NOT_SAVED");
    const html = new FakeGateway({ files: { [presignedUrl("img", 0)]: head("html") } });
    expect(code(await tool(html)({ prompt: "x" }))).toBe("IMAGE_NOT_SAVED");
    expect(spent.map((u) => u.compute_units)).toEqual([0.04, 0.04]);
    expect(existsSync(join(root, "media", DAY)) ? readdirSync(join(root, "media", DAY)).filter((f) => !f.startsWith(".")) : []).toEqual([]);
  });

  test("a model that is not an image model is refused before any call", async () => {
    const gw = new FakeGateway();
    expect(code(await tool(gw)({ prompt: "x", model: "claude-sonnet-5" }))).toBe("IMAGE_FAILED");
    expect(gw.submits).toEqual([]);
  });
});

describe("GenerateImage asks the person when it costs more", () => {
  test("only cost asks: an estimate over the threshold or none; several images or hd under it are the mode's", () => {
    const estimate = ({ n, quality }: { n: number; quality: string }) => n * (quality === "hd" ? 0.015 : 0.01);
    expect(imageAskReason({ prompt: "x" }, { estimate })).toBeNull();
    expect(imageAskReason({ prompt: "x", n: 2 }, { estimate })).toBeNull();
    expect(imageAskReason({ prompt: "x", quality: "hd" }, { estimate })).toBeNull();
    expect(imageAskReason({ prompt: "x", n: 4 }, { estimate })).toMatch(/over 0.02/);
    expect(imageAskReason({ prompt: "x" }, { estimate: () => null })).toMatch(/known only after the render/);
    expect(imageAskReason({ prompt: "x" }, { estimate: () => 0.06 })).toMatch(/over 0.02/);
    expect(imageAskReason({ prompt: "x" }, { estimate: () => 0.06, askOverCu: 0.1 })).toBeNull();
  });

  test("the permission engine asks in every mode but recon, whatever allow rules say", () => {
    const req = { toolName: "GenerateImage", input: { prompt: "x", n: 4 }, readOnly: false, isEdit: true, principal: { type: "human" as const }, alwaysAsk: "GenerateImage: 4 images" };
    for (const mode of ["autopilot", "cruise", "manual"] as const) expect([mode, (createPolicy({ mode, allow: ["GenerateImage"] })(req) as { behavior: string }).behavior]).toEqual([mode, "ask"]);
    expect((createPolicy({ mode: "recon" })(req) as { behavior: string }).behavior).toBe("deny");
  });
});

describe("the gateway's images API over HTTP", () => {
  test("submit sends wait false, the idempotency key and the credential; a download sends no credential and is capped", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/v1/images/generations")) return new Response(JSON.stringify({ id: "job-1", status: "queued", created_at: "t" }), { status: 202 });
      if (url.includes("/v1/images/jobs/")) return new Response(JSON.stringify({ id: "job-1", status: "failed", error: { code: "provider_error", message: "no" } }), { status: 200 });
      return new Response(new Uint8Array(2048), { status: 200 });
    }) as unknown as typeof fetch;
    const gw = gatewayImages({ baseUrl: "https://gw.test/", authorization: () => "Bearer k", fetch: fake, assetPrefixes: ["https://gw.test/assets/"] });
    const s = await gw.submit({ prompt: "p", model: "mlpal", n: 1, size: "1024x1024", quality: "standard" }, { idempotencyKey: "toolu_1" });
    expect(s).toEqual({ job: { id: "job-1", status: "queued", created_at: "t" } as never });
    const body = JSON.parse(String(calls[0]!.init!.body)) as Record<string, unknown>;
    expect([body.wait, body.idempotency_key, (calls[0]!.init!.headers as Record<string, string>).authorization]).toEqual([false, "toolu_1", "Bearer k"]);
    expect((await gw.job("job-1")).status).toBe("failed");
    await gw.download("https://gw.test/assets/a.png", { maxBytes: 4096, timeoutMs: 1000 });
    expect(calls.at(-1)!.init?.headers).toBeUndefined();
    await expect(gw.download("https://gw.test/assets/a.png", { maxBytes: 1000, timeoutMs: 1000 })).rejects.toThrow(/over 1000 bytes/);
  });

  test("a gateway error carries its status and code", async () => {
    const fake = (async () => new Response(JSON.stringify({ error: { message: "wallet is empty", code: "wallet_empty" } }), { status: 402 })) as unknown as typeof fetch;
    const gw = gatewayImages({ baseUrl: "https://gw.test", authorization: () => "Bearer k", fetch: fake });
    await expect(gw.submit({ prompt: "p", model: "mlpal", n: 1, size: "1024x1024", quality: "standard" }, { idempotencyKey: "k" })).rejects.toMatchObject({ status: 402, code: "wallet_empty" });
  });
});

describe("in the engine: the block reaches only a client that draws images, and the cost reaches the turn", () => {
  const { AgentSession } = require("../src/loop/agent") as typeof import("../src/loop/agent");
  const { LocalStore } = require("../src/store/local") as typeof import("../src/store/local");
  const { defaultRegistry } = require("../src/tools") as typeof import("../src/tools");
  const { GatewayError } = require("../src/gateway/client") as typeof import("../src/gateway/client");
  type MR = import("../src/gateway/client").ModelResult;
  const scripted = (results: MR[]) => {
    let i = 0;
    return {
      async *stream(): AsyncGenerator<never, MR, void> {
        const r = results[i++];
        if (!r) throw new GatewayError("script exhausted", 500);
        return r;
      },
    };
  };
  const use: MR = { model: "test", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_g1", name: "GenerateImage", input: { prompt: "a fox" } }] }, usage: { input_tokens: 10, output_tokens: 5 }, stopReason: "tool_use" };
  const done: MR = { model: "test", message: { role: "assistant", content: [{ type: "text", text: "Here it is." }] }, usage: { input_tokens: 10, output_tokens: 5 }, stopReason: "end_turn" };
  const caps = (kinds: string[]): DisplayCaps => ({ v: 1, client: "web", levels: ["text", "block"], catalogs: ["harness.v1/1"], kinds, media: { formats: ["image/png"] }, viewport: "desktop", theme: "light", locale: "en-US", timeZone: "UTC" });
  async function run(kinds: string[] | null) {
    const tools = defaultRegistry().withTools([createGenerateImageTool({ images: new FakeGateway(), models: () => [], estimate: () => 0.01, now, sleep: async () => {} }) as never]);
    const s = new AgentSession({ agentId: "a", sessionId: `s-${kinds?.length ?? 0}`, workspace: "w", cwd: root, model: "test", systemPrompt: "t", tools, store: new LocalStore(join(root, ".store")), model_client: scripted([use, done]), canUseTool: createPolicy({ mode: "autopilot" }), ...(kinds ? { display: caps(kinds) } : {}) });
    const events: Array<Record<string, unknown>> = [];
    for await (const e of s.run({ text: "make a fox" })) events.push(e as never);
    return events;
  }
  test("a client that names image gets the block; one that does not, and one with no display, get the text", async () => {
    const tr = (es: Array<Record<string, unknown>>) => es.find((e) => e.type === "tool_result") as { display?: unknown[]; content: string };
    expect(tr(await run(["chart", "image", "image_set"])).display?.length).toBe(1);
    expect(tr(await run(["chart"])).display).toBeUndefined();
    const none = tr(await run(null));
    expect([none.display, none.content.includes(`media/${DAY}/a-fox-`)]).toEqual([undefined, true]);
  });
  test("the image's compute units are in the turn's usage", async () => {
    const r = (await run(null)).find((e) => e.type === "result") as { usage: { compute_units?: number } };
    expect(r.usage.compute_units).toBeCloseTo(0.04, 6);
  });
});

describe("an image made from others names them (made_by.from), so a client can show the versions together", () => {
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  const JPEG = head("jpeg 800x600, EXIF without GPS");
  const specOf = (r: ToolResult) => (r.meta!.display![0] as { spec: unknown }).spec;

  test("an edit names each reference as the engine read it: path, type, size, hash and sides", async () => {
    const r = await tool(new FakeGateway())({ prompt: "warmer light", references: ["uploads/ref-a.png", "uploads/ref-b.jpg"] });
    const env = r.meta!.display![0]!;
    expect(displayEnvelopeSchema.safeParse(env).success).toBe(true);
    expect((specOf(r) as { made_by: { from: unknown } }).made_by.from).toEqual([
      { media: { path: "uploads/ref-a.png", mime: "image/png", bytes: PNG.length, sha256: sha(PNG) }, width: 1536, height: 1024 },
      { media: { path: "uploads/ref-b.jpg", mime: "image/jpeg", bytes: JPEG.length, sha256: sha(JPEG) }, width: 800, height: 600 },
    ]);
  });

  test("a set made from one reference names it once, at the set's level", async () => {
    const r = await tool(new FakeGateway())({ prompt: "four takes", n: 2, references: ["uploads/ref-a.png"] });
    const spec = specOf(r) as { images: Array<Record<string, unknown>>; made_by: { from: Array<{ media: { path: string } }> } };
    expect(spec.made_by.from.map((f) => f.media.path)).toEqual(["uploads/ref-a.png"]);
    expect(spec.images.every((i) => !("made_by" in i))).toBe(true);
  });

  test("an image made from a prompt alone names nothing", async () => {
    const r = await tool(new FakeGateway())({ prompt: "a red fox" });
    expect("from" in (specOf(r) as { made_by: object }).made_by).toBe(false);
  });

  test("saved again from its job, it names the references its journal recorded, but not one that changed since", async () => {
    const gw = new FakeGateway({ jobs: [{ status: "succeeded", id: "job-1", result: result(1) }] });
    const t = createGenerateImageTool({ images: gw, models: () => [IMAGE_MODEL], now, sleep: async () => {} });
    const entries = [
      { toolUseId: "toolu_a", data: { phase: "asked", prompt: "warmer", references: [{ path: "uploads/ref-a.png", sha256: sha(PNG) }, { path: "uploads/ref-b.jpg", sha256: "0".repeat(64) }] } },
      { toolUseId: "toolu_a", data: { phase: "job", jobId: "job-1" } },
    ];
    const r = await t.call({ job: "job-1" } as never, { cwd: root, roots: [root], toolUseId: "toolu_b", journal: { append: async () => {}, read: async () => entries as never } });
    expect(r.isError).toBeUndefined();
    const from = (specOf(r) as { made_by: { from: Array<{ media: { path: string } }> } }).made_by.from;
    expect(from.map((f) => f.media.path)).toEqual(["uploads/ref-a.png"]);
  });
});

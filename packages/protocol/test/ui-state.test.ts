import { describe, expect, test } from "bun:test";
import { checkHomeOverlay, checkSessionCanvas, displayEnvelopeSchema, type HomeOverlay, liveEditFault, PERSONALISE_DEFAULT, showInputSchema, UI_STATE_LIMITS } from "../src/index";

/** W3-C: the person's and the session's layers (ui-state.ts) and "this block replaces that one" (display/replace.ts). */

const kpis = (over: Record<string, unknown> = {}) => ({
  v: 1,
  block_id: "fig-2",
  revision: 2,
  op: "snapshot",
  level: "block",
  kind: "kpis",
  catalog: "harness.v1/1",
  spec: { tiles: [{ id: "risk", label: "Revenue at risk", value: 412000, format: "currency", unit: "USD" }] },
  fallback: { text: "Revenue at risk is $412,000 over the next 8 weeks." },
  source: { by: "model" },
  status: "ok",
  ...over,
});

const overlay = (over: Partial<HomeOverlay> = {}): HomeOverlay =>
  ({
    v: 1,
    hop: "supply-planner",
    based_on: "supply-planner@1.4.0",
    order: [],
    hidden: [],
    kept: [],
    ...over,
  }) as HomeOverlay;

const kept = (id = "k-ab12", over: Record<string, unknown> = {}) => ({ id, title: "Revenue at risk", display: kpis(), from: { session_id: "s_41", block_id: "fig-2", revision: 2 }, kept_at: "2026-12-04T09:22:00Z", ...over });
const AUTHOR = ["tiles", "queue", "map"];
const rules = (p = PERSONALISE_DEFAULT as Parameters<typeof checkHomeOverlay>[1]["personalise"]) => ({ personalise: p, authorBlocks: AUTHOR });

describe("checkSessionCanvas", () => {
  const canvas = { v: 1, focus: "canvas", thread: "hidden", origin: "home", board: { title: "Columbus shortage board", kept_at: "2026-12-04T09:19:00Z" }, pins: { "fig-2": { block_id: "fig-2", revision: 1, while_latest: 2 } }, seen: { "fig-2": 2 }, hidden: ["opts"] };

  test("a whole canvas is accepted as it is", () => {
    expect(checkSessionCanvas(canvas)).toEqual({ ok: true, value: canvas as never });
  });

  test("refused: an unknown field, a bad focus, a pin to revision 0, a control character in a board title", () => {
    for (const bad of [{ ...canvas, zoom: 2 }, { ...canvas, focus: "wide" }, { ...canvas, pins: { "fig-2": { block_id: "fig-2", revision: 0, while_latest: 1 } } }, { ...canvas, board: { title: "a‮b", kept_at: "2026-12-04T09:19:00Z" } }])
      expect(checkSessionCanvas(bad)).toMatchObject({ ok: false, code: "ui_state_invalid" });
  });

  test("bounded: bytes and entries", () => {
    const seen = Object.fromEntries(Array.from({ length: UI_STATE_LIMITS.canvasEntries + 1 }, (_, i) => [`b-${i}`, 1]));
    expect(checkSessionCanvas({ ...canvas, seen })).toMatchObject({ ok: false, code: "ui_state_too_large" });
    const huge = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`block-number-${i}`, i]));
    expect(checkSessionCanvas({ ...canvas, seen: huge })).toMatchObject({ ok: false, code: "ui_state_too_large", message: expect.stringContaining("bytes") });
  });
});

describe("checkHomeOverlay", () => {
  test("an overlay with a kept block, an order and a hidden block is accepted; its display is read as an envelope", () => {
    const r = checkHomeOverlay(overlay({ order: ["k-ab12", "queue", "tiles"], hidden: ["map"], kept: [kept() as never] }), rules());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.kept[0]!.display.block_id).toBe("fig-2");
  });

  test("an order or hidden id the home no longer has is not a fault (the author's home changed under it)", () => {
    expect(checkHomeOverlay(overlay({ order: ["gone", "tiles"], hidden: ["gone-too"] }), rules()).ok).toBe(true);
  });

  test("personalise false refuses any overlay", () => {
    expect(checkHomeOverlay(overlay(), rules(false))).toMatchObject({ ok: false, code: "personalisation_off" });
  });

  test("locked_by_author: hiding a locked block, moving one, or a change allow does not list", () => {
    const lockQueue = { allow: ["keep", "hide", "order"] as const, lock: ["queue"] };
    expect(checkHomeOverlay(overlay({ hidden: ["queue"] }), rules({ ...lockQueue, allow: [...lockQueue.allow] }))).toMatchObject({ ok: false, code: "locked_by_author" });
    expect(checkHomeOverlay(overlay({ order: ["queue", "tiles"] }), rules({ ...lockQueue, allow: [...lockQueue.allow] }))).toMatchObject({ ok: false, code: "locked_by_author" });
    // the locked block keeps its place among the author's blocks (the second); others swap around it, kept blocks go anywhere
    expect(checkHomeOverlay(overlay({ order: ["map", "k-ab12", "queue", "tiles"], kept: [kept() as never] }), rules({ allow: ["keep", "order"], lock: ["queue"] })).ok).toBe(true);
    expect(checkHomeOverlay(overlay({ order: ["tiles", "k-ab12", "queue", "map"], kept: [kept() as never] }), rules({ allow: ["keep", "order"], lock: ["queue"] })).ok).toBe(true);
    expect(checkHomeOverlay(overlay({ kept: [kept() as never] }), rules({ allow: ["hide"], lock: [] }))).toMatchObject({ ok: false, code: "locked_by_author" });
    expect(checkHomeOverlay(overlay({ hidden: ["map"] }), rules({ allow: ["keep"], lock: [] }))).toMatchObject({ ok: false, code: "locked_by_author" });
    expect(checkHomeOverlay(overlay({ order: ["map"] }), rules({ allow: ["keep"], lock: [] }))).toMatchObject({ ok: false, code: "locked_by_author" });
  });

  test("ui_state_invalid: a kept id twice, a kept id that is an author's, a display that is not an envelope, a bad kept id", () => {
    expect(checkHomeOverlay(overlay({ kept: [kept() as never, kept() as never] }), rules())).toMatchObject({ ok: false, code: "ui_state_invalid" });
    expect(checkHomeOverlay(overlay({ kept: [kept("k-ab12", { display: { not: "a block" } }) as never] }), rules())).toMatchObject({ ok: false, code: "ui_state_invalid", message: expect.stringContaining("kept.0.display") });
    expect(checkHomeOverlay(overlay({ kept: [kept("tiles") as never] }), rules())).toMatchObject({ ok: false, code: "ui_state_invalid" });
    expect(checkHomeOverlay(overlay({ kept: [kept("k-ab12") as never] }), { personalise: PERSONALISE_DEFAULT, authorBlocks: ["k-ab12"] })).toMatchObject({ ok: false, code: "ui_state_invalid" });
    expect(checkHomeOverlay({ ...overlay(), extra: 1 }, rules())).toMatchObject({ ok: false, code: "ui_state_invalid" });
  });

  test("bounded: more than 12 kept blocks, a kept display over 64 KiB, an overlay over 512 KiB", () => {
    const many = Array.from({ length: UI_STATE_LIMITS.kept + 1 }, (_, i) => kept(`k-${String(i).padStart(4, "0")}`));
    expect(checkHomeOverlay(overlay({ kept: many as never }), rules())).toMatchObject({ ok: false, code: "ui_state_invalid" });
    const big = kpis({ caption: "x".repeat(300), notes: Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, kind: "source", text: "y".repeat(300) })), fallback: { text: `${"z".repeat(7_900)} 1` } });
    const fat = kept("k-fat1", { display: { ...big, spec: { tiles: [{ id: "t", label: "q".repeat(60_000), value: 1, format: "number" }] } } });
    expect(checkHomeOverlay(overlay({ kept: [fat as never] }), rules())).toMatchObject({ ok: false, code: "ui_state_too_large" });
    expect(checkHomeOverlay({ ...overlay(), order: ["x".repeat(UI_STATE_LIMITS.overlayBytes)] }, rules())).toMatchObject({ ok: false, code: "ui_state_too_large" });
  });
});

describe("kept[].live (0.39.0, live-blocks.ts)", () => {
  const live = { refresh: "15m", since: "2026-12-07T10:00:00Z" };

  test("a kept block may carry live; a bad refresh or an extra field is refused", () => {
    expect(checkHomeOverlay(overlay({ kept: [kept("k-ab12", { live }) as never] }), rules()).ok).toBe(true);
    expect(checkHomeOverlay(overlay({ kept: [kept("k-ab12", { live: { ...live, refresh: "soon" } }) as never] }), rules())).toMatchObject({ ok: false, code: "ui_state_invalid" });
    expect(checkHomeOverlay(overlay({ kept: [kept("k-ab12", { live: { ...live, script: "/etc/x" } }) as never] }), rules())).toMatchObject({ ok: false, code: "ui_state_invalid" });
  });

  test("a client keeps live as stored or drops it; it never adds or changes one", () => {
    const stored = overlay({ kept: [kept("k-ab12", { live }) as never, kept("k-cd34") as never] });
    expect(liveEditFault(stored, stored)).toBeNull();
    expect(liveEditFault(stored, overlay({ kept: [kept("k-ab12") as never], order: ["k-ab12"] }))).toBeNull();
    expect(liveEditFault(stored, overlay({ kept: [kept("k-cd34", { live }) as never] }))).toContain("kept.0.live is written by the serve");
    expect(liveEditFault(stored, overlay({ kept: [kept("k-ab12", { live: { ...live, refresh: "5m" } }) as never] }))).not.toBeNull();
    expect(liveEditFault(null, overlay({ kept: [kept("k-ab12", { live }) as never] }))).not.toBeNull();
  });
});

describe("replaces (display/replace.ts)", () => {
  test("Show takes an optional replaces block id; the envelope carries the engine's {block_id, revision}", () => {
    expect(showInputSchema.shape.replaces.safeParse("fig-1").success).toBe(true);
    expect(showInputSchema.shape.replaces.safeParse("Fig 1").success).toBe(false);
    expect(displayEnvelopeSchema.safeParse(kpis({ replaces: { block_id: "fig-1", revision: 3 } })).success).toBe(true);
    expect(displayEnvelopeSchema.safeParse(kpis({ replaces: { block_id: "fig-1" } })).success).toBe(false);
    expect(displayEnvelopeSchema.safeParse(kpis({ replaces: "fig-1" })).success).toBe(false);
  });
});

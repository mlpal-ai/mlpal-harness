import { AUDIO_MIME_TYPES, BLOCK_KINDS, CHART_OPTIONAL_MARKS, DEFAULT_BLOCK_KINDS, DISPLAY_CATALOG, DISPLAY_LIMITS, EXPR_FUNCTIONS, EXPR_LIMITS, IMAGE_MIME_TYPES, VIDEO_MIME_TYPES, isMediaKind, MEDIA_KINDS, MORE_LIMITS, WHATIF_LIMITS, type BlockKind, type DisplayCaps, type DisplayKind, type MediaKind } from "@mlpal/harness-protocol";

import { APP_INSTRUCTIONS, type AppsHost, type AppsPolicy, resolveApps } from "./apps";

/**
 * What this engine shows a run's client (DISPLAY-PROTOCOL-v0 §4.2): the block kinds it draws. Only a client that
 * declares the `block` level and catalog `harness.v1/1`, and draws at least one of its kinds, gets a policy; any other
 * declaration (text only, the terminal's text and file, another catalog) is served exactly as a client that declared
 * nothing: no Show, no catalog in the prompt. The HOP's `ui:` narrowing and the hosting tier's policy join this with
 * their slices.
 */
export interface DisplayPolicy {
  client: DisplayCaps["client"];
  viewport: DisplayCaps["viewport"];
  /** The kinds Show may emit; never empty. */
  kinds: ReadonlySet<DisplayKind>;
  /** With a media kind: the media types the client draws (`run.display.media.formats`). */
  formats?: ReadonlySet<string>;
  /** The optional chart marks the client named in `run.display.marks` (arc): offered, and admitted by Show, only then. */
  marks: ReadonlySet<string>;
  /** W3-A: the client draws the `app` level, and what may run in it here (apps.ts). */
  apps?: AppsPolicy;
  /** 0.37.0: the client draws the engine's `criteria` block (named in `run.display.kinds`); otherwise it gets the
   *  block's text. Never a Show kind. */
  criteria: boolean;
}

/** `media`: the engine can read this run's workspace files (local hands), so a media kind can be checked. A media kind
 *  is offered only then, and only to a client that names it in `kinds` and declares `media` with a type it takes. */
export function resolveDisplay(caps: DisplayCaps, opts: { media?: boolean; apps?: AppsHost } = {}): DisplayPolicy | null {
  // a client that names no kinds draws the first wave; a later kind only when named, as a media kind
  const kinds = new Set<DisplayKind>(caps.kinds ? BLOCK_KINDS.filter((k) => caps.kinds!.includes(k)) : DEFAULT_BLOCK_KINDS);
  const formats = caps.media ? new Set(caps.media.formats) : null;
  if (opts.media && formats && caps.kinds) {
    const plays = (types: readonly string[]) => types.some((t) => formats.has(t));
    const offered: Record<MediaKind, boolean> = {
      image: plays(IMAGE_MIME_TYPES),
      image_set: plays(IMAGE_MIME_TYPES),
      audio: plays(AUDIO_MIME_TYPES),
      video: plays(VIDEO_MIME_TYPES),
      // a download card: the client draws the file level, whatever it plays
      file: caps.levels.includes("file"),
    };
    for (const k of MEDIA_KINDS) if (caps.kinds.includes(k) && offered[k]) kinds.add(k);
  }
  if (!caps.levels.includes("block") || !caps.catalogs.includes(DISPLAY_CATALOG) || kinds.size === 0) return null;
  const media = [...kinds].some((k) => isMediaKind(k));
  const marks = new Set<string>(CHART_OPTIONAL_MARKS.filter((m) => caps.marks?.includes(m)));
  const apps = resolveApps(caps, opts.apps);
  return { client: caps.client, viewport: caps.viewport, kinds, marks, criteria: caps.kinds?.includes("criteria") === true, ...(media && formats ? { formats } : {}), ...(apps ? { apps } : {}) };
}

/** The smallest valid spec of each kind, shown to the model (a test holds each to validateBlock). */
export const KIND_EXAMPLES: Record<BlockKind, unknown> = {
  kpis: { tiles: [{ id: "cover", label: "Weeks of cover", value: 5.2, format: "number" }, { id: "fill", label: "Fill rate", value: 94.2, format: "percent" }] },
  grid: { columns: [{ key: "dc", label: "DC", type: "text" }, { key: "units", label: "Units", type: "num" }], rows: [{ dc: "Reno", units: 3400 }], row_key: "dc" },
  chart: { vl: { data: { values: [{ week: "2026-11-30", units: 2140 }] }, mark: "line", encoding: { x: { field: "week", type: "temporal" }, y: { field: "units", type: "quantitative" } } } },
  matrix: { columns: ["Altamont", "Sorrel"], rows: [{ label: "On time, 6 months", cells: [{ v: "72%", cite: 1 }, { v: "93%", cite: 1, best: true }] }], sources: [{ id: 1, name: "Receipts ledger, ERP, Jun to Nov" }] },
  log: { lines: [{ n: 18254, t: "14:05:02.311", level: "error", source: "checkout-api-2kq4p", msg: "orders-db pool exhausted: 96 of 100 in use" }], highlight: 18254, total_lines: 52610 },
  hypotheses: { items: [{ status: "supported", claim: "Edge ring worn after the 25 Nov maintenance", confidence: "high", evidence: [{ kind: "source", text: "Drift starts at the first run after maintenance", ref: { block_id: "etch-rate" } }] }] },
  tree: { nodes: [{ id: "tent", label: "Ridgeline 2P tent", badge: { text: "Short 17 Dec", tone: "bad" } }, { id: "body", parent: "tent", label: "Tent body kit", sub: "Altamont, lands 21 Dec" }] },
  sankey: { nodes: [{ id: "alt", label: "Altamont" }, { id: "cmh", label: "Columbus DC" }], links: [{ from: "alt", to: "cmh", value: 5200 }], unit: "units" },
  graph: { nodes: [{ id: "gw", label: "edge-gateway", status: "ok" }, { id: "checkout", label: "checkout-api", status: "bad", meta: "p99 2.4 s" }], edges: [{ from: "gw", to: "checkout", label: "1.2k rps", status: "bad" }] },
  scenarios: { options: [{ id: "a", name: "A", title: "Fly PO 4471 in", rows: [{ label: "Extra cost", value: "$18,400" }] }, { id: "b", name: "B", title: "Transfer from Reno", rows: [{ label: "Extra cost", value: "$3,100", tone: "ok" }] }], recommended: "b" },
  wafermap: { diameter: 3, bins: [{ id: "pass", label: "Pass", tone: "ok" }, { id: "edge", label: "Edge fail", tone: "bad" }], dies: [{ x: 1, y: 1, bin: "pass" }, { x: 0, y: 1, bin: "edge" }] },
  whatif: {
    inputs: [{ id: "qty", label: "Transfer from Reno", type: "number", min: 0, max: 2000, step: 100, default: 1200, unit: "units" }],
    outputs: [{ id: "freight", label: "Freight", expr: "if(qty == 0, 0, 1300 + 1.5 * qty)", format: "currency", unit: "USD" }, { id: "low", label: "Lowest point", expr: "series_min", unit: "units" }],
    series: { label: "Units on hand", x: ["2026-12-06", "2026-12-13"], columns: { demand: [800, 880] }, start: "2140", y: "max(0, prev + if(t == 1, qty, 0) - demand)" },
  },
};

/** When to pick each kind: the first thing the model reads about it. */
const KIND_WHEN: Record<BlockKind, string> = {
  kpis: "2 to 6 headline numbers",
  grid: "rows the person will scan or sort",
  chart: "a trend or a comparison",
  matrix: "options compared on criteria, every cell citing its source",
  log: "log lines around an event, the one that matters highlighted",
  hypotheses: "candidate explanations, each with its status and evidence",
  tree: "a hierarchy: a bill of materials, an org chart, a folder",
  sankey: "quantities flowing from stage to stage",
  graph: "a network or topology: services and their calls, with health",
  scenarios: "2 to 4 options side by side, one recommended, for the person to choose",
  wafermap: "dies on a wafer coloured by bin, to see a spatial pattern",
  whatif: "a recommendation that rests on numbers the person may want to change: sliders they move, results worked out as they do",
};

const KIND_RULES: Record<BlockKind, string> = {
  kpis:
    "kpis: format number|integer|percent|currency|text (value is a number unless text; a percent is 94.2 for 94.2 %; currency puts its ISO code in unit); " +
    `optional sub, delta {value, good: up|down}, spark [numbers], status ok|warn|bad|neutral; at most ${DISPLAY_LIMITS.kpiTiles} tiles.`,
  grid: `grid: column type text|code|num|bar|state; row_key is the column whose values are unique; at most ${DISPLAY_LIMITS.gridRows.toLocaleString("en-US")} rows.`,
  chart:
    `chart: Vega-Lite 6 with inline data.values only (at most ${DISPLAY_LIMITS.chartRows.toLocaleString("en-US")} rows, ${DISPLAY_LIMITS.chartCells.toLocaleString("en-US")} cells, ${DISPLAY_LIMITS.chartSeries} series; the whole input at most ${DISPLAY_LIMITS.inputBytes / 1024} KiB). Marks line, area, bar, point, rule, rect, text, tick, errorband, errorbar, boxplot; ` +
    `layer (at most ${DISPLAY_LIMITS.chartLayers}) or a top-level vconcat (${DISPLAY_LIMITS.chartVconcat}); transforms filter (field predicates), aggregate, bin, timeUnit, window, fold, stack. ` +
    "No URL, calculate, expression, facet or concat. No ci0, ci1 or extent \"ci\": compute an interval upstream and draw its low and high fields (errorband with y and y2). " +
    'Sort by a channel ("-y") or {field, order}, never an op; a condition sets a value, never a field. series_order keeps series colours in that order. ' +
    `Cost: ${DISPLAY_LIMITS.chartWholeFrameOps.join(", ")} windows only with frame [null, null]; at most ${DISPLAY_LIMITS.chartMarks.toLocaleString("en-US")} marks across views (every point, bar, tick, rule, rect and text counts); ` +
    `an estimated draw of at most ${DISPLAY_LIMITS.chartCostBudgetMs} ms (TOO_COSTLY: aggregate or draw fewer layers). ` +
    "A waterfall: compute each step's start and end in the rows and draw bar with y start and y2 end.",
  matrix: `matrix: columns are the options (at most ${MORE_LIMITS.matrixColumns}), rows the criteria (at most ${MORE_LIMITS.matrixRows}), one cell {v, cite?, best?} per column; cite is a source's id in sources [{id, name, detail?, as_of?, unverified?}]. Cite every number; mark unverified what you could not check.`,
  log: `log: lines [{n, t, level, source, msg}] (at most ${MORE_LIMITS.logLines.toLocaleString("en-US")}; level trace|debug|info|warn|error|fatal), highlight the n of the line that matters, total_lines when it is an excerpt. Send the lines around the event, not the whole log.`,
  hypotheses: `hypotheses: items [{status supported|ruled_out|inconclusive|open, claim, why?, confidence? low|medium|high, evidence? [{kind source|assumption|caveat, text, ref? {block_id | tool_use_id}}]}], at most ${MORE_LIMITS.hypotheses}, ${MORE_LIMITS.evidence} evidence each. The engine marks evidence verified when its ref names a block or a call of this session.`,
  tree: `tree: nodes [{id, parent?, label, sub?, badge? {text, tone ok|warn|bad|neutral}, collapsed?}], the root first and every parent before its children; at most ${MORE_LIMITS.treeNodes} nodes, ${MORE_LIMITS.treeDepth} levels.`,
  sankey: `sankey: nodes [{id, label}] (at most ${MORE_LIMITS.sankeyNodes}), links [{from, to, value}] (at most ${MORE_LIMITS.sankeyLinks}, values positive, no cycle), unit?.`,
  graph: `graph: nodes [{id, label, layer?, status? ok|warn|bad|neutral, meta?}] (at most ${MORE_LIMITS.graphNodes}), edges [{from, to, label?, status?}] (at most ${MORE_LIMITS.graphEdges}); layer is the column, 0 at the left, laid out from the edges when absent.`,
  scenarios: `scenarios: options [{id, name, title?, rows [{label, value, tone?}]}], 2 to ${MORE_LIMITS.scenarioOptions}, the same row labels in each; recommended names an option id. The person replies with their choice.`,
  whatif: `whatif: the defaults are your recommendation. inputs (at most ${WHATIF_LIMITS.inputs}) {id, label, type number, min, max, step, default, unit?, format? number|integer|percent|currency, digits?} or {id, label, type choice, choices [{value, label}], default}; ` +
    `outputs (at most ${WHATIF_LIMITS.outputs}) {id, label, expr, unit?, format?, digits?, flag? {when, text, tone warn|bad}}; series? {label, x (at most ${WHATIF_LIMITS.points}, numbers or words), y, start?, columns? {name: [one number per x]}, rules? [{y, label}]}; options? 2 to ${WHATIF_LIMITS.options} [{id, name, title?, values {input id: value}}], drawn as lines beside the person's setting. ` +
    `expr is arithmetic, at most ${EXPR_LIMITS.chars} characters: numbers, ids, + - * /, < <= > >= == !=, brackets and ${Object.keys(EXPR_FUNCTIONS).join(", ")}; if(c, a, b), and(a, b), not(a); no %, ^, &&, ?: or strings. ` +
    "An output uses the inputs and the outputs before it, and series_min, series_max, series_first, series_last, series_sum; y uses the inputs, its columns, t (the point's index from 0), x (numeric x) and prev (the value at the point before; give start). " +
    "Division by zero cannot be worked out: guard it with if(d == 0, 0, n / d). The engine runs the model at the defaults, each option and each input's ends. ids are lowercase letters, digits and _ (no dash).",
  wafermap: `wafermap: diameter (dies across), bins [{id, label, tone}] (at most ${MORE_LIMITS.waferBins}), dies [{x, y, bin}] with x and y from 0 to diameter - 1 (at most ${MORE_LIMITS.waferDies.toLocaleString("en-US")}, and the whole input at most ${DISPLAY_LIMITS.inputBytes / 1024} KiB: about 6,000 dies).`,
};

/** The arc mark, for a client that named it in `run.display.marks`. */
const ARC_RULE = `chart mark arc, for a pie: theta and color, innerRadius for a donut; at most ${DISPLAY_LIMITS.chartSlices} slices, counted on a colour field of the data (one a transform makes counts every row).`;

/** Kinds in the order the model should consider them. */
const ORDER: BlockKind[] = ["kpis", "grid", "chart", "matrix", "scenarios", "whatif", "hypotheses", "log", "tree", "graph", "sankey", "wafermap"];

/** The media kinds' lines, for a client that draws them: a file by its workspace path (DISPLAY-PROTOCOL-v0.1-media). */
const MEDIA_EXAMPLES: Record<MediaKind, unknown> = {
  image: { path: "media/2026-11-28/hero-1.png", alt: "what the image shows, for a person who cannot see it" },
  image_set: { images: [{ path: "media/a.png", alt: "option A" }, { path: "media/b.png", alt: "option B" }], chosen: 0 },
  audio: { path: "media/voice-over.mp3", transcript: "what is said" },
  video: { path: "media/demo.mp4", alt: "what the video shows", poster: "media/demo.png" },
  file: { path: "reports/chamber-c.pdf", name: "Chamber C report.pdf" },
};
const MEDIA_WHEN: Record<MediaKind, string> = {
  image: "a picture in the workspace the person should see",
  image_set: "2 to 8 pictures to compare or choose from",
  audio: "a sound or voice file to play",
  video: "a video to play",
  file: "any other file the person should open or download (PDF, SVG, a spreadsheet)",
};
const MEDIA_RULE =
  "Media kinds name a workspace file by its path (never a URL or bytes); the type is read from the bytes. fallback is optional for them: the engine adds a line per file. " +
  `image, image_set: PNG, JPEG, GIF or WebP with an alt text (at most ${DISPLAY_LIMITS.media.altChars} characters); an image_set takes 2 to ${DISPLAY_LIMITS.media.setImages} and an optional chosen index. ` +
  "audio: MP3, WAV, Ogg, M4A or FLAC, with a transcript when it speaks; video: MP4, WebM or MOV with an alt text and a poster image; give duration_s only if you know it. " +
  "file: anything else (SVG included), shown as a download card.";

/** The system section a run gets when its client draws blocks: how to choose a kind, the smallest spec of each, the
 *  fallback's rules and the grammar of the kinds this client draws. Stable for a given declaration, so the prompt
 *  cache holds across its runs (the phone hint makes it differ by viewport). */
export function displayInstructions(p: DisplayPolicy): string {
  const kinds = ORDER.filter((k) => p.kinds.has(k));
  const media = MEDIA_KINDS.filter((k) => p.kinds.has(k));
  return [
    "# Showing results",
    "",
    "This person's client draws blocks. Write the answer's sentence first; then call Show when a block makes it clearer, and do not repeat the block's table in prose.",
    "Pick the kind, smallest spec shown:",
    ...kinds.map((k) => `- ${k}: ${KIND_WHEN[k]}. ${JSON.stringify(KIND_EXAMPLES[k])}`),
    ...media.map((k) => `- ${k}: ${MEDIA_WHEN[k]}. ${JSON.stringify(MEDIA_EXAMPLES[k])}`),
    "",
    `Every Show: block_id, kind, spec, and fallback.text: the conclusion and the key numbers in ${DISPLAY_LIMITS.fallbackMinChars} to ${DISPLAY_LIMITS.fallbackMaxChars.toLocaleString("en-US")} characters of markdown, ` +
      `never "see the chart" (fallback.table {"from": "rows"} adds a grid's or chart's rows). Name sources in words: which tool or data, as of when.`,
    ...kinds.map((k) => KIND_RULES[k]),
    ...(p.kinds.has("chart") && p.marks.has("arc") ? [ARC_RULE] : []),
    ...(media.length ? [MEDIA_RULE] : []),
    "Data that is simulated or invented (simulated prices, a test run): set simulated: true, and say so in the fallback.",
    "A refusal lists every fault with a path and a hint: fix them all and call Show again with the same block_id, once.",
    ...(p.viewport === "phone" ? ["This person is on a phone: prefer one series, at most four grid columns and short labels."] : []),
    ...(p.apps?.model.allowed ? ["", APP_INSTRUCTIONS] : []),
  ].join("\n");
}

import { CONFIDENCES, gridColumnSchema, HYPOTHESIS_STATUSES, isMediaKind, kpiTileSchema, LOG_LEVELS, MEDIA_KINDS, MORE_BLOCK_KINDS, showInputSchema, TONES, WHATIF_FORMATS, type DisplayKind, type MoreBlockKind } from "@mlpal/harness-protocol";
import { zodToJsonSchema } from "zod-to-json-schema";
import { sanitizeJsonSchema } from "../tools/types";

/**
 * The JSON schema the model is given for Show. The validator (checkShowInput) is the authority; this only guides.
 *
 * `spec` is described as an object with each kind's members named, two levels deep, because a schema that says
 * nothing about it (z.unknown()) left Haiku writing it as a JSON string, malformed every time (run 2: 7 of 34 calls).
 * It is one object with per-kind optional members, not a union per kind: Google's function declarations take no
 * oneOf, and a discriminated union is not portable across the providers the gateway serves. The whole schema keeps to
 * their common subset: no $ref, oneOf, allOf, const or additionalProperties, `type` always one name, and every
 * `object` with named properties (Gemini refuses an empty one); a free-form value is left untyped, described only.
 */

type Js = Record<string, unknown>;

const CHANNEL_TYPES = ["quantitative", "temporal", "ordinal", "nominal"];

const str = (description?: string): Js => ({ type: "string", ...(description ? { description } : {}) });
const arr = (items: Js, description?: string): Js => ({ type: "array", items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, Js>, description?: string, required?: string[]): Js => ({
  type: "object",
  properties,
  ...(required ? { required } : {}),
  ...(description ? { description } : {}),
});
const any = (description: string): Js => ({ description });

// sized to guide, not to restate the grammar (the system section has it): each copy of a channel costs the schema
const channel = obj({ field: str(), type: { type: "string", enum: CHANNEL_TYPES }, aggregate: str("sum, mean, count...") });
const mark = any('"line", "bar", "point", "area", "rule", "rect", "text", "tick", "errorband", "errorbar", "boxplot", or {type, ...}');
const encoding = obj({ x: channel, y: channel }, "channels x, y, x2, y2, color, opacity, size, shape, strokeDash, text, tooltip, detail, order");
const transform = arr(any("filter, aggregate, bin, timeUnit, window, fold or stack"));
const view = obj({ mark, encoding }, "a view; it may add its own data and transform");

const vl = obj(
  {
    data: obj({ values: arr(any("one row, an object of field: value"), "the rows, inline") }),
    mark,
    encoding,
    layer: arr(view, "views drawn over each other"),
    vconcat: arr(any("a view or {layer}"), "top level only"),
    transform,
    title: any("text or {text, subtitle}"),
    width: any('pixels or "container"'),
    height: any("pixels"),
    params: arr(any('{name, select: "point"}')),
    resolve: any("{scale, axis, legend}"),
  },
  "chart: the Vega-Lite spec. Vega-Lite's own keys (data, mark, encoding, layer, transform) go here, inside vl",
);

const tile = kpiTileSchema.shape;
const tileProperties: Record<keyof typeof tile, Js> = {
  id: str(),
  label: str(),
  value: any("a number; text only with format text"),
  format: { type: "string", enum: [...tile.format.options] },
  unit: str(),
  sub: str(),
  delta: obj({ value: { type: "number" }, label: str(), good: { type: "string", enum: ["up", "down"] } }),
  spark: arr({ type: "number" }),
  status: { type: "string", enum: [...tile.status.unwrap().options] },
};
const column = gridColumnSchema.shape;
const columnProperties: Record<keyof typeof column, Js> = {
  key: str(),
  label: str(),
  type: { type: "string", enum: [...column.type.options] },
};

const SPEC: Js = obj(
  {
    vl,
    series_order: arr(str(), "chart: series names, in the order their colours follow"),
    tiles: arr(obj(tileProperties, undefined, ["id", "label", "value", "format"]), "kpis: the tiles"),
    columns: arr(obj(columnProperties, undefined, ["key", "label", "type"]), "grid: the columns"),
    rows: arr(any("one row: an object of column key: cell"), "grid: the rows"),
    row_key: str("grid: the column whose values are unique"),
  },
  "An object, never a JSON string. Give your kind's members only: chart {vl, series_order?}; kpis {tiles}; grid {columns, rows, row_key}",
);

/** zod's literal becomes `const`, which Google's schema does not know: a one-value enum says the same everywhere. */
function constToEnum(node: unknown): void {
  if (Array.isArray(node)) return node.forEach(constToEnum);
  if (!node || typeof node !== "object") return;
  const o = node as Js;
  if ("const" in o) {
    o.enum = [o.const];
    delete o.const;
  }
  Object.values(o).forEach(constToEnum);
}

export const SHOW_JSON_SCHEMA: Js = (() => {
  const js = zodToJsonSchema(showInputSchema, { $refStrategy: "none" }) as Js & { required?: string[]; properties: Js };
  sanitizeJsonSchema(js);
  constToEnum(js);
  js.properties.spec = SPEC;
  js.required = [...new Set([...(js.required ?? []), "spec"])];
  return js;
})();

/** The schema for a client that draws media kinds: the same, with the media kinds named, their spec members, and
 *  `fallback` optional (the engine writes a media block's lines). A client without media keeps SHOW_JSON_SCHEMA. */
export const SHOW_MEDIA_JSON_SCHEMA: Js = (() => {
  const js = structuredClone(SHOW_JSON_SCHEMA) as Js & { required: string[]; properties: Record<string, Js & { enum?: string[]; properties?: Record<string, Js>; description?: string }> };
  const kind = js.properties.kind!;
  kind.enum = [...(kind.enum ?? []), ...MEDIA_KINDS];
  kind.description = `${kind.description ?? ""}; image: a picture in the workspace; image_set: 2 to 8 pictures to compare; audio, video: to play; file: a download card for anything else`;
  const spec = js.properties.spec!;
  const image = obj({ path: str("a workspace path (media/… for what you make, uploads/… for what the person attached); never a URL"), alt: str("what the image shows, for a person who cannot see it") }, undefined, ["path", "alt"]);
  spec.properties = {
    ...spec.properties,
    path: str("image: the workspace path of a PNG, JPEG, GIF or WebP; never a URL"),
    alt: str("image: what it shows, for a person who cannot see it"),
    images: arr(image, "image_set: 2 to 8 images"),
    chosen: { type: "integer", description: "image_set: the index of the one chosen" },
    transcript: str("audio: what is said"),
    duration_s: { type: "number", description: "audio, video: seconds, only if you know it" },
    poster: str("video: the workspace path of a still image to show before it plays"),
    name: str("file: the name the person sees (default: the file's name)"),
  };
  spec.description = `${spec.description}; image {path, alt}; image_set {images, chosen?}; audio {path, transcript?, duration_s?}; video {path, alt, poster?, duration_s?}; file {path, name?}`;
  js.required = js.required.filter((k) => k !== "fallback");
  js.properties.fallback!.description = `${js.properties.fallback!.description ?? ""}. Optional for the media kinds: the engine writes a line per file`;
  return js;
})();

// --- the later block kinds (protocol more-blocks.ts), named only for a client that draws them ------------------------

const int = (description?: string): Js => ({ type: "integer", ...(description ? { description } : {}) });
const num = (description?: string): Js => ({ type: "number", ...(description ? { description } : {}) });
const lookFormat: Js = { type: "string", enum: [...WHATIF_FORMATS] };
const toneEnum: Js = { type: "string", enum: [...TONES] };

/** `nodes` is shared by tree, sankey and graph, so it names all their fields. */
const NODES = arr(
  obj({ id: str(), parent: str("tree: the parent's id; absent on the root"), label: str(), sub: str(), badge: obj({ text: str(), tone: toneEnum }), collapsed: { type: "boolean" }, layer: int("graph: its column, 0 at the left"), status: toneEnum, meta: str() }, undefined, ["id", "label"]),
  "tree, sankey, graph: the nodes",
);

/** Each later kind's members, beside the first wave's. */
const MORE_MEMBERS: Record<MoreBlockKind, Record<string, Js>> = {
  matrix: {
    sources: arr(obj({ id: int(), name: str(), detail: str(), as_of: str(), unverified: { type: "boolean" } }, undefined, ["id", "name"]), "matrix: the sources cells cite by id"),
  },
  log: {
    lines: arr(obj({ n: int("the line's number in the log"), t: str("its time as written"), level: { type: "string", enum: [...LOG_LEVELS] }, source: str("pod, host or process"), msg: str() }, undefined, ["msg"]), "log: the lines"),
    highlight: int("log: the n of the line that matters"),
    total_lines: int("log: lines in the whole log"),
  },
  hypotheses: {
    items: arr(
      obj(
        {
          status: { type: "string", enum: [...HYPOTHESIS_STATUSES] },
          claim: str(),
          why: str(),
          confidence: { type: "string", enum: [...CONFIDENCES] },
          evidence: arr(obj({ kind: { type: "string", enum: ["source", "assumption", "caveat"] }, text: str(), ref: obj({ block_id: str(), tool_use_id: str() }) }, undefined, ["kind", "text"])),
        },
        undefined,
        ["status", "claim"],
      ),
      "hypotheses: the items",
    ),
  },
  tree: { nodes: NODES },
  sankey: {
    nodes: NODES,
    links: arr(obj({ from: str(), to: str(), value: { type: "number" } }, undefined, ["from", "to", "value"]), "sankey: the flows"),
    unit: str("sankey: what the values count"),
  },
  graph: {
    nodes: NODES,
    edges: arr(obj({ from: str(), to: str(), label: str(), status: toneEnum }, undefined, ["from", "to"]), "graph: the edges"),
  },
  scenarios: {
    options: arr(obj({ id: str(), name: str(), title: str(), rows: arr(obj({ label: str(), value: str(), tone: toneEnum }, undefined, ["label", "value"])) }, undefined, ["id", "name", "rows"]), "scenarios: 2 to 4 options"),
    recommended: str("scenarios: the recommended option's id"),
  },
  whatif: {
    inputs: arr(
      obj(
        { id: str(), label: str(), type: { type: "string", enum: ["number", "choice"] }, min: num(), max: num(), step: num(), default: num("your recommendation"), unit: str(), format: lookFormat, choices: arr(obj({ value: num(), label: str() }, undefined, ["value", "label"]), "type choice: the values") },
        undefined,
        ["id", "label", "type", "default"],
      ),
      "whatif: the inputs, at their defaults",
    ),
    outputs: arr(obj({ id: str(), label: str(), expr: str("arithmetic over the inputs and the outputs before it"), unit: str(), format: lookFormat, digits: int(), flag: obj({ when: str(), text: str(), tone: { type: "string", enum: ["warn", "bad"] } }, undefined, ["when", "text", "tone"]) }, undefined, ["id", "label", "expr"]), "whatif: the results"),
    series: obj(
      { label: str(), x: arr(any("a number or a word")), y: str("the value at each x"), start: str("the value before the first x, for prev"), columns: any("{name: [one number per x]}"), unit: str(), format: lookFormat, rules: arr(obj({ y: num(), label: str() }, undefined, ["y", "label"])) },
      "whatif: drawn over x",
      ["label", "x", "y"],
    ),
  },
  wafermap: {
    diameter: int("wafermap: dies across"),
    bins: arr(obj({ id: str(), label: str(), tone: toneEnum }, undefined, ["id", "label", "tone"]), "wafermap: the bins"),
    dies: arr(obj({ x: int(), y: int(), bin: str() }, undefined, ["x", "y", "bin"]), "wafermap: the dies"),
  },
};

const MORE_SHAPES: Record<MoreBlockKind, string> = {
  matrix: "matrix {columns: [option names], rows: [{label, cells: [{v, cite?, best?}]}], sources}",
  log: "log {lines, highlight?, total_lines?}",
  hypotheses: "hypotheses {items}",
  tree: "tree {nodes}",
  sankey: "sankey {nodes, links, unit?}",
  graph: "graph {nodes, edges}",
  scenarios: "scenarios {options, recommended?}",
  wafermap: "wafermap {diameter, bins, dies}",
  whatif: "whatif {inputs, outputs, series?, options?: [{id, name, values}]}",
};

const forKinds = new Map<string, Js>();

/** The schema for this run's kinds: the first wave's (with the media kinds when it draws them), plus each later kind
 *  it draws, named in `kind` and with its spec members. Built once per set of kinds, so the prompt cache holds. */
export function showJsonSchemaFor(kinds: ReadonlySet<DisplayKind>): Js {
  const base = [...kinds].some((k) => isMediaKind(k)) ? SHOW_MEDIA_JSON_SCHEMA : SHOW_JSON_SCHEMA;
  const more = MORE_BLOCK_KINDS.filter((k) => kinds.has(k));
  if (!more.length) return base;
  const key = `${base === SHOW_JSON_SCHEMA ? "" : "media:"}${more.join(",")}`;
  const known = forKinds.get(key);
  if (known) return known;
  const js = structuredClone(base) as Js & { properties: Record<string, Js & { enum?: string[]; properties?: Record<string, Js>; description?: string }> };
  const kind = js.properties.kind!;
  kind.enum = [...(kind.enum ?? []), ...more];
  const spec = js.properties.spec!;
  const members: Record<string, Js> = Object.assign({}, spec.properties, ...more.map((k) => MORE_MEMBERS[k]));
  if (more.includes("matrix")) {
    members.columns = arr(any("grid: a column {key, label, type}; matrix: an option's name"), "grid, matrix: the columns");
    members.rows = arr(any("grid: an object of column key: cell; matrix: {label, cells}"), "grid, matrix: the rows");
  }
  // scenarios and whatif both take options: one member that names both shapes
  if (more.includes("whatif")) {
    members.options = more.includes("scenarios")
      ? arr(obj({ id: str(), name: str(), title: str(), rows: arr(obj({ label: str(), value: str(), tone: toneEnum }, undefined, ["label", "value"]), "scenarios: its rows"), values: any("whatif: {input id: value}") }, undefined, ["id", "name"]), "scenarios: 2 to 4 options; whatif: 2 to 4 settings of the inputs")
      : arr(obj({ id: str(), name: str(), title: str(), values: any("{input id: value}") }, undefined, ["id", "name", "values"]), "whatif: 2 to 4 settings of the inputs, drawn as lines");
  }
  spec.properties = members;
  spec.description = `${spec.description}; ${more.map((k) => MORE_SHAPES[k]).join("; ")}`;
  forKinds.set(key, js);
  return js;
}

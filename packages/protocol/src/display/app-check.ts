import { APP_FRAME_TAGS, APP_LIMITS, appShowSpecSchema, type AppShowSpec, utf8Bytes } from "./app.js";
import { fail } from "./errors.js";
import { CONTROL_ALL } from "./fields.js";
import { inertFallbackText } from "./fallback.js";
import { parseShape } from "./shape.js";

type Path = ReadonlyArray<string | number>;

/** NUL never appears in a page a person meant to write; a parser treats it differently from the browser's. */
const NUL = /\u0000/;

/** A model-written app's spec (Show `kind: "app"`): HTML within the cap. What it may do is the frame's business (no
 *  network, no tools); the check keeps only what the engine itself must promise: size and plain text. */
export function checkAppShowSpec(raw: unknown, path: Path): AppShowSpec {
  const spec = parseShape(appShowSpecSchema, raw, path);
  const bytes = utf8Bytes(spec.html);
  if (bytes > APP_LIMITS.modelHtmlBytes) fail("SPEC_TOO_LARGE", [...path, "html"], `${bytes} bytes; an app is at most ${APP_LIMITS.modelHtmlBytes} bytes of HTML`, "write a smaller app, or show a block instead");
  if (NUL.test(spec.html)) fail("VALIDATION_FAILED", [...path, "html"], "the HTML has a NUL character");
  if (APP_FRAME_TAGS.test(spec.html)) fail("VALIDATION_FAILED", [...path, "html"], "an app may not embed a frame, an object or an embed, or declare a shadow root", "draw everything in the page itself");
  return spec;
}

const FALLBACK_CHARS = 8_000;

/** An author widget's fallback, from the text its tool returned: what a client that runs no app shows. Made inert as
 *  every fallback is, cut to the fallback's length, and never empty. */
export function widgetFallback(text: string, tool: string): string {
  const plain = text.replace(CONTROL_ALL, (m) => m.replace(/[^\n\t]/g, "")).trim();
  const cut = [...plain].length > FALLBACK_CHARS ? `${[...plain].slice(0, FALLBACK_CHARS - 1).join("")}…` : plain;
  return inertFallbackText(cut || `${tool} answered with a widget and no text.`);
}

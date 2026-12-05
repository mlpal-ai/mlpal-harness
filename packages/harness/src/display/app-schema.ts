import { APP_LIMITS } from "@mlpal/harness-protocol";

/**
 * Show's JSON schema with `kind: "app"` and its members, for a run whose policy lets the model write apps (apps.ts).
 * The same portable subset as schema.ts (no oneOf, const or $ref). Cached per base schema, so a session's tool list is
 * stable and the prompt cache holds.
 */
type Member = Record<string, unknown> & { enum?: string[]; properties?: Record<string, unknown>; description?: string };
type Js = Record<string, unknown> & { properties: Record<string, Member> };

const cache = new WeakMap<object, Record<string, unknown>>();

export function withAppMembers(base: Record<string, unknown>): Record<string, unknown> {
  const known = cache.get(base);
  if (known) return known;
  const js = structuredClone(base) as Js;
  const kind = js.properties.kind!;
  kind.enum = [...(kind.enum ?? []), "app"];
  const spec = js.properties.spec!;
  spec.properties = {
    ...spec.properties,
    html: { type: "string", description: `app: one self-contained HTML page, inline script and style only, at most ${APP_LIMITS.modelHtmlBytes / 1024} KiB` },
    height: { type: "integer", description: `app: the frame's starting height in pixels, ${APP_LIMITS.minHeight} to ${APP_LIMITS.maxHeight}` },
  };
  spec.description = `${spec.description ?? ""}; app: {html, height?}`;
  cache.set(base, js);
  return js;
}

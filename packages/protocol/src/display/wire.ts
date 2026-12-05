/**
 * The light half of the display protocol: what a client needs for every envelope on the wire (the envelope and
 * block schemas, the catalog, error types, capability parsing, settling). It never reaches the chart grammar or the
 * cost walker; those are validate.ts (subpath export "@mlpal/harness-protocol/validate"). A test holds the import
 * graph to that.
 */
export * from "./catalog.js";
export { arrived, asDisplayError, displayPath, type DisplayCheck, type DisplayError, type DisplayErrorCode } from "./errors.js";
export * from "./envelope.js";
export * from "./replace.js";
export * from "./block-schemas.js";
export * from "./more-blocks.js";
export * from "./whatif.js";
export { EXPR_FUNCTIONS, EXPR_LIMITS, evalExpr, parseExpr, type Expr, type ExprFault, type ExprFunction, type ExprParse } from "./whatif-expr.js";
export * from "./media-schemas.js";
export * from "./caps.js";
export { settleDisplays } from "./settle.js";
/** Apps (level `app`): the envelope, the policy matrix and the sealed frame's document and CSP (app.ts, app-frame.ts). */
export * from "./app.js";
export * from "./app-frame.js";
/** The sealed frame on an origin of its own (app-origin.ts). */
export * from "./app-origin.js";
/** The character rule of every plain-text field a person reads (display titles, a HOP's home text): no C0/C1 control
 *  but tab and newline, no bidi mark, embedding, override or isolate, no zero-width space, no BOM. */
export { CONTROL } from "./fields.js";

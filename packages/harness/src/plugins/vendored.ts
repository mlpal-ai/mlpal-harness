import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * "Vendored by the image": the file-ownership test of the W3-1 home trust rule (feat/hop-home
 * `display/home-trust.ts`, `vendored()`), as one function both may call. The image's files are root's and writable by
 * no group or other (the workspace image's Dockerfile `chown -R root:root … chmod -R a+rX,go-w`), while anything the
 * person or a command run as them writes is theirs. So a tree is the image's only when the directory and everything
 * under it are owned by root and writable by no group or other, and this process is not root (as root, everything
 * would pass). Anything that cannot be checked is not vendored. Nothing a tree says about itself counts.
 *
 * home-trust calls this with `withParent: true` (a HOP's version directory sits in a root-owned name directory);
 * plugins call it with the default (a pack's parent, ~/.yodex/plugins, is the person's: web installs land there).
 */
/**
 * Why a tree is not vendored, by what its owners say:
 * - `user`: they could be checked, and a path in the tree is not the image's (this user's, or writable by group or
 *   other);
 * - `no_uid`: this platform has no uid (Windows), so ownership says nothing either way and the tree was not looked at;
 * - `unknown`: the check could not be made or would prove nothing (the engine is root, the tree cannot be read whole,
 *   it is too large, a path cannot be stat'ed).
 */
export type VendoredCheck = { vendored: true } | { vendored: false; owner: "user" | "no_uid" | "unknown"; why: string };

export interface VendoredOptions {
  /** Also require the directory's parent to pass. */
  withParent?: boolean;
  /** This process's uid; default process.getuid(). `null`: this platform has none (as process.getuid is on Windows). */
  uid?: number | null;
  /** Owner and mode of a path (after links); default fs.statSync. */
  stat?: (path: string) => { uid: number; mode: number };
}

const MAX_TREE_ENTRIES = 5_000;

/** The ownership test every vendored check shares (a tree here, a home script's pinned interpreter and its directory):
 *  owned by root and writable by no group or other. */
export function rootOwnedReadOnly(s: { uid: number; mode: number }): boolean {
  return s.uid === 0 && (s.mode & 0o022) === 0;
}

export function vendoredTree(dir: string, opts: VendoredOptions = {}): VendoredCheck {
  const uid = opts.uid !== undefined ? opts.uid : process.getuid?.();
  if (uid === undefined || uid === null) return { vendored: false, owner: "no_uid", why: "file ownership cannot be checked on this platform" };
  if (uid === 0) return { vendored: false, owner: "unknown", why: "the engine runs as root, so root-owned files say nothing about who put them there" };
  const stat = opts.stat ?? ((path: string) => statSync(path));
  let root: string;
  let entries: string[];
  try {
    root = realpathSync(dir);
    entries = readdirSync(root, { recursive: true }) as string[];
  } catch {
    return { vendored: false, owner: "unknown", why: "the directory cannot be read" };
  }
  if (entries.length > MAX_TREE_ENTRIES) return { vendored: false, owner: "unknown", why: `over ${MAX_TREE_ENTRIES} files` };
  for (const path of [...(opts.withParent ? [dirname(root)] : []), root, ...entries.map((e) => join(root, e))]) {
    let s: { uid: number; mode: number };
    try {
      s = stat(path);
    } catch {
      return { vendored: false, owner: "unknown", why: `${path} cannot be checked` };
    }
    if (!rootOwnedReadOnly(s)) return { vendored: false, owner: "user", why: "written by this user, not vendored by the image" };
  }
  return { vendored: true };
}

/**
 * Ruling R52: the image names its packs by content. `/opt/mlpal/config/vendored-packs.json` (`{name: tree_sha256}`),
 * written at build time with `yodex plugin hash <dir>` (the very treeSha256 that later checks it), lists the packs the
 * image ships. A pack is the platform's when its tree, recomputed at every start, is the one listed for its name. The
 * path is fixed here: no setting, flag or environment variable can point elsewhere (the person's env and config would
 * otherwise vouch for their own pack). The file and every directory above it must be root's and writable by no group
 * or other, and this process must not be root; otherwise, or when the file is absent or does not parse, nothing is
 * vendored this way.
 */
export const VENDORED_PACKS_FILE = "/opt/mlpal/config/vendored-packs.json";

export function vendoredPackHashes(o: { file?: string; uid?: number; stat?: (path: string) => { uid: number; mode: number } } = {}): Record<string, string> {
  const file = o.file ?? VENDORED_PACKS_FILE;
  const uid = o.uid ?? process.getuid?.();
  if (uid === undefined || uid === 0) return {};
  const stat = o.stat ?? ((path: string) => statSync(path));
  try {
    for (let p = file; ; p = dirname(p)) {
      const s = stat(p);
      if (!rootOwnedReadOnly(s)) return {};
      if (dirname(p) === p) break;
    }
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && /^[0-9a-f]{64}$/.test(e[1])));
  } catch {
    return {};
  }
}

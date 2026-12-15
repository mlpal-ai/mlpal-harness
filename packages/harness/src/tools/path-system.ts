import { realpathSync } from "node:fs";
import { type PlatformPath, posix, win32 } from "node:path";

/**
 * The path rules the trust boundary (`withinRoots`) applies, by platform. POSIX compares paths byte for byte. Windows
 * compares drive letters and names without regard to ASCII case (NTFS's default: `C:\Proj` and `c:\proj\x` are the
 * same folder), and refuses names Windows reads differently from how they are spelled: a device (`NUL`, `CON`,
 * `COM1`, also with an extension), a stream (`file:name`), a name ending in a dot or a space (Windows drops them, so
 * `secret.` opens `secret`), and the `\\?\` and `\\.\` namespaces, which skip Windows' own path rules altogether.
 * Short (8.3) names and the case of non-ASCII letters are left to `realpath`: on Windows its native form
 * (GetFinalPathNameByHandle), which spells an existing path as it is on disk. Measured on Windows Server 2025
 * (2026-12-15): the JavaScript `realpathSync` there returns `C:\w\PROJ~1\x.ts` and `c:\W\PROJ É\x.ts` unchanged, so
 * both were refused inside their own root; the native one returns `C:\w\proj é\x.ts` for both. A short name can only
 * name a sibling, so either way it cannot reach outside a root.
 */
export interface PathSystem {
  platform: NodeJS.Platform;
  path: PlatformPath;
  realpath(p: string): string;
}

export const systemPaths: PathSystem = {
  platform: process.platform,
  path: process.platform === "win32" ? win32 : posix,
  realpath: process.platform === "win32" ? (p) => realpathSync.native(p) : (p) => realpathSync(p),
};

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;

/** Why Windows would not open `p` as the file its spelling names, or null. */
export function windowsPathHazard(p: string): string | null {
  if (/^[\\/]{2}[?.][\\/]/.test(p)) return `${p} uses a Windows device namespace (\\\\?\\ or \\\\.\\)`;
  // Past an absolute path's drive or UNC share, a colon is a stream (`a.ts:x`) or a drive-relative path (`C:x`).
  if (p.replace(/^(?:[A-Za-z]:(?=[\\/])|[\\/]{2}[^\\/]+[\\/][^\\/]+)/, "").includes(":")) return `${p} names an alternate data stream or a drive-relative path`;
  const resolved = win32.resolve("C:\\", p);
  const names = resolved.slice(win32.parse(resolved).root.length).split("\\").filter(Boolean);
  for (const name of names) {
    if (/[. ]$/.test(name)) return `${p} has a name ending in a dot or a space (${JSON.stringify(name)}), which Windows drops`;
    if (WINDOWS_DEVICE.test(name.split(".")[0]!.trimEnd())) return `${p} names the Windows device ${name}`;
  }
  return null;
}

/** ASCII only: a fold that maps two names NTFS keeps apart to one would let a path pass as inside a root. */
const foldAscii = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** Lexical containment of two absolute, resolved paths. */
export function isInside(target: string, root: string, sys: PathSystem = systemPaths): boolean {
  const [t, r] = sys.platform === "win32" ? [foldAscii(target), foldAscii(root)] : [target, root];
  if (t === r) return true;
  return t.startsWith(r.endsWith(sys.path.sep) ? r : r + sys.path.sep);
}

/** Realpath of the deepest EXISTING ancestor of `p`, with the non-existent tail re-appended.
 *  Lexical resolve() alone is fooled by a symlink inside the workspace pointing out of it
 *  (`ln -s ~/.ssh link` → `Read("link/id_rsa")` passed the boundary); resolving the real path
 *  of what actually exists on disk closes that escape while still allowing a not-yet-created
 *  file (a Write target) whose parent dir is legitimately inside a root. */
export function realResolve(p: string, sys: PathSystem = systemPaths): string {
  const { path } = sys;
  let cur = path.resolve(p);
  const tail: string[] = [];
  for (let guard = 0; guard < 256; guard++) {
    try {
      const real = sys.realpath(cur);
      return tail.length ? path.join(real, ...tail) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p); // reached fs root without existence — lexical fallback
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
  return path.resolve(p);
}

/** True if `p` resolves inside one of the allowed roots, after resolving symlinks on the
 *  parts that exist — so a symlink escape out of the workspace is caught. On Windows a path
 *  with a `windowsPathHazard` is never inside. */
export function withinRoots(p: string, roots: readonly string[], sys: PathSystem = systemPaths): boolean {
  if (sys.platform === "win32" && windowsPathHazard(p)) return false;
  const target = realResolve(p, sys);
  return roots.some((r) => isInside(target, realResolve(r, sys), sys));
}

/**
 * Containment with Windows paths, tested on Linux through node:path's win32 module over a fake disk. None of this
 * has run on Windows; what it cannot prove (realpath and 8.3 names on a real volume) is in
 * mlpal-tracker curated/programs/desktop-apps/WINDOWS-VERIFY-2026-12-14.md.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { isInside, type PathSystem, realResolve, windowsPathHazard, withinRoots } from "../src/tools/path-system";

/** win32 path rules with a fake disk: `links` maps an existing path (any case) to its real spelling. */
function winPaths(links: Record<string, string> = {}): PathSystem {
  const real = new Map(Object.entries(links).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    platform: "win32",
    path: win32,
    realpath: (p) => {
      const hit = real.get(p.toLowerCase());
      if (hit === undefined) throw Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" });
      return hit;
    },
  };
}

describe("containment with Windows paths", () => {
  const roots = ["C:\\Users\\Ana\\proj"];

  test("drive letters and names compare without regard to ASCII case", () => {
    const sys = winPaths();
    expect(withinRoots("c:\\users\\ana\\PROJ\\src\\a.ts", roots, sys)).toBe(true);
    expect(withinRoots("C:/Users/Ana/proj/src/a.ts", roots, sys)).toBe(true);
    expect(withinRoots("C:\\Users\\Ana\\proj", roots, sys)).toBe(true);
  });

  test("a sibling with the root as its prefix, another drive, a UNC path, and .. are outside", () => {
    const sys = winPaths();
    expect(withinRoots("C:\\Users\\Ana\\proj2\\a.ts", roots, sys)).toBe(false);
    expect(withinRoots("D:\\Users\\Ana\\proj\\a.ts", roots, sys)).toBe(false);
    expect(withinRoots("\\\\server\\share\\proj\\a.ts", roots, sys)).toBe(false);
    expect(withinRoots("C:\\Users\\Ana\\proj\\..\\secret.txt", roots, sys)).toBe(false);
    expect(withinRoots("C:\\Users\\Ana\\proj\\src\\..\\..\\proj\\a.ts", roots, sys)).toBe(true);
  });

  test("a UNC root contains its own paths; a drive root contains the drive", () => {
    const sys = winPaths();
    expect(withinRoots("\\\\server\\share\\proj\\a.ts", ["\\\\server\\share\\proj"], sys)).toBe(true);
    expect(withinRoots("\\\\server\\share\\..\\other\\a.ts", ["\\\\server\\share\\proj"], sys)).toBe(false);
    expect(isInside("C:\\x\\y", "C:\\", sys)).toBe(true);
    expect(isInside("D:\\x", "C:\\", sys)).toBe(false);
  });

  test("a link inside the root that points out of it is outside; a short name realpath spells in full is inside", () => {
    const sys = winPaths({ "C:\\Users\\Ana\\proj": "C:\\Users\\Ana\\proj", "C:\\Users\\Ana\\proj\\link": "D:\\secrets", "C:\\Users\\Ana\\PROJ~1": "C:\\Users\\Ana\\proj" });
    expect(withinRoots("C:\\Users\\Ana\\proj\\link\\id_rsa", roots, sys)).toBe(false);
    expect(withinRoots("C:\\Users\\Ana\\PROJ~1\\new.txt", roots, sys)).toBe(true);
  });

  test("names Windows reads differently from their spelling are refused", () => {
    const sys = winPaths();
    for (const p of [
      "C:\\Users\\Ana\\proj\\nul",
      "C:\\Users\\Ana\\proj\\NUL.txt",
      "C:\\Users\\Ana\\proj\\src\\com1",
      "C:\\Users\\Ana\\proj\\CON .log",
      "C:\\Users\\Ana\\proj\\lpt¹",
      "C:\\Users\\Ana\\proj\\conin$",
      "C:\\Users\\Ana\\proj\\a.ts:hidden",
      "C:\\Users\\Ana\\proj\\C:x",
      "C:x",
      "C:\\Users\\Ana\\proj\\secret.",
      "C:\\Users\\Ana\\proj\\name \\x",
      "\\\\?\\C:\\Users\\Ana\\proj\\a.ts",
      "\\\\.\\C:\\Users\\Ana\\proj\\a.ts",
      "//?/C:/Users/Ana/proj/a.ts",
    ]) {
      expect(windowsPathHazard(p)).not.toBeNull();
      expect(withinRoots(p, roots, sys)).toBe(false);
    }
    for (const p of ["C:\\Users\\Ana\\proj\\console.log", "C:\\Users\\Ana\\proj\\nullable.ts", "C:\\Users\\Ana\\proj\\.env", "C:\\Users\\Ana\\proj\\a.b.c"]) {
      expect(windowsPathHazard(p)).toBeNull();
      expect(withinRoots(p, roots, sys)).toBe(true);
    }
  });

  test("a fold beyond ASCII is not assumed: a non-ASCII case difference is outside, never inside", () => {
    expect(withinRoots("C:\\Users\\ÉLÈVE\\a.ts", ["C:\\Users\\élève"], winPaths())).toBe(false);
  });

  test("POSIX still compares exactly, and a missing top-level folder keeps its whole name", () => {
    const sys: PathSystem = {
      platform: "linux",
      path: posix,
      realpath: (p) => {
        if (p === "/") return p;
        throw new Error("ENOENT");
      },
    };
    expect(withinRoots("/w/Proj/a", ["/w/proj"], sys)).toBe(false);
    expect(realResolve("/nonexistent/x", sys)).toBe("/nonexistent/x");
    expect(isInside("/anything", "/", sys)).toBe(true);
  });
});

// Only Windows can show it: the JavaScript realpath keeps a short name and a non-ASCII case as typed (V4, 2026-12-15).
test.skipIf(process.platform !== "win32")("Windows: a short name and another case of a non-ASCII letter are inside their root", () => {
  const base = mkdtempSync(join(tmpdir(), "v4-"));
  const root = join(base, "proj é");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "x.ts"), "x");
  expect(withinRoots(join(base, "PROJ É", "SRC", "X.TS"), [root])).toBe(true);
  const short = /\s(\S+~\d)\s+proj é/i.exec(execFileSync("cmd", ["/c", "dir", "/x", base], { encoding: "utf8" }))?.[1];
  if (short) expect(withinRoots(join(base, short, "src", "x.ts"), [root])).toBe(true);
});


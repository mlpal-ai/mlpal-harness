/**
 * Show and GenerateImage's references on Windows, which has no O_NOFOLLOW: a plain file in the workspace is shown, a
 * symlink or a junction on the path never is. Measured on Windows Server 2025 (2026-12-15): before the Windows branch
 * of isWhatWasOpened every plain file was refused as MEDIA_CHANGED. These run only on Windows; off it the platform's own
 * checks are covered by display-media and media-review tests.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { probeMedia } from "../src/display/media";
import type { ToolContext } from "../src/tools/types";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082", "hex");

test.skipIf(process.platform !== "win32")("Windows: a plain file is shown; a symlink or a junction on its path is not", () => {
  const base = mkdtempSync(join(tmpdir(), "win-media-"));
  const ws = join(base, "ws é");
  const outside = join(base, "outside");
  mkdirSync(join(ws, "media"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(ws, "media", "real.png"), PNG);
  writeFileSync(join(outside, "secret.png"), PNG);
  symlinkSync(join(outside, "secret.png"), join(ws, "media", "link.png"), "file");
  execFileSync("cmd", ["/c", "mklink", "/J", join(ws, "jdir"), outside]);
  const ctx: ToolContext = { cwd: ws, roots: [ws], runId: "r" };
  const probe = (path: string) => probeMedia({ path, maxBytes: 1 << 20 }, ctx);

  expect(probe("media/real.png")).toMatchObject({ bytes: PNG.length, mime: "image/png" });
  expect(probe("MEDIA/Real.PNG")).toMatchObject({ bytes: PNG.length, mime: "image/png" });
  expect(probe("media/link.png")).toHaveProperty("code");
  expect(probe("jdir/secret.png")).toHaveProperty("code");
});

test.skipIf(process.platform !== "win32")("Windows: an absolute drive path is a path, not a URL; inside it is shown, outside it is refused", () => {
  const base = mkdtempSync(join(tmpdir(), "win-media-abs-"));
  const ws = join(base, "ws");
  mkdirSync(join(ws, "media"), { recursive: true });
  writeFileSync(join(ws, "media", "a.png"), PNG);
  writeFileSync(join(base, "b.png"), PNG);
  const ctx: ToolContext = { cwd: ws, roots: [ws], runId: "r" };
  const probe = (path: string) => probeMedia({ path, maxBytes: 1 << 20 }, ctx);

  expect(probe(join(ws, "media", "a.png"))).toMatchObject({ path: "media/a.png", bytes: PNG.length });
  expect(probe(join(ws, "media", "a.png").replace(/\\/g, "/"))).toMatchObject({ path: "media/a.png" });
  expect(probe(join(base, "b.png"))).toMatchObject({ code: "PATH_OUTSIDE_WORKSPACE" });
  expect(probe("file:///C:/x.png")).toMatchObject({ code: "URL_NOT_ALLOWED" });
  expect(probe("\\\\server\\share\\x.png")).toMatchObject({ code: "URL_NOT_ALLOWED" });
});

import { spawnSync } from "node:child_process";
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { win32 } from "node:path";

/**
 * A file only its owner may read: saved keys and sign-in tokens. POSIX: mode 0600. Windows ignores the mode, so the
 * file is written beside its target, its access list is cut to the current user alone (`icacls /inheritance:r
 * /grant:r *<SID>:F`, so no ACE is inherited from the folder), and only then moved over the target; a move on one
 * volume keeps the access list. When that cannot be done the target is left as it was and the write fails, saying
 * so: a key is never left on disk with an access list nobody set.
 */
export interface PrivateFileHost {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  runSync(file: string, args: string[]): { status: number | null; stdout: string };
}

const systemHost: PrivateFileHost = {
  platform: process.platform,
  env: process.env,
  runSync: (file, args) => {
    const r = spawnSync(file, args, { encoding: "utf8", windowsHide: true, timeout: 10_000 });
    return { status: r.status, stdout: r.stdout ?? "" };
  },
};

export class PrivateFileError extends Error {}

const system32 = (h: PrivateFileHost, exe: string): string => win32.join(h.env.SystemRoot ?? h.env.windir ?? "C:\\Windows", "System32", exe);

/** The current user's SID, from `whoami /user`: a name can be ambiguous or localised, a SID cannot. */
function currentUserSid(h: PrivateFileHost): string {
  const r = h.runSync(system32(h, "whoami.exe"), ["/user", "/fo", "csv", "/nh"]);
  const sid = r.status === 0 ? /S-1-\d+(?:-\d+)+/.exec(r.stdout)?.[0] : undefined;
  if (!sid) throw new PrivateFileError("could not read the current user's SID (whoami /user)");
  return sid;
}

export function writePrivateFile(file: string, text: string, h: PrivateFileHost = systemHost): void {
  if (h.platform !== "win32") {
    writeFileSync(file, text, { mode: 0o600 });
    chmodSync(file, 0o600);
    return;
  }
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { flag: "wx" });
  try {
    const sid = currentUserSid(h);
    const r = h.runSync(system32(h, "icacls.exe"), [tmp, "/inheritance:r", "/grant:r", `*${sid}:F`]);
    if (r.status !== 0) throw new PrivateFileError(`icacls could not limit ${tmp} to the current user (exit ${r.status})`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    if (e instanceof PrivateFileError) throw new PrivateFileError(`${file} was not written: ${e.message}`);
    throw e;
  }
}

import { vendoredTree } from "../plugins/vendored";
import type { HopUi } from "../profile/ui";
import type { Profile } from "../profile/types";

/**
 * W3-1, controller ruling 2026-11-28: a home script runs when a page opens, with no model and no approval card, as the
 * person. So it runs only for a HOP whose origin makes it the person's or the platform's own code. The origin is read
 * from what the loader and the filesystem already say, never from anything a HOP declares about itself:
 *
 * - `builtin`: compiled into the engine (Profile.source "builtin"). Trusted (a builtin declares no ui today).
 * - `path`: loaded from a directory (Profile.source "path"). Trusted only when the person named it on the command line
 *   that started this process (`--hop <dir>`): the caller says so (`pathNamedByPerson`). A path that arrived any other
 *   way (a child serve started by a front, a project setting) is not trusted.
 * - `user` (`~/.yodex/hops/<name>/<version>/`): the workspace image vendors its HOPs here, and `yodex hop install`
 *   puts catalog HOPs here too, so the source alone cannot tell them apart. What can: the image's files are root's and
 *   read-only (mlpal-workspace-image Dockerfile: `chown -R root:root … chmod -R a+rX,go-w ~/.yodex/hops`, checked by its
 *   smoke test), while an install writes them as the person. Trusted only when the HOP's directory, its parent and
 *   everything under it (a script may import any file of its HOP) are owned by root and writable by no group or other,
 *   and this process is not root (as root, everything would pass).
 * - `project` (`<workspace>/.yodex/hops/`): may arrive with a cloned repository. Not trusted.
 * - `user` or `project`, installed by the person (0.37.0, protocol hop-install.ts): trusted once the person trusted it,
 *   which the host checks against its own record of name@version and the hash of the HOP's files as they are now
 *   (`personTrusted`); the engine never reads that record, and a HOP never says it of itself.
 * - `user` on a platform with no uid (Windows): ownership cannot be checked, so nothing is `vendored` there, and the
 *   person's trust alone decides, as for their own install on POSIX. That is safe because the trust is the digest of
 *   the HOP's files recorded when the person installed or trusted it, and the host checks the files against it again
 *   before every script: a change by any writer is a new HOP to the person. What the POSIX owner check adds is telling
 *   the image's HOP from the person's; Windows has no image that vendors HOPs, so there is nothing for it to tell.
 *
 * Anything else that cannot be checked (the engine running as root, a file that cannot be stat'ed) is not trusted.
 */

export type HomeTrust = { trusted: true; why: "builtin" | "local_dir" | "vendored" | "person" } | { trusted: false; why: string; trustable?: true };

export interface HomeTrustOptions {
  /** The HOP's directory was named on the command line that started this process (`--hop <dir>`). Default false. */
  pathNamedByPerson?: boolean;
  /** The host found the person's trust of this HOP, as its files are now (a `user` or `project` HOP only). Default false. */
  personTrusted?: boolean;
  /** This process's uid; default process.getuid(). `null`: this platform has none (Windows). */
  uid?: number | null;
  /** Owner and mode of a path (after links); default fs.statSync. */
  stat?: (path: string) => { uid: number; mode: number };
}

export function homeTrust(p: Pick<Profile, "source" | "dir"> & { ui?: HopUi }, opts: HomeTrustOptions = {}): HomeTrust {
  switch (p.source) {
    case "builtin":
      return { trusted: true, why: "builtin" };
    case "path":
      return opts.pathNamedByPerson === true ? { trusted: true, why: "local_dir" } : { trusted: false, why: "a HOP loaded by path that this process's own command line did not name" };
    case "project":
      return opts.personTrusted === true ? { trusted: true, why: "person" } : { trusted: false, why: "a HOP found in the workspace's .yodex/hops, which may come with a cloned repository", trustable: true };
    case "user":
      return userHop(p.dir, opts);
  }
}

function userHop(dir: string | null, opts: HomeTrustOptions): HomeTrust {
  if (!dir) return { trusted: false, why: "the HOP has no directory" };
  const v = vendoredTree(dir, { withParent: true, ...(opts.uid !== undefined ? { uid: opts.uid } : {}), ...(opts.stat ? { stat: opts.stat } : {}) });
  if (v.vendored) return { trusted: true, why: "vendored" };
  // The person may trust only a tree that is theirs, or one on a platform where no owner can be read: a tree whose
  // owners could not be told (root as the engine, a path that cannot be stat'ed) stays untrusted.
  if (v.owner === "unknown") return { trusted: false, why: v.why };
  if (opts.personTrusted === true) return { trusted: true, why: "person" };
  if (v.owner === "no_uid") return { trusted: false, why: "installed under ~/.yodex/hops, and the person has not trusted it as its files are now (file ownership cannot be checked on this platform)", trustable: true };
  return { trusted: false, why: "installed under ~/.yodex/hops by this user (the catalog or an archive), not vendored by the image", trustable: true };
}

/** The ownership test every vendored check shares (plugins/vendored.ts): the HOP's tree, a pinned interpreter and its
 *  directory. */
export { rootOwnedReadOnly } from "../plugins/vendored";

/**
 * 0.37.0, additive (capability "hop_trust"): HOPs a person installs in their own workspace.
 *
 * - `list_hops` lists every HOP the serve finds, each time it is asked (a client asks again when its picker opens, so a
 *   HOP installed a moment ago is there without a restart). A HOP that cannot run here is still listed, with
 *   `unavailable` saying why in words a person reads: its `safety.sandbox.required` asks for a command sandbox this
 *   host cannot provide, or its hop.yaml does not load. A run, a home or a session under it is refused before any
 *   serve starts for it (`hop_unavailable`, the same words).
 * - A HOP's home runs scripts when a page opens, with no model and no approval (home.ts), so only a trusted HOP's do.
 *   A HOP the person installed (under `~/.yodex/hops` or the workspace's `.yodex/hops`) is trusted once the person
 *   says so: `trust_hop` records name@version with the hash of the HOP's files as they are now, and a later change to
 *   any file makes it untrusted again. A home whose scripts did not run for that reason carries `trustable: true`.
 * - 0.39.0: installing a HOP (`yodex hop install`, which the picker's and an archive's install run) records the
 *   person's trust of the files it installed, so a HOP is asked about only when its files change afterwards. The
 *   offer names the files' digest it was made for (`trust_digest`) and why (`trust_reason`); `trust_hop` sends that
 *   digest back, and the serve records the trust only while the files still have it (else `hop_changed`), so a trust
 *   is always of the files the person was shown. After `hop_trusted` the serve reads hop.yaml again for the home.
 */

/** On a `hops` row (HopInfo): why a run cannot start under this HOP here; absent: it can. */
export interface HopAvailability {
  unavailable?: string;
}

/** On a `home` frame (HomeView) whose `scripts` is "not_trusted": the person may trust this HOP here (`trust_hop`). */
export interface HomeTrustOffer {
  trustable?: true;
  /** 0.39.0, with `trustable`: the sha256 digest of the HOP's files this offer is for (64 hex), for `trust_hop.digest`. */
  trust_digest?: string;
  /** 0.39.0, with `trustable`: `changed` when the HOP was trusted here before (at its install, or by the person) and its
   *  files differ now; `new` when it never was (installed before 0.39.0, or found in the workspace's `.yodex/hops`). */
  trust_reason?: HopTrustReason;
}

export type HopTrustReason = "new" | "changed";

/** The person trusts the HOP `hop` (`name@version`); the reply is `hop_trusted`. `digest` (0.39.0): the offer's
 *  `trust_digest`, so the trust is of the files the person was shown; without it, of the files as they are now. */
export interface TrustHopMessage {
  type: "trust_hop";
  requestId: string;
  hop: string;
  digest?: string;
}

export interface HopTrustedFrame {
  type: "hop_trusted";
  requestId: string;
  hop: string;
}

/**
 * - `hop_unavailable`: the HOP cannot run here (the message is HopAvailability.unavailable); nothing started.
 * - `hop_not_trustable`: `trust_hop` named a HOP that is not one the person installed (a builtin, one the image
 *   vendored, or none by that name and version); nothing was recorded.
 * - `hop_changed` (0.39.0): the files no longer have `trust_hop.digest` (they changed since the offer; or, on
 *   `trust_live`, the script changed again): nothing was recorded; ask `get_home` again for the new offer.
 */
export type HopTrustErrorCode = "hop_unavailable" | "hop_not_trustable" | "hop_changed";

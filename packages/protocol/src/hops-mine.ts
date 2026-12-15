/**
 * 0.42.0, additive (capability "hops_mine"): the HOPs a person uploaded to their own MLPal account ("Yours"), listed and
 * installed by the serve on their own computer, beside the HOPs installed there. A hosted engine and a workspace never
 * offer it.
 *
 * - `list_mine_hops` asks the serve to read the person's own versions from MLPal with the computer's sign-in. The answer
 *   is `mine_hops`: `state: "ok"` with one row per HOP name (its newest version), or `state: "unavailable"` with a
 *   stable `reason` and one calm line (`message`) a client shows as it is. The serve, not the client, writes the words,
 *   so the terminal and every page say the same thing.
 * - `install_mine_hop` installs one of them by its id. The serve downloads it, checks its sha256 against the one MLPal
 *   listed before anything is unpacked, and installs it under the person's own HOPs. Installing it is the person's
 *   trust of the files installed, as for any HOP they install (hop-install.ts), recorded as theirs. The answer is
 *   `hop_installed`; the client then asks `list_hops` again, where the HOP's row carries `origin: "mine"`.
 */

/** Why the person's own HOPs could not be listed or installed. Each has its own calm line (`message`). */
export type MineHopsUnavailable =
  /** No MLPal credential on this computer. */
  | "signed_out"
  /** MLPal refused the computer's key (401): revoked, expired or unknown. */
  | "refused"
  /** MLPal does not yet read a person's own HOPs for a signed-in computer (403 `session_required`). */
  | "session_required"
  /** The computer is signed in to an organization; own HOPs belong to a person (403 `org_scope_unsupported`). */
  | "org_scope_unsupported"
  /** MLPal's records of the key disagree (403 `key_scope_mismatch`). */
  | "key_scope_mismatch"
  /** MLPal cannot say whose key this is (403 `key_scope_unverified`). */
  | "key_scope_unverified"
  /** The key may not act on HOPs (403 `key_scope_insufficient`). */
  | "key_scope_insufficient"
  /** The account is held, suspended or unknown (403 `risk_hold` / `account_suspended` / `account_unknown`). */
  | "account_held"
  /** MLPal could not check the key just now (503 `identity_unavailable`). */
  | "identity_unavailable"
  /** Any other refusal, or a service without the route. */
  | "not_admitted"
  /** MLPal could not be reached, took too long, failed (5xx) or answered something that is not a list. */
  | "unreachable"
  /** The computer's platform address is not MLPal's: the key is never sent there. */
  | "not_mlpal";

/** One of the person's own HOPs: its newest version, by MLPal's upload order. */
export interface MineHop {
  /** MLPal's id of this version (`ohv_…`), for `install_mine_hop`. */
  id: string;
  name: string;
  version: string;
  size: number;
  /** When this version was uploaded (ISO 8601). */
  createdAt: string;
  /** How many versions of this HOP the person has on MLPal (this one included). */
  versions: number;
  /** The version of this HOP installed on this computer from the person's account, when one is. */
  installed?: string;
  /** Why it cannot be installed here (its version is not x.y.z, or the name is taken by another HOP here); absent: it can. */
  uninstallable?: string;
}

export interface ListMineHopsMessage {
  type: "list_mine_hops";
  requestId: string;
}

export interface InstallMineHopMessage {
  type: "install_mine_hop";
  requestId: string;
  /** MineHop.id. */
  id: string;
}

export type MineHopsFrame =
  | { type: "mine_hops"; requestId: string; state: "ok"; hops: MineHop[] }
  | { type: "mine_hops"; requestId: string; state: "unavailable"; reason: MineHopsUnavailable; message: string };

export interface HopInstalledFrame {
  type: "hop_installed";
  requestId: string;
  /** `name@version`. */
  hop: string;
  /** It was installed already, with the same files: nothing was downloaded. */
  existed: boolean;
}

/**
 * - `mine_unavailable`: the install could not reach the person's HOPs (the message is the calm line of its reason).
 * - `mine_not_found`: no version of theirs has that id (withdrawn, or not theirs).
 * - `mine_install_failed`: the download did not match the sha256 MLPal listed, the archive is not a HOP, or the HOP
 *   does not load or cannot take its place here; nothing was installed. The message says which.
 */
export type MineHopsErrorCode = "mine_unavailable" | "mine_not_found" | "mine_install_failed";

/** On a `hops` row (HopInfo): `mine` when this version was installed from the person's own MLPal account. */
export type HopOrigin = "mine";

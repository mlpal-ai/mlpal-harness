/**
 * Approval cards (U3): why the engine asked a person, which answers it takes, and the record of who answered. Additive:
 * a client that reads none of this shows an ask as before, and an engine that sends none of it is read as before.
 */

/** What made the permission policy ask, by the cascade layer that asked. */
export type AskCause =
  /** The session's permission mode asks before this kind of call (manual: every change; cruise: commands, web, tools). */
  | "mode"
  /** The tool puts this call to the person in every mode but recon (a paid call past its threshold). */
  | "always_ask"
  /** A shell command that could reach the person's keys or credentials without naming them. */
  | "protected_reach"
  /** A deny rule the call could not be checked against (a write target the engine cannot read): it is the person's. */
  | "unchecked_rule"
  /** The HOP's safety envelope holds the call at its approval edge. */
  | "safety"
  /** A policy check (a prompt hook) reached no verdict on the call, so its rule was never checked. */
  | "no_verdict"
  /** (W3-A) An author widget asked to run one of its server's tools that is not read-only: the host's own card. */
  | "app";

/** Why a person is asked: engine-made, never from the model. `text` is one plain sentence a client may show as is. */
export interface AskWhy {
  cause: AskCause;
  /** The permission mode the asking policy ran under: on every ask, so a client need not guess it. */
  mode?: "recon" | "manual" | "cruise" | "autopilot";
  /** The rule the ask is about, as written in the HOP or settings (`unchecked_rule`: the deny rule that went unchecked). */
  rule?: string;
  /** `safety`: the envelope's reason code (`needs_approval`, `out_of_envelope`, ...). */
  safetyReason?: string;
  /** `no_verdict`: the policy check that could not decide, by its id. */
  hook?: string;
  /** Set by a host whose permission judge (cruise) looked first and would not run the call unasked: its reason. */
  judge?: string;
  /** One plain sentence for the cause (and mode): the same for every call it applies to. */
  text: string;
  /** What is specific to this call, in the engine's words: what a command could reach, the tool's own reason, the
   *  envelope's detail. The same words the ask's `reason` has carried. */
  detail?: string;
}

/** How far an allow reaches: this call, or this kind of call for the rest of the session (a host-held grant). */
export type AnswerScope = "once" | "session";

/** Who settled an ask, as recorded on the call's `tool_result.answered`: the person, or a session grant they gave. */
export type AnsweredBy = "person" | "session_grant";

/** The record of a person's answer, written on the call's tool_result, so it survives a reload. */
export interface AskAnswered {
  decision: "allow" | "deny";
  by: AnsweredBy;
  scope: AnswerScope;
  /** The verified principal that answered, when the host has one (a workspace's owner; absent on a local CLI). */
  principal?: string;
  /** When the answer reached the engine (ISO 8601, engine clock). */
  at: string;
  /** A denial's reason, as the person wrote it (the agent is told the same). */
  reason?: string;
  /** `scope` "session": what the grant covers, in words ("git commands"), as the card offered it. */
  covers?: string;
  why?: AskWhy;
}

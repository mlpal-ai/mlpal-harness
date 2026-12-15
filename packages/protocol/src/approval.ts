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
  /** Set by a host whose permission judge looked first and would not run the call unasked (an objection, or unsure):
   *  its reason. With it, `text` is the host's sentence for a mode with a review in front of it. */
  judge?: string;
  /** One plain sentence for the cause (and mode): the same for every call it applies to. */
  text: string;
  /** What is specific to this call, in the engine's words: what a command could reach, the tool's own reason, the
   *  envelope's detail. The same words the ask's `reason` has carried. */
  detail?: string;
}

/** How far an allow reaches: this call, or this kind of call for the rest of the session (a host-held grant), or
 *  (0.37.0, `ProjectAllowScope`) this narrow kind of call in this project from now on. */
export type AnswerScope = "once" | "session" | ProjectAllowScope;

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

/**
 * 0.36.0 (capability "standing_allows"): an allow a person gave that still answers asks without asking them, on their
 * own workspace. `session`: an "Allow for this session" answer (`AskAnswered.scope` "session"), held by the serve until
 * the session's engine stops. `rule`: an allow rule in the workspace's own settings (`.yodex/settings.json`
 * `permissions.allow`; a CLI's "always allow" writes one). A HOP's own rules are its author's and are never listed here:
 * a client reads them from `describe_hop`.
 */
export type StandingAllow =
  | {
      kind: "session";
      sessionId: string;
      /** What the grant answers, as the serve keys it (`Bash:git`, a tool name): what `revoke_allow` names. */
      key: string;
      /** What it covers, in words, as the card offered it ("git commands"). */
      covers: string;
      /** When the person gave it (ISO 8601, engine clock). */
      at: string;
      /** The verified principal that gave it, when the host has one. */
      principal?: string;
    }
  | {
      kind: "rule";
      /** The rule as written (`Bash(git push *)`). */
      rule: string;
      /** The settings file that holds it, relative to the workspace root (`.yodex/settings.json`). */
      file: string;
    };

/** 0.36.0: the allow `revoke_allow` takes back. */
export type StandingAllowRef = { kind: "session"; sessionId: string; key: string } | { kind: "rule"; rule: string };

/** 0.36.0: why `revoke_allow` was refused (`error.code`). `allow_not_found`: nothing standing matches it (already
 *  revoked, or the session's engine has stopped); `allow_unavailable`: the settings file could not be read or written. */
export type StandingAllowRefusal = "allow_not_found" | "allow_unavailable";

/**
 * 0.37.0 (capability "project_allow"): "Always allow in this project". The serve offers it on an ask only the mode
 * raised (`AskWhy.cause` "mode"), on its own workspace, for a call it can name with one narrow literal-prefix rule
 * (`Bash(git status *)`, `Edit(src/app.ts)`) that admits the call and names no destructive command; never for a safety
 * edge, an unchecked rule, a call that could reach credentials, a paid call, or on a hosted page. Answered
 * `permission_response.scope` "project", the serve appends `rule` to the workspace's settings file, where it is a
 * standing allow (`StandingAllow` kind "rule", taken back with `revoke_allow`); the answer is recorded with `scope`
 * "project" and `covers` the rule. A client shows it only where its person asked for developer detail.
 */
export type ProjectAllowScope = "project";

/** 0.37.0: what "Always allow in this project" would write, on the ask that offers it (`offers` has "project"). */
export interface ProjectAllowOffer {
  /** The allow rule as it will be written. */
  rule: string;
  /** The settings file it goes in, relative to the workspace root (`.yodex/settings.json`). */
  file: string;
}

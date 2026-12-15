/**
 * U3: why the policy put a call to a person (`AskWhy`), one constructor per cascade layer that asks. The sentence is
 * generic for its cause and mode, so a client may show it as is; what is specific to the call goes in `detail`.
 */
import type { AskWhy } from "@mlpal/harness-protocol";
import type { PermissionMode } from "./engine";
import type { JudgeVerdict } from "./judge";

const MODE_TEXT: Partial<Record<PermissionMode, string>> = {
  manual: "Manual mode asks before anything the HOP doesn't allow.",
  cruise: "Cruise mode runs reads and file edits on its own, and asks before commands that could change something, web requests and connector tools.",
  // Only where nothing confines commands (engine.ts Confinement): inside a sandbox autopilot asks no mode question.
  autopilot: "Autopilot runs on its own. With no sandbox on this computer, a quick review checks each command that could change something, and you decide when it is unsure or has a concern.",
};

/** What a mode runs unasked where a quick review (the host's permission judge, engine.ts judgeRole) looks first. */
const REVIEWED_TEXT: Partial<Record<PermissionMode, string>> = {
  cruise: "Cruise mode runs reads and file edits on its own, and other commands after a quick review",
  autopilot: "Autopilot runs on its own. With no sandbox on this computer, a quick review checks each command that could change something",
};

const withDetail = (why: AskWhy, detail: string | undefined): AskWhy => (detail ? { ...why, detail } : why);

/** A mode's ask with no review in front of it. Where the host's judge reviews, the host words the ask (reviewedWhy). */
export function modeWhy(mode: PermissionMode): AskWhy {
  return { cause: "mode", mode, text: MODE_TEXT[mode] ?? `${mode} mode asks before this call.` };
}

/**
 * A mode's ask that the host's quick review would not clear (an objection, or unsure: a timeout or a failed consult is
 * unsure too), with the review's reason. Host-made: only the host knows its judge looked, and a mode's own sentence
 * (modeWhy) would tell the person the mode asks before every such command when the review runs most of them.
 */
export function reviewedWhy(why: AskWhy, verdict: Exclude<JudgeVerdict, "allow">, reason: string): AskWhy {
  const outcome = verdict === "deny" ? "the review has a concern about this one" : "the review did not clear this one";
  const lead = why.mode ? REVIEWED_TEXT[why.mode] : undefined;
  return { ...why, judge: reason, text: lead ? `${lead}; ${outcome}, so you decide.` : `A quick review looked at this first; ${outcome}, so you decide.` };
}

export function alwaysAskWhy(mode: PermissionMode, detail: string): AskWhy {
  return withDetail({ cause: "always_ask", mode, text: "This tool asks you first for this call, in every mode." }, detail);
}

/** A write to the harness's own configuration (safety.ts PROTECTED_CONFIG): the person's, as a reach for their keys is. */
export function protectedConfigWhy(mode: PermissionMode, detail: string): AskWhy {
  return withDetail({ cause: "protected_reach", mode, text: "This changes the harness's own settings, rules or connectors, so it is asked in every mode." }, detail);
}

/** A containment route on a person's own computer with nothing confining (containment.ts containmentAsk): the person's,
 *  never the judge's. Carried as `protected_reach`, the person-only cause a client already shows, as protectedConfigWhy is. */
export function containmentWhy(mode: PermissionMode, detail: string): AskWhy {
  return withDetail({ cause: "protected_reach", mode, text: "This command can reach past the project, with more rights or with code it fetches, so you decide." }, detail);
}

export function protectedReachWhy(mode: PermissionMode, detail: string): AskWhy {
  return withDetail({ cause: "protected_reach", mode, text: "This command could reach your keys or credentials, so it is asked in every mode." }, detail);
}

export function uncheckedRuleWhy(mode: PermissionMode, rule: string, detail: string): AskWhy {
  return withDetail({ cause: "unchecked_rule", mode, rule, text: "A rule that limits this call could not be checked against it, so you decide." }, detail);
}

export function safetyWhy(mode: PermissionMode, safetyReason: string, detail: string | undefined): AskWhy {
  return withDetail({ cause: "safety", mode, safetyReason, text: "This HOP's safety policy holds this action for a person's approval." }, detail);
}

export function noVerdictWhy(hook: string, detail: string, mode?: AskWhy["mode"]): AskWhy {
  return withDetail({ cause: "no_verdict", ...(mode ? { mode } : {}), hook, text: "A policy check could not decide on this call, so its rule was never checked: you decide." }, detail);
}

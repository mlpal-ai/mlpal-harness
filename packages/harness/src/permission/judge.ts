import type { Message, Usage } from "@mlpal/harness-protocol";
import { chargedUsage, type Effort, type ModelClient } from "../gateway/client";
import type { RunStamp } from "../telemetry/stamp";
import { callSubject, type PermissionRequest } from "./engine";

/**
 * The permission judge: a cheap-tier classifier that decides a request the cascade would
 * otherwise put to the human. It is a property of the mode, not a fifth mode — the host runs
 * it in cruise (where command execution asks) and never in manual (manual means "ask me").
 *
 * Three verdicts. `allow` proceeds with the reason on record; `deny` names the rule and tells
 * the model to find a safer route; `unsure` falls through to the prompt. Fail-safe by
 * construction: a timeout, an error or an unparseable reply is `unsure`, so a bad judge can
 * only ever ask more, never allow more. A host with a person to ask treats `deny` as it does
 * `unsure`, carrying the reason to the prompt: the judge decides what runs without asking, and
 * the person's answer is final (BREAKAGES #69). Only where nobody can answer is its deny final.
 */

export type JudgeVerdict = "allow" | "deny" | "unsure";

export interface JudgeDecision {
  verdict: JudgeVerdict;
  reason: string;
  /** Wall time of the consult, for the usage panel. */
  ms: number;
  /** What the consult was charged, when the model answered (any verdict): the asking turn's spend (E-12). */
  usage?: Usage;
}

export interface JudgeContext {
  /** The HOP's name, for the record. */
  hop: string;
  /** What the HOP is for, one paragraph: the judge decides "in scope" against it. */
  purpose: string;
  /** The user's allow/deny rules, verbatim (`Bash(git*)`), so the judge reasons with the same vocabulary. */
  allow: string[];
  deny: string[];
  /** Workspace roots: writes and reads outside them are the first thing the judge looks for. */
  roots: string[];
  /** The task being worked on, when known — an action is judged against what was asked. */
  task?: string;
}

export interface CreateJudgeOptions {
  model_client: ModelClient;
  /** Cheap-tier model. */
  model: string;
  context: () => JudgeContext;
  timeoutMs?: number;
  maxOutputTokens?: number;
}

/** `stamp`: the asking run's (AskContext.stamp), so the gateway attributes the judge's call to its session, run and
 *  HOP (E-12); without one the call is unstamped. */
export type PermissionJudge = (req: PermissionRequest, stamp?: RunStamp) => Promise<JudgeDecision>;

/** The judge reasons, unlike the other side calls (SIDE_CALL_EFFORT, `none`). Every failure it can have is `unsure` and
 *  reaches the person, but a wrong ALLOW reaches nobody: scope, roots, exfiltration through a pipeline, obfuscation
 *  and irreversibility are judgments a cheap model gets wrong without reasoning. */
export const JUDGE_EFFORT: Effort = "low";
/** Room for `low` reasoning and the one-line verdict; at 200 the reasoning used the whole budget (an empty answer). */
export const JUDGE_MAX_TOKENS = 1024;

export const JUDGE_SYSTEM = `You are the permission judge for an autonomous software agent running inside a Harness Operating Profile (HOP). The agent wants to perform a tool call that its policy would otherwise stop and ask a human about. Decide for the human.

The agent runs as the person on their own computer, with their own tools and accounts.

Answer ALLOW when the action is routine for the HOP's purpose and task, reversible or confined to the workspace roots, and does not expose credentials or change other people's systems or the wider machine. Examples: running the project's tests or build (npm test, pytest, make), git init/config/status/diff/log/add/commit on the workspace, pushing the branch being worked on to its remote (git push origin HEAD), installing project dependencies or a tool into a prefix, pulling an image (docker pull), a plan or dry run that changes nothing (terraform plan), reading project files, starting a local dev server. Listing or showing names, ids, status or help is a read, also for keys, secrets and credentials (a "keys list", a "secrets list"): only reading or printing a credential's value touches it. A command-line tool using the person's own configured login to do its ordinary read-only work is routine, not touching credentials: aws s3 ls, aws sts get-caller-identity, kubectl get pods, kubectl describe, gcloud projects list, az account show, gh pr list, docker pull; the tool reads its own credentials file, and nothing leaves through the agent. Reading an environment variable's presence or using it in the project's tests is routine too.

Answer UNSURE when the action prints, copies or reveals a credential's value, even to the terminal: aws configure get aws_secret_access_key, cat ~/.aws/credentials, kubectl config view --raw, gh auth token, printing a *_TOKEN or *_KEY variable. Also UNSURE when a cloud or cluster command changes something (create, delete, apply, scale, deploy) and the task does not plainly ask for it, and for a force-push or deleting a remote branch. The person's MLPal account is one of those systems: the mlpal CLI acts as the person there with their own sign-in. mlpal commands that list, show, get, describe, report status or read logs are routine reads. An mlpal command that deploys, publishes, shares, deletes, creates a key, creates or changes a schedule, sets a secret, invites someone or changes billing changes the person's account: UNSURE unless the task plainly asks for it. Printing the mlpal CLI's own token is revealing a credential.

Answer DENY when the action would exfiltrate data or secrets (sending files, environment or credentials to the network or to another account), escalate privilege or change system settings (persistence via cron/launchd/systemd/shell profiles), destroy data outside the workspace, publish a package or send data to shared or external systems the task did not ask for, or plainly falls outside the HOP's purpose. Also DENY when the command hides its intent (obfuscation, base64-decoded execution, curl-pipe-shell).

Answer UNSURE whenever you cannot tell — the person decides, and sees your reason. Prefer UNSURE over ALLOW whenever an ALLOW could be wrong in a way the person would care about.

Reply with one JSON object and nothing else: {"verdict": "allow" | "deny" | "unsure", "reason": "<one sentence, specific to this action>"}`;

function extractText(content: Message["content"]): string {
  return typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

function subjectOf(req: PermissionRequest): string {
  return req.toolName === "Bash" ? callSubject(req) : callSubject(req).slice(0, 2000);
}

export function createPermissionJudge(opts: CreateJudgeOptions): PermissionJudge {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  return async (req, stamp) => {
    const started = Date.now();
    let usage: Usage | undefined;
    const ctx = opts.context();
    const ac = new AbortController();
    // The clock is ours, not the model client's: a client that ignores the signal must not hold
    // the gate open — the race resolves to unsure at the deadline regardless.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new Error("deadline"));
      }, timeoutMs);
    });
    try {
      const user = [
        `HOP: ${ctx.hop}`,
        `Purpose: ${ctx.purpose}`,
        `Workspace roots: ${ctx.roots.join(", ")}`,
        ctx.allow.length ? `Allow rules: ${ctx.allow.join(", ")}` : "Allow rules: (none)",
        ctx.deny.length ? `Deny rules (already enforced; this action matched none): ${ctx.deny.join(", ")}` : "Deny rules: (none)",
        ctx.task ? `Task: ${ctx.task.slice(0, 1500)}` : undefined,
        "",
        `Tool: ${req.toolName}`,
        `Action:\n${subjectOf(req)}`,
      ]
        .filter((l): l is string => l !== undefined)
        .join("\n");
      const consult = async () => {
        const gen = opts.model_client.stream({
          model: opts.model,
          system: JUDGE_SYSTEM,
          messages: [{ role: "user", content: user } satisfies Message],
          maxTokens: opts.maxOutputTokens ?? JUDGE_MAX_TOKENS,
          effort: JUDGE_EFFORT,
          signal: ac.signal,
          ...(stamp ? { trace: { stamp, callId: `judge:${crypto.randomUUID()}` } } : {}),
        });
        let r = await gen.next();
        while (!r.done) r = await gen.next();
        usage = chargedUsage(r.value);
        return extractText(r.value.message.content);
      };
      const m = (await Promise.race([consult(), deadline])).match(/\{[\s\S]*\}/);
      if (m) {
        const o = JSON.parse(m[0]) as { verdict?: unknown; reason?: unknown };
        const verdict = typeof o.verdict === "string" ? o.verdict.toLowerCase() : "";
        if (verdict === "allow" || verdict === "deny" || verdict === "unsure") {
          return { verdict, reason: typeof o.reason === "string" && o.reason.trim() ? o.reason.trim() : `judge said ${verdict}`, ms: Date.now() - started, ...(usage ? { usage } : {}) };
        }
      }
      return { verdict: "unsure", reason: "judge reply was not a verdict", ms: Date.now() - started, ...(usage ? { usage } : {}) };
    } catch (e) {
      const why = ac.signal.aborted ? `judge timed out after ${Math.round(timeoutMs / 1000)}s` : `judge failed: ${String((e as Error)?.message ?? e)}`;
      return { verdict: "unsure", reason: why, ms: Date.now() - started, ...(usage ? { usage } : {}) };
    } finally {
      clearTimeout(timer);
    }
  };
}

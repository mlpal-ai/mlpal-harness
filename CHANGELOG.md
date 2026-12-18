# Changelog

## Unreleased

### A host that listens can start the reaper before it listens (2026-12-18)

- `startProcessReaper(hooks?)`: starts the process reaper now instead of at the first command; idempotent, returns
  whether one runs. `ReaperHooks.restarted` is called when a reaper starts again after the one before it ended. Found
  on Windows: a child inherits every inheritable handle, Bun before 1.4 makes its sockets inheritable
  (oven-sh/bun#36936), and the reaper started by the first home script during a page load kept the browser's
  connections; after Bun's idle close the browser reused them and every request to the engine hung. Hosts that never
  call it start the reaper lazily, as before.

### A home block that failed for want of what the host found missing says that need (2026-12-18)

- `HomePython`'s `missing` may carry a `need` (`HomeBlockNeed`: what would meet it). A `.py` run that then fails to
  start or exits non-zero carries it as `ScriptOutcome.needs`, and `HomeResolver` shows the block's `needs` (no
  `error`; the last good block stays, stale) instead of a bare failure. `home.block.refresh_failed` names the needs
  beside the exit code. Found on Windows: with no Python for home scripts the Store's `python3` stub exited 49, and the
  log line and the page said only that; the detail naming the cause reached neither. Protocol unchanged (0.41.0's
  `needs`, which every client that offers `home_needs` draws).

### A HOP's home runs on Windows: the person's trust decides, and a host may name the Python (2026-12-17)

- `homeTrust`: on a platform with no uid (Windows), a `user` HOP is no longer refused before the person's trust is
  read. `vendoredTree` now says why a tree is not vendored as a typed `owner` (`user`, `no_uid`, `unknown`; replaces
  `byUser`), and `no_uid` lets `personTrusted` decide (`why: "person"`, as on macOS; untrusted is `trustable`). Never
  `vendored` without a uid, so pinned interpreters stay off. The trust is the digest of the HOP's files the host
  recorded and checks again before every script; the POSIX owner check, which tells the image's HOP from the person's,
  has nothing to tell on Windows. `uid: null` is the test seam for "no uid". POSIX outcomes are unchanged.
- `HomeScriptRunnerOptions.python` (`HomePython`): asked before each unpinned `.py` script. `{argv}` runs it with the
  host's interpreter and flags instead of `python3` (the HOP's rules still judge the author's `python3 '<path>'` line);
  `{missing}` keeps `python3` and adds what is missing to a failure's detail. `scriptCommand(path, python?)`; without
  it every line is byte for byte as before. Home scripts still run under Git Bash on Windows, whose quoting the
  existing single-quote helper is.

### A home block's cold first run recovers by itself; Try again on a failed block always runs (2026-12-16)

- A block's first run in a resolver that fails slowly (`timeout`, or a non-zero exit or tool error after
  `HOME_LIMITS.slowFirstFailureMs`, 5 s) runs once more at once, and the page hears the second run's block. Mac S6
  build 6: a new mlpal CLI copy's first `mlpal` call took past the mlpal HOP's own 8 s limit; the script exited 1, the
  block stayed failed, and the 60 s floor plus a page that asks only on a person's press left it so. Once per block
  per resolver (`home.block.first_run_again`, counter `home.refresh{outcome=first_run_again}`), so a script that always
  hangs costs one extra run; a quick failure or a refusal (denied, not trusted, no script) is not run again.
- `get_home.retry` (protocol 0.42.0, capability `home_retry`): the block a person pressed Try again on. A block whose
  last run failed (an error, or needs not met) runs now, inside `HOME_LIMITS.rerunAfterMs`; a successful block keeps
  the floor; automatic runs keep it too. The view answers `retry: {block, outcome}`: `started`, `running` (joined),
  `fresh` with `next_at` (when a `get_home` will run it again, for the client to say), or `unknown`. Logged
  `home.block.retry {block, outcome, failed}`. Before, Try again inside the floor did nothing and said nothing.

### The command a turn waits on ends with the engine too (2026-12-16)

- The reaper now holds every command but an `outlives` one. A `plain` command (a foreground Bash call, a hook, a
  verifier outside a sandbox) stays in the engine's process group, so Ctrl-C and a prompt on /dev/tty reach it as in a
  shell, and is registered by pid (`p<pid>`; own-group ones are `g<pgid>`); when the engine ends, the reaper reads the
  process table once and ends the command with everything under it, TERM then KILL 2 s later. Before, a foreground
  command survived an engine SIGKILLed, SIGTERMed or stopped by its stdin closing: nothing ended it but the engine's
  group being ended whole. Windows already registered every command.

### A command outlives no engine killed outright (2026-12-15)

- The reaper (`tools/process-tree.ts`): one small shell per engine, in a process group of its own, holding a register
  on its stdin of the commands the engine started in their own groups (`ownGroup`; on Windows every command but an
  `outlives` one) and has not seen exit. The system closes that pipe when the engine ends, SIGKILL and the OOM killer
  included, and the shell then ends what is still registered: POSIX TERM to each group, KILL 2 s later; Windows
  `taskkill /T /F` and the command's marked Git Bash processes. Before, nothing ended them: the engine's exit path
  never ran, and their own groups were out of reach of whatever ended the engine's (Ctrl-C, a desktop app's group
  kill). Started on the first such command, through Bun's spawn, whose write lands before the next statement (with
  node's spawn a kill right after the spawn left the command unregistered in two of three tries). An `outlives`
  command (a durable monitor) is never registered.

### Protocol 0.42.0: a person's own HOPs on their own computer; the serve's chosen default model; a reviewed ask's words (2026-12-15)

- Capability `hops_mine` (hops-mine.ts), offered by a serve on a person's own computer only: `list_mine_hops` →
  `mine_hops` (one row per HOP name the person uploaded to MLPal, its newest version, or `state: "unavailable"` with a
  stable reason and the serve's own calm line), `install_mine_hop` → `hop_installed`, and error codes
  `mine_unavailable`, `mine_not_found`, `mine_install_failed`. A `hops` row may carry `origin: "mine"`. Additive: an
  older client never asks, and strips the new field.
- `ready.defaultModel` (additive): the model a run that names none runs on, sent when the person started the serve on
  one (`yodex serve --model`). A client names it as the default ahead of the HOP's declared model when the HOP's list
  carries it. Absent: the client keeps its own rule.
- `ready.reviewedModes` (additive): the modes in which the serve's quick review runs commands a mode would otherwise
  ask about (cruise where a judge is on; autopilot too where nothing confines the run), so a client's mode words can
  say so. Absent: no review, or an older serve.
- `reviewedWhy(why, verdict, reason)`: a mode's ask that the host's quick review (the permission judge) would not
  clear, objected or unsure, in the words of a mode with a review in front of it, with `why.judge` its reason.
  `modeWhy`'s sentence stays the mode's without a review. `AskWhy.judge` now covers an unsure verdict too.

### Autopilot keeps the judge where nothing confines it; project settings wait for trust (2026-12-15)

For yodex 0.11.0's no-sandbox default on a person's own computer (the founder's decision of 15 Dec 2026).

- `PermissionConfig.confinement` (`confined` default | `unconfined`): unconfined autopilot asks what cruise would ask,
  with an autopilot `why`. `judgeRole(mode, confinement)` is `reviews` (cruise, unconfined autopilot) or `none`: the
  judge's allow runs a call, its deny goes to the person as a concern wherever one can answer, and a host makes it
  final only where nobody can; `judgeMayAnswer` limits it to a mode's ask and never a containment route.
- Containment routes (`containment.ts`, now with plain words per route): confined autopilot refuses them as before;
  unconfined, `containmentAsk` makes them the person's in every mode but recon (`containmentWhy`, cause
  `protected_reach`), in the policy and in `defaultForMode` for a Shift+Tab raise.
- A Bash deny rule with a pattern on a line the decomposer cannot read (`sudo …`, `eval …`, a shell reading stdin)
  used to be refused as `denied by rule "<the first rule>": undecomposable: …`. Confined, it is still refused, as
  `refused: rule "…" cannot be checked: the rules cannot read what \`…\` would run`; unconfined, it is the person's
  `unchecked_rule` ask with those words. An unchecked rule's ask now replaces a mode's ask too, so the judge can never
  answer it. A headless refusal (`approval required but running non-interactively`) carries the ask's reason.
- The judge's instructions: the agent runs as the person; a CLI using their own login for ordinary reads is routine,
  as are pushing the working branch (`git push origin HEAD`), `docker pull` and a plan or dry run; printing or copying
  a credential's value, a force-push and an unasked infrastructure change are UNSURE.
- `PermissionConfig.confinedOnlyAllow`: where nothing confines commands, the HOP's own allow rules and an in-envelope
  allow admit nothing; the call goes to the person's rules and the mode default (the judge). A HOP written for a
  container (the mlpal HOP's `Bash(*)` and `mutative: [Bash(*)]`) would otherwise run every shell line on a laptop
  with no prompt, no sandbox and no judge. The envelope's park and deny still decide first.
- Cruise's read-only allowance excludes a command that names a DEFAULT_UNREADABLE credential file
  (`namesCredentialFile`).
- `sandbox.mode` is `auto | on | off`; `always` is read as `on`.
- `PROJECT_TRUST_KEYS` (mode, profile, sandbox, allow rules, judge, status line and verify commands, LSP servers): held
  unless `SettingsInputs.projectTrusted(sig)` accepts the held part's hash; `settings.projectHeld` names them.
  `PROJECT_NEVER_KEYS` (auth, gateway, platform, sessionStore, memory.graphUrl, telemetry push, endpoint and headers):
  never read from a project file when the host passes `projectTrusted`, trusted or not; `settings.projectRefused`
  names them. A host that passes no `projectTrusted` (hosted, a workspace pod) reads the file whole, as before.
- The harness's own configuration (`.yodex/`, `.claude/` outside the hops, skills, agents, commands and output-styles
  trees, `.mcp.json`), written by an edit tool, a redirect or a non-read-only command's operand, and `yodex trust` /
  `hooks approve` / `plugin approve` run as a command: a `protected_reach` ask in every mode but recon (which refuses),
  so person-only (`protectedConfigWrite`, `protectedConfigCommand`).
- `localSandboxStarts(platform?, bwrap?, probe?)`: whether `createSandbox` would confine here, with none of its side
  effects; a host picks its default mode by it.
- Windows' sandbox line reads "none on Windows, so commands run as you".

### Protocol 0.41.0: a home block says what it needs, and can be handed a platform read (additive, 2026-12-15)

A HOP's home blocks are its author's scripts, free to read anything: a CLI on the computer, a third-party API, a file.
When what a script relies on was missing, the block failed ("could not be loaded"), or a host switched a HOP's whole
home off by its name. Now the HOP says what each block needs, and the engine says it calmly, per block, on every
surface (protocol `home-needs.ts`).

- `ui.home.blocks[].needs`: `binary:<name>` / `mcp:<name>`, entries of the HOP's own `requires` (the loader refuses one
  that names no entry). `ui.home.blocks[].source`: one platform read from the engine's closed list (`HOME_SOURCES`:
  `usage`), handed to the block's script on stdin as `{source, as_of, data}`; the script never holds a key.
- `HomeBlock.needs` (`HomeBlockNeed`: kind, name, state, the entry's `setup`): the block was not run for these. Not an
  error (`error` absent); the last good block stays, stale, or, with none, the first need's sentence
  (`homeNeedSentence`) is its text fallback, which an older client draws as is.
- `HomeView.sources`: with `trustable`, the platform reads the HOP's home makes with the person's sign-in.
- `describe_hop`'s blocks carry `needs` and `source`. `ServerCapability` gains `home_needs`.
- Harness: `HomeResolverOptions.prepare` (the host checks needs and makes the read before each refresh of a block that
  declares either), `HomePrepared`, and `HomeScript.stdin`.

### Protocol 0.40.0: where the engine runs and whether web search is on, on `ready` (additive, 2026-12-14)

A local `yodex serve --ui` on a laptop had no way to tell its UI that it runs on this computer, or that web search is
off for its runs; the UI showed a cloud workspace and said nothing about web search.

- `ServerCapability` gains `machine`; `ready` gains `machine?: ReadyMachine` (`{where: "local" | "cloud", name?}`),
  `name` the computer's name on a local serve, for display only.
- `ServerCapability` gains `web_search_state`; `ready` gains `webSearch?: ReadyWebSearch` (`{on, reason?}`): whether
  WebSearch and Research are offered to this serve's runs, and a one-line reason when they are not.
- A client honours each field only beside its capability; without them (an older serve) it keeps its own default.

### An assignment that cannot reach HOME leaves a later ~/ as written (2026-12-10)

- A home tilde (`~`, `~/…`) stayed a run-time value after ANY environment change earlier on the line, so
  `TS=$(date …); … && cd ~/workspace` read as `cd <anything>/workspace`, and an anchored deny such as the workspace
  guard's `Bash(cd .mlpal/*)` refused it. Now only a change that may set HOME does that: an assignment, `for` variable,
  `${NAME:=…}` or option-free `export` naming HOME or a variable that picks the code a later shell runs
  (`BASH_ENV`, `ENV`, `PATH`, …), and, as before, every change the matcher cannot read by name (`read`, `declare`,
  `unset`, `printf -v`, arithmetic, `env` with options, a login or rc-reading shell). `envInjected` is unchanged, and
  an assignment before the command itself (`X=1 cp ~/a b`) still keeps its tilde a run-time value.

### Protocol 0.39.0: "Keep live" home blocks; a HOP's trust is of the files the person was shown (2026-12-07)

Additive. A person keeps a chart, tiles or a table from a session on a HOP's home as before (a snapshot), then asks
the host to keep it live; and a HOP's trust names the digest of the files it is for.

- `live-blocks.ts` (capability `home_live`): `make_live {hop, kept_id}` → `live_made {outcome: live | snapshot,
  reason?, message?, version, overlay}`; `trust_live {hop, kept_id, digest}` → `live_trusted`; `LiveRefusal`
  (`live_unavailable`, `kept_not_found`, `kind_not_live`, `source_not_found`, `no_data_source`, `generation_failed`,
  `validation_failed`, `live_busy`); `LIVE_LIMITS` (90 s per make, 2 model attempts, 16 KiB scripts, `15m`).
- `ui-state.ts`: `KeptBlock.live?: {refresh, since}`, written only by the host; `liveEditFault(stored, next)` refuses a
  client that adds or changes one (dropping it turns the block back into a snapshot). Live blocks count toward the 12
  kept; the author's 4 blocks are unchanged.
- `home.ts`: `HomeView.live?: HomeBlock[]` (the person's live blocks, by kept id; `home_update` carries them too);
  `HomeRefreshError` gains `trust_lost`; `HomeBlock.trust_digest?`.
- `hop-install.ts`: the trust offer carries `trust_digest` and `trust_reason` (`new` | `changed`); `trust_hop.digest`
  binds the trust to those files; `hop_changed` when they changed since. Hosts record the trust of a HOP at its
  install (yodex `hop install`), so a HOP is asked about only when its files change afterwards.
- Engine (`display/live-script.ts`): `liveSource` (the kept block in its session and the calls it was drawn from),
  `liveScriptRequest` / `liveRepair` / `parseLiveScript` (the cheap model's brief and its answer, session data wrapped
  as data; a script that reads no file is refused), `guardedScript` (the stored file: a CPython audit hook first,
  which what follows cannot remove: no writes, renames or deletes, no commands, no network, the standard library only
  and never ctypes, reads only under the workspace's roots and Python's own installation, sqlite only read-only; a
  refused act exits `LIVE_GUARD_EXIT` 87), `liveScriptDigest`, `shapeFault` (same kind, columns and row key, tile
  ids and formats, chart marks and encoded fields). `HomeSlots`: two resolvers of one home (the author's blocks, the
  person's live blocks) share the two script slots. A runner's `trust_lost` outcome carries `trustDigest`.

### Protocol 0.38.0: a model switch says its family and its end; another family only on a clear, hard failure (2026-12-06)

The fallback rule: a switch to a model of another family happens only on a clear, hard failure of the main model, never
because it is slow, and the person sees it. Additive on the wire, but the meaning of `model_fallback` changes from one
record per call to one per switch: ship the engine, the host and the clients together.

- `ModelFallbackEvent` gains `family?: ModelFamilyChange` (`cross` when the model answering before the switch or after
  it is of another family than the model asked for), `restored?: true` (the model asked for answered again; `from` is
  the fallback, `code` `restored`) and `childSessionId?` (a sub-agent's cross-family switch, recorded in the parent's
  transcript too, in place of the forwarded `subagent_event`, so the parent's view keeps it after a reload).
- Engine: `gatewayFailureClass(err)` (`outage` | `unavailable` | `upstream` | `slow` | `throttled` | `network` |
  `request` | `policy` | `spend` | `cancelled`), `isHardFailure`, and `modelFamily` / `sameFamily` (Bedrock
  `<region>.<vendor>.` spellings read as the vendor) in `gateway/client.ts`. The failover ladder takes a rung of another
  family only after a hard failure of the main model: a 5xx answer (but 504) or a stream `overloaded_error` after the
  retries, or a model the gateway does not serve (`model_not_found`, `model_unavailable`; not retried). A withheld rung
  is counted (`gateway.failover_withheld`) and logged. Same-family rungs keep the old rule (any retryable failure).
- Trade-off: the gateway opens its stream before the provider answers, so a provider that stalls or times out arrives as
  a generic stream `api_error`. That class (`upstream`) never switches families: it may be slowness. A real outage that
  shows only mid-stream therefore fails the call visibly (after the same family is tried) instead of switching. A typed
  stream `timeout_error`, and a 504 (`timeout_error` on the request), are `slow`.
- The client owns every switch: a request never carries a fallback list for the gateway to act on, and an answer the
  gateway serves from another model (`message_start.model`) is recorded like any switch (`gateway_swap`, with its family).
- `AgentSession` keeps, per model asked for, which fallback answers for it (read back from the transcript in a new
  process; an unreadable transcript is logged and only costs that memory) and records a switch only when that changes;
  `agent.model_fallbacks` (tagged `family`) still counts every call a fallback serves, `agent.model_restored` counts
  returns; the log line and the events channel's `model.fallback` carry `direction` (`away` | `back`), `from`, `to`,
  `code`, `family`.

### Protocol 0.37.0: acceptance criteria, briefs with budgets, "Since you left" and its spoken catch-up, the apps origin, HOP homes and vocabulary (additive, 2026-12-05)

Items 10c (evidence tied to acceptance criteria), 9 (mission control) and 12 (HOP homes) of the UI roadmap, and model-written apps on
an origin of their own, on 0.36.0 (next/harness-2026-12-05d):

- `ServerCapability` gains `criteria`. New module `criteria.ts` (light, no zod): `CriterionInput`, `CriterionWaiver`,
  `CriterionState` (`open` | `met` | `not_met` | `waived`, evidence, note, by, at), `CriterionEvidence` (a ref to a tool
  call, a block or a file, the note ref's shape, `verified` the engine's), `CriteriaSpec`, `CriteriaCounts`,
  `CriterionServed`, `CRITERIA_LIMITS` (12 criteria of at most 200 characters, 8 pieces of evidence), and
  `parseRunCriteria`, `parseCriteriaWaivers`, `readCriteriaSpec`, `foldCriteria`, `criteriaCounts`, `criteriaFallback`.
- `run.criteria` (what "done" means from this turn on; empty clears) and `run.waive` (only a person waives), both
  recorded on the turn's `user` entry (`UserEvent.criteria`, `UserEvent.waived`); an invalid list is refused
  `criteria_invalid` (`CriteriaRefusal`, also in `ErrorCode`).
- `ToolResultEvent.criteria`: the state after a `Criteria` call, render-only, kept whatever the client draws.
- Display kind `criteria` (`HOST_BLOCK_KINDS`, host-owned: Show refuses it), `criteriaDisplaySchema` in the envelope
  union; drawn only for a client that names it in `run.display.kinds`, its text fallback for any other display client.
  `inertFallbackText` is exported from the validate entry.
- `permission_request.criterion`: the criterion the agent said it works toward when it made the call.
- `SessionSummary.criteria`: counts for a session's row ("1 not met"). `HopUiView.criteria` (`HopCriteriaTask`):
  a HOP's default criteria per kind of task, from hop.yaml `ui.criteria`.
- Engine: the `Criteria` tool (`AgentConfig.criteria`: offered only on a session with criteria) refuses `met` without
  evidence it finds in the session, `not_met` without a note, any waiver, and a change to a waived criterion; the loop
  puts a turn's criteria and waivers in the model's context, writes counts on the session record (`SessionRecord.criteria`)
  and names the criterion an ask serves (`AskContext.criterion`).
- `ServerCapability` gains `project_allow` ("Always allow in this project", approval.ts, separate types):
  `ProjectAllowScope` ("project", joined to `AnswerScope`), `ProjectAllowOffer` on `permission_request.projectAllow`
  (the narrow rule the answer writes and its file), offered only on a mode's ask on a workspace's own serve; the rule is
  then a standing allow (0.36.0) and the answer is recorded with `scope` "project".
- Briefs with budgets (W5-M, item 9, additive in `briefs.ts`): `ServerCapability` gains `briefs`. `run.brief`
  (`RunBrief`: a goal and at least one of `BriefLimits` `computeUnits`, `minutes`, `turns`, within `BRIEF_MAX`;
  `spendShownAs`) replaces the session's brief and counts from zero; one not well formed is refused `brief_invalid`.
  The engine checks before every model call (`AgentConfig.budgetGate`): at `BUDGET_NEAR` (0.8) of a limit the budget is
  `near`; at a whole limit the run ends with the new result subtype `budget_paused` (`reason` names the limits
  reached), its work kept. The person answers `budget_response` (`continue`, raising each reached limit by the `offer`
  or by `add`, or `stop`); one for a session whose budget is not paused is refused `budget_not_paused`. The serve sends
  a `budget` frame (`BudgetView`: limits, spent, used, state `within` | `near` | `paused` | `stopped`, reached, offer)
  whenever the budget changes; `SessionSummary.budget` and `session_history`'s newest page carry it. Helpers:
  `briefFaults`, `limitFaults`, `budgetUse`, `reachedLimits`, `budgetFraction`, `budgetState`, `budgetOffer`,
  `limitWords`, `offerWords`, `budgetReason`.
- "Since you left" (W5-M, additive in `catch-up.ts`): `ServerCapability` gains `catch_up`. The `catch_up` request
  (`since`: the person's last look) is answered by a `catch_up` frame carrying a `CatchUp` (`happened`, `waiting`,
  `cost`, their joined `text` via `catchUpText`, `source` `model` | `events`), or null when nothing is new; a `since`
  that is not an ISO 8601 instant is refused `catch_up_invalid`. The serve writes it on the cheapest model it has and
  falls back to a text built from the entries alone.
- Model-written apps on hosted pages and an apps origin of their own (W5-A, additive in `display/app-origin.ts`):
  `decideApp` decides a hosted page as a person's own workspace (the HOP's `ui.apps` alone); `hosted_model_off` stays in
  `APP_POLICY_REASONS` so older envelopes read. `appFrameCsp` and `appFrameHeaders` take an optional embedder
  (`frame-ancestors`, re-checked against `PAGE_ORIGIN`; anything else embeds nowhere). New: `APP_ORIGIN_TEMPLATE`,
  `APP_ORIGIN_LABEL`, `APP_ORIGIN_PARENT_PARAM`, `appOriginOf`, `appOriginFrameUrl`, `appOriginFrameHtml` (a loader
  that takes its one message only from the page's origin) and `appOriginFrameHeaders`.
- Spoken catch-up (W5-S, additive in `spoken-catchup.ts`): `ServerCapability` gains `spoken_catchup`, offered only on
  a person's own workspace while the serve's gateway lists a speech model. `POST voice-catchup`
  (`SpokenCatchupRequest`: exactly one of `sessionId` and `inbox`, optional `since`) answers a `SpokenCatchup` (the
  words as caption `sentences`, at most `SPOKEN_CATCHUP_MAX_CHARS`, and an audio id); `GET voice-catchup/<id>` serves
  the audio with byte ranges, kept `SPOKEN_CATCHUP_TTL_S`. Refusals are `SpokenCatchupFailure` with a
  `SpokenCatchupErrorCode` whose HTTP status matches it.
- HOP-declared homes and vocabulary (W5-H, item 12, additive in `home-authoring.ts`):
  - hop.yaml `ui`: a home block's `size` (`half` | `full`; absent: `defaultBlockSize(kind)`, a table half, else full); a
    block fed by one read-only MCP tool call (`tool: {server, name, args?}`, of a server `requires.mcp` lists) instead of
    a script, answering the same `{kind, spec, fallback, as_of?}`; and `vocabulary` (`object` and `run` as `{one, many}`,
    `verbs.start`, `verbs.ask`). Load errors name the field.
  - Types: `HomeBlockSize`, `HOME_BLOCK_SIZES`, `defaultBlockSize`, `HomeToolView`, `HopNoun`, `HopVocabulary`,
    `VOCABULARY_LIMITS`. `HopUiView` gains `vocabulary` and per block `size` / `tool` (`script` is then absent);
    `HomeBlock` gains `size`; `HomeView` gains `vocabulary`; `HomeRefreshError` gains `tool_error`.
  - `HomeOverlay.sizes` (the person's size per block id), checked by `checkHomeOverlay`: resizing is arranging (needs
    `allow: order`), and a locked block keeps its author's size. `ServerCapability` gains `home_sizes`: a client writes
    `sizes` only to a serve that lists it.
  - Engine: `createHomeToolRunner` / `homeRunner` / `hopMarksReadOnly` (display/home-tool.ts), `HomeResolver.settled`,
    `McpManager.toolReadOnly`.
- Consumers (yodex serve, the web UI) pin 0.37.0; an older client ignores each one.

### Protocol 0.36.0: standing allows (additive, 2026-12-05)

Item 10 of the UI roadmap (approvals with policy), on 0.35.0 (next/harness-2026-12-05b):

- `ServerCapability` gains `standing_allows`: a person sees and takes back the allows they gave that still answer asks
  without asking, on their own workspace (a serve whose connections are other principals' does not offer it).
- Types (`approval.ts`): `StandingAllow` (`session`: an "Allow for this session" grant the serve holds, with its key,
  what it covers, when and by whom; `rule`: an allow rule in the workspace's own settings file), `StandingAllowRef`, and
  the refusals `StandingAllowRefusal` (`allow_not_found`, `allow_unavailable`, also in `ErrorCode`). A HOP's own rules
  are its author's: never listed, read from `describe_hop`.
- Messages: `list_allows` and `revoke_allow` (`allow: StandingAllowRef`), both answered with `allows` (newest first;
  after a revoke, the list without it), or `error` with a refusal code.
- Consumers (yodex serve, the web UI) pin 0.36.0; an older client ignores each one.

### Protocol 0.35.0: apps in a sealed frame (additive, 2026-12-05)

W3-A (DISPLAY-PROTOCOL-v0 §9), merged onto 0.34.0 (next/harness-2026-12-05b):

- `ServerCapability` gains `apps`: the sealed app frame is served at `app-frame` beside the page (`APP_FRAME_PATH`,
  `APP_FRAME_HTML`, `appFrameCsp` / `appFrameHeaders`, `appFrameQuery` / `parseAppFrameQuery`; `display/app-frame.ts`),
  and `app_call` runs an author widget's own server tools (`apps.ts`).
- Types (`display/app.ts`): a new envelope level `app` (`AppDisplay`, `appDisplaySchema`, kinds `APP_KINDS`: `app`, a
  model-written page, and `mcp_app`, an MCP Apps widget of the HOP author's server), its `AppSpec` / `AppCsp` /
  `AppToolResult`, the policy each envelope records (`AppPolicyDecision`, `APP_POLICY_REASONS`, `decideApp`) and
  `APP_LIMITS`. A withheld app carries only its fallback. `DisplayEnvelope` includes `AppDisplay`; it travels beside the
  others and is parsed by its own schema.
- `Show` takes `kind: "app"` (`spec: {html, height?}`, `checkAppShowSpec`) where the run's policy allows one, else
  `KIND_NOT_ALLOWED` with the reason. An app is drawn in the thread: a canvas `placement` or a `replaces` on it is
  dropped with a notice the model reads.
- hop.yaml `ui.apps` (`HOP_UI_APPS`: `none` | `author` | `author_and_model`; absent: both in a person's own workspace,
  and a hosted page never runs a model-written app) and `ui.widget_domains` (per MCP server, the only origins its
  widgets may reach, narrowing what the server declares), carried on `HopUiView`.
- Messages: `app_call` (`AppCallMessage`) answered `app_call_result` (`AppCallResultMessage`): `done`, `refused` with
  an `AppCallRefusal` (`unknown_tool`, `not_for_apps`, `not_allowed`, `too_large`, `unavailable`, `unknown_session`,
  `approval_invalid`, `declined`, `busy`), or `needs_approval` with a single-use `approval_id` that expires after
  `APP_APPROVAL_TTL_S`; the call runs when sent again with the id and the person's decision. A tool the server marks
  read-only runs at once. The approval `AskCause` gains `app`.
- Consumers (yodex serve, the web UI) pin 0.35.0; an older client ignores each one.

### Protocol 0.34.0: voice input, the session's canvas and the person's home, Show `replaces` (additive, 2026-12-05)

One version for two additive changes merged together (next/harness-2026-12-05):

- `ServerCapability` gains `voice_input` (W3-V, `voice-input.ts`), below.
- W3-C, home to session (`ui-state.ts`): three layers kept apart. The author's: `ui.personalise` in hop.yaml
  (`false`, or `{allow?: ("keep" | "hide" | "order")[], lock?: <home block ids>}`; absent allows everything,
  `PERSONALISE_DEFAULT`), carried on `HopUiView.personalise` and `HomeView.personalise`; the engine normalises it and
  refuses a `lock` naming no home block. The person's: a `HomeOverlay` per person per HOP (order, hidden, kept blocks
  as `KeptBlock`). The session's: a `SessionCanvas` beside each session (which side is wide, the thread shown or
  hidden, Undo's pins as `CanvasPin`, seen marks, hidden slots, kept as a board). `UI_STATE_LIMITS` bounds both; `checkSessionCanvas` and `checkHomeOverlay` are the checks.
- Messages: capability `session_canvas` adds `get_canvas` / `set_canvas` answered `canvas`; capability `home_overlay`
  adds `get_home_overlay` / `set_home_overlay` answered `home_overlay` (`overlay: null` resets the person's layer).
  Writes carry `base_version`. New error codes: `ui_state_stale`, `ui_state_invalid`, `ui_state_too_large`,
  `ui_state_full`, `personalisation_off`, `locked_by_author`, `ui_state_unavailable`.
- `Show` gains `replaces` (`display/replace.ts`): the id of an earlier block of this session that this one takes the
  place of. The engine checks the session showed it (and that it is not the block itself; else `VALIDATION_FAILED` at
  `replaces`) and writes the envelope's `replaces: {block_id, revision}`. Reusing a block's own `block_id` is still a
  new revision. A client that draws no canvas shows the replacing block where it was shown.
- Consumers (yodex serve, the web UI) pin 0.34.0; an older client ignores each one.

### voice input (W3-V, 2026-12-04; released in 0.34.0)

- `ServerCapability` gains `voice_input` (`voice-input.ts`): `POST voice-input` beside the page, behind the same cookie
  as `attachments/`, takes one short recording (`VOICE_INPUT_TYPES`, at most `VOICE_INPUT_MAX_BYTES`; a client records
  at most `VOICE_INPUT_MAX_SECONDS`, and may say how long it is in `VOICE_INPUT_DURATION_HEADER`) and answers `VoiceInputText`, or a `VoiceInputFailure` whose `code` says why. The
  serve transcribes with its own gateway credential; the page never holds one. Offered only while the serve can
  transcribe, on the person's own workspace.

### Protocol 0.33.0: an edited image names its parent, the sessions' words (additive, 2026-12-04)

One version for two additive changes merged together (next/harness-2026-12-04):

- `made_by.from` (W2-L, below): a generated image's `made_by` names the one to four workspace images it was made from,
  as the engine read them; a model's `Show` cannot claim it.
- `ServerCapability` gains `session_search` (W2-M, `session-search.ts`): `GET session-search?q=&after=&limit=` beside
  the page, behind the same cookie as `attachments/`, answers a `SessionSearchPage` of the sessions' words (the
  person's prompts and the agent's answers, never tool output), newest session first, each hit naming the person's
  message it belongs to. `SESSION_SEARCH_QUERY_CHARS` (2 to 200) and `SESSION_SEARCH_SESSIONS` (25, at most 50) are
  the serve's bounds. Offered on the person's own workspace only.
- Consumers (yodex serve, the web UI) pin 0.33.0; an older client ignores both.

### media lineage: an edited image names the image it was made from (W2-L, 2026-12-02)

- Protocol, additive (`display/media-schemas.ts`): `made_by` of kind `generated` gains `from`, one to four
  `MadeFrom {media, width?, height?}`: the workspace images it was made from, as the engine read them. Only the engine
  writes it; a model's `Show` input takes `madeByInputSchema`, which has no `from` (`VALIDATION_FAILED
  spec.made_by.from`). Released in 0.33.0.
- `GenerateImage` sets it from its `references` on every path that saves (a call, a resubmit, a recovery, a save by
  job); a resumed call names only the references whose hash its journal recorded, unchanged since.
- A client shows an image made from exactly one other as that image's next version; one made from two or more is a
  new picture. An older client reads `from` as an unknown field and shows the block's fallback until it updates.

### Protocol 0.32.0: the viewer on `ready`, the what-if kind, memory you can see and correct (additive, 2026-12-02)

One version for three additive changes merged together (next/harness-2026-12-02d):

- `ServerCapability` gains `viewer`; `ready` gains `viewer?: ReadyViewer` (`"author"`). Under `principal`, a serve that
  verifies the front's signed `X-Harness-Viewer` claim names the publication's author on that connection's `ready`;
  anyone else gets no `viewer`. A client honours it only beside the capability (an older serve never verified one).
- Display kind `whatif` (W2-N, `display/whatif.ts`): a model the person changes, with its own expression language
  (`whatif-expr.ts`), checks (`whatif-checks.ts`), fallback, the engine's prompt rule, example and Show schema; the
  validate subpath exports the model for a client's one copy.
- Memory you can see and correct (W2-K, `memory.ts`): capability `memory_trace` (a memory tool's `tool_result` carries
  `memory`, what the call read, kept or forgot; the engine marks it) and `memory_correct` (`memory_correct` /
  `memory_corrections`, answered by the serve with its own memory credential).
- Consumers (yodex serve, the web UI) pin 0.32.0; an older client ignores each one.

### Protocol 0.31.0: `SessionSummary.lastEventAt` (additive, 2026-12-02)

- `SessionSummary.lastEventAt?: string` (ISO 8601): when the server last relayed an event of the session's live run,
  a sub-agent's event counting for its parent. Present on live sessions only. A client that is not attached to the
  run (another tab, a scheduled run) can tell a quiet run from a working one from the listing alone.
- Consumers (yodex serve, the web UI) pin 0.31.0; an older client ignores the field.

### Protocol 0.30.0: approvals say why, question forms, eight later block kinds, `ui.detail` (additive, 2026-12-02)

One version for four additive changes merged together (next/harness-2026-12-02): the approval card (U3), forms on
the question tool, the later display kinds with `simulated`, and the HOP's `ui.detail`. Each is described below.
Consumers (yodex, the web UI) pin 0.30.0; an older client keeps working on each one's fallback.

### approval-card: every ask says why, and a person's answer is on record (U3, 2026-12-02)

- Protocol, additive (`approval.ts`): `AskWhy {cause, mode?, rule?, safetyReason?, hook?, judge?, text, detail?}`, one
  cause per cascade layer that asks (`mode`, `always_ask`, `protected_reach`, `unchecked_rule`, `safety`,
  `no_verdict`); `AnswerScope` (`once | session`); `AskAnswered {decision, by, scope, principal?, at, reason?, covers?,
  why?}`.
- `permission_request` gains `why`, `offers` and `grantCovers`; `permission_response` gains `scope`;
  `PendingApproval` and `result.pendingApproval` gain `why`; `tool_result` gains `answered`.
- The policy sets `why` on every ask it makes (`Decision.ask.why`); the loop hands it to the answerer
  (`AskContext.why`), keeps it on a park, and records a person's answer on the call's result when the host marks the
  decision as theirs (`Decision.answer`). A judge's, a hook's or a rule's answer records none.
- `approve()` takes `principal`, recorded on the answer.

### engine-media: an image asks only for money (2026-11-29)

- GenerateImage asks a person only when its estimated cost is over the HOP's threshold (`budgets.imageAskOverCu`)
  or the cost cannot be known before the render. Several images, or hd, are no reason on their own: their cost is
  in the estimate. The protocol keeps those reason values.
- `Tool.preflight(input, signal)` decides the ask before the permission check, once per call:
  - A call the engine prices locally decides at once.
  - One it cannot price asks the gateway's resolve first. A 404, a timeout or a resolve without a usable price is
    "no estimate", and asks.
  - The card then reuses that answer, with no second request.
  - It is skipped for a call the person already approved, and a re-save by job looks nothing up. A failed
    preflight falls back to the synchronous answer, which asks whenever the cost is unknown.
- An image that runs with no card states its size and charge on the step line, as before.
- The gateway's resolve `estimate` (`{cu, cu_max, per_image_cu, basis, output_tokens_per_image}`, or null with
  `estimate_unavailable`):
  - It is parsed strictly. A negative or non-finite number, `cu_max` under `cu`, an unknown basis or a bad token
    count is no estimate.
  - The threshold is compared against `cu_max`; `cu` is shown on the card and, with no card, beside the charge on
    the step line ("0.01 CU (estimated 0.002157 CU)").
  - Null, or malformed, asks, with the gateway's reason in the ask.
  - A gateway that does not send the field: the resolved model's local price decides, or there is none and it asks.
- Any call decided on the resolve, with or without an estimate, renders the model it resolved (`resolved_model`), so
  a router tag cannot pick another (an unpriced one) between the decision and the render.
- The decision is kept with the call (a `tool_preflight` event), so a call parked on its card and approved later
  renders the model the card named.
- An edit has no local price (its reference images may bill too): with no gateway estimate it asks.

### engine-media: a generated image states the size really made (2026-11-29)

- `ImageResult` reads the gateway's optional `size` and `quality` (`AppliedImageParam {requested, applied,
  adjusted}`) and each image's optional `width` and `height`.
- GenerateImage's step line gives the real pixels and, when the gateway adjusted the size, the asked size beside
  them: "media/…/fox-1.png (816×816, asked 256×256, 3.1 KB)".
- The saved file's own header is the source of truth. The gateway's width and height stand in only when the file
  cannot be read.
- An older gateway that sends none of these fields reads exactly as before.
- The approval card can carry what the gateway says the request will make (its image resolve route,
  `POST /v1/images/resolve`):
  - `ImageGateway.resolve` sends only the model, n, size, quality and a count of reference images; never the
    prompt, image bytes or paths.
  - The answer is checked in range: a model tag of 1-120 characters, 1 to n images, positive integer pixels.
    Anything else counts as no resolve. An applied size of null keeps the model and image count, with the size as
    asked.
  - The host pulls the refined detail (`AskContext.resolveAskDetail`) only when it is about to show a person the
    card. A judge or a policy answerer never pulls it, so its decision makes no resolve and no wait.
  - The resolve has a 1.5 s limit (`RESOLVE_TIMEOUT_MS`) and stops with the turn.
  - The answer is carried as `askDetail.resolved: ImageAskResolution {model, appliedSize, sizeAdjusted, width?,
    height?, images}` (protocol 0.28.0, optional).
  - A 404 (an older gateway), a timeout, a network error, a 5xx, a 403 or a 400 leave the card as it was. The
    generation then reports any refusal itself, as today.
- The detail a person was shown reaches the call (`ToolContext.askDetail`). When the render's model, pixels or image
  count differ from it, the step line adds "not as the card said: …".
- Where no card was shown, the result states asked against made in plain words ("asked 256×256") and never
  mentions a card.
- The model named in the result is the render's `routing.resolved_model`; it was read from a field the gateway
  never sends.
- A 502 `image_not_returned`, and a job that fails with that code, is `IMAGE_REFUSED`: the model returned no image,
  nothing was charged, and it is not tried again on its own. An older gateway's 200 with no image keeps
  `IMAGE_NOT_SAVED`.
- For yodex: before sending `permission_request` for a call it shows a person, await `ask.resolveAskDetail?.()` and
  send its result as `askDetail`. Until then the card is today's.
- Each resolve request logs one `image resolve` event, at info, with fixed fields only:
  - `outcome`: `ok`, `not_found`, `refused` (403 or 400), `error` (a 5xx, a malformed answer or a network error),
    `timeout` or `stopped`;
  - `status` when there was an HTTP answer, `ms`, `size_adjusted` and `routed`.
  - Metrics: `image.resolve` and `image.resolve_ms`, both tagged with `outcome`.
  - Never logged: the prompt, the size or model asked, a path, the key or a response body.
  - A lookup served from the per-ask cache logs nothing more.
  - For yodex: pass the engine logger and metrics it gives the session into `createGenerateImageTool({logger,
    metrics})`, as for the Show tool. Without them the event goes nowhere.

### Protocol 0.28.0: media kinds, the arc mark, hop_home and tools_admin in one line (additive, 2026-11-28)

`next/engine-2026-11-28` merges `feat/media-kinds`, `feat/hop-home`, `feat/tools-admin` and `fix/decompose-quoting`
on `main` (1159864), in that order. There is one minor bump, because each branch adds to the wire and nothing is
removed or renamed. The sections below keep each branch's own account. By capability or declaration:

- **Media kinds** (`run.display.kinds` + `run.display.media`): `image`, `image_set`, `audio`, `video` (level
  `block`) and `file` (level `file`). They are offered only to a client that names the kind and declares the media
  types it draws, on a run whose workspace this engine can read. The new error codes are `PATH_*`, `MEDIA_*` and
  `URL_NOT_ALLOWED` for media paths.
- **The arc mark** (`run.display.marks`, `CHART_OPTIONAL_MARKS`): pies and donuts, offered and admitted only for a
  client that names `arc`. A client pinned at 0.27.1, which refuses arc, is never sent one.
- **`source.by`** takes `model`, `engine` (a tool's own block: GenerateImage) and `host` (a HOP's home script, with
  `origin: "home"` exactly then).
- **`hop_home`** (capability): `get_home` → `home`, then `home_update` per block, plus `hop_ref_invalid` and
  `hop_not_installed`. Optional fields:
  - `home.headline`: one line, at most 120 characters, from the HOP's `ui`;
  - `HomeBlock.kind`: chart, kpis or grid, sent before any script finishes. A script printing another kind is
    `kind_mismatch`.
- **`tools_admin`** (capability): the owner's MCP servers and plugins on the wire, with `ToolsAdminErrorCode`.
  Optional `ToolServerVariable.grantedBy: "platform"` marks a variable the image's own pack is granted.
- **`Usage.compute_units_unconfirmed`** (optional): an estimated charge that could not be confirmed, kept apart
  from `compute_units`.
- **`Usage.unpriced_charges`** (optional): how many such charges have no estimate at all (unknown, never zero).
- **`permission_request.askDetail`** (optional, `ToolAskDetail`): a tool's own statement of what an ask will do, for
  the approval card; GenerateImage's `ImageAskDetail` first.
- **The catalog stays `harness.v1/1`.** When `Show` arrived (0.26.8), it introduced the catalog as an additive
  change gated by the client's own declaration (the `display` capability and `run.display.kinds`). The catalog
  then said that later kinds (`log`, `files`) follow inside it, offered to a client only when it names them. Media
  kinds and arc are opt-in the same way, so a client of 0.27.1 sees exactly what it saw before, and no new catalog
  id is needed.
- Engine-only changes (no wire change):
  - `fix/decompose-quoting` (the shell decomposer and later-line meaning);
  - one vendored-tree walk now shared by home trust and plugins (`vendoredTree`);
  - protected names folded in every rule (`foldName`).
- Consumers pin `@mlpal/harness-protocol` 0.28.0 (yodex, the web UI); `ready.engine.harnessProtocol` reports
  0.28.0.

### engine-media: pre-flight B2, the first real image (2026-11-28)

- A presigned result URL's query is opaque. The encoded-slash, backslash and dot-segment checks apply to the scheme,
  authority and path only, since every S3 presigned URL carries `%2F` in `X-Amz-Credential`, which refused every
  real result after its render was paid. The fetch sends the parsed origin and the checked path, then the query
  byte for byte.
- Every scripted gateway in the tests now answers with production-shaped presigned URLs
  (`test/image-gateway-fixture.ts`, fake bucket and account), and its downloads go through the engine's own check.
- A relative media path (a Show, a GenerateImage reference) resolves from the session's folder first, then from the
  workspace root, inside the roots. `MEDIA_NOT_FOUND` names every place it looked.

### engine-media: the image approval card's detail (additive, 2026-11-28)

- `permission_request.askDetail?: ToolAskDetail` is new. Its first variant is `ImageAskDetail`: count, size,
  quality, the model tag submitted (`routed` when "mlpal" leaves the choice to the gateway), destination,
  references, `estimateCu` (absent, never 0, when unknown) and `reasons` (several_images, hd, over_threshold,
  no_estimate).
- `Tool.askDetail(input)` states it; the engine carries it on `PermissionRequest` and `AskContext`.
  `imageAskDetail` and `imageAskReason` share one reasoning, so the card and the ask cannot disagree.

### engine-media: review-media round 3 (needs the same version bump, 2026-11-28)

- R5b: a job's charge is recorded where the engine first learns of it, on any path, once per job.
  - The paths are the original call, a poll on resume and `GenerateImage {job}` after a timeout or a stop.
  - `ToolContext.spend(usage, {once})` records at most once per key across the session's durable record.
    GenerateImage uses `job:<id>`, so saving a job twice never doubles the charge.
  - Only this session's jobs can be saved by id, so the charge lands in the session that made the job.
  - `IMAGE_TIMEOUT` names `GenerateImage {job}`.
- A resume never repeats a submit for a different payer. `GenerateImageDeps.payer` is a host-supplied, non-secret
  fingerprint of the paying user, journalled with the request. On a mismatch the call is `IMAGE_UNCONFIRMED` and
  nothing is submitted.
- An unconfirmed charge with no estimate is counted as `Usage.unpriced_charges` (new and optional), never as 0, and
  its note says the amount is unknown and that the gateway cannot confirm it later.

### engine-media: review-media round 2 fixes (needs the same version bump, 2026-11-28)

- R9: the probe reads and hashes any file in 1 MiB chunks up to the kind's cap. A file over 1 MiB was refused as
  unreadable, so a typical generated image never appeared as a block.
- R8: on macOS the probe opens with O_NOFOLLOW_ANY instead of O_NOFOLLOW (the two together are EINVAL there). The
  hidden-path rule (`.git`, `.mlpal*`) and the protected-write rules (`contentSafetyDeny`: `.git/`, `.ssh/`, …) now
  match on `foldName(path)`: HFS+ ignorable code points removed, NFC, lower case. A name that resolves to a
  protected one on a case-insensitive or normalising file system is protected on every platform.
- R7: a pie's count is what Vega-Lite draws. With nothing aggregated, there is one arc per row. With an aggregate,
  there is one arc per distinct combination of every unaggregated field channel: theta, colour, detail, tooltip,
  order and opacity. That combination is counted on the inline rows only when no transform writes those fields;
  otherwise the rows bound it. Any other channel on an arc is refused. Four new invalid vectors.
- R5:
  - `ToolContext.spend` is now async and durable: a `tool_spend` event, at most once per tool call. A resumed turn
    adds the charges its calls recorded before the engine died.
  - `ToolContext.journal` writes `tool_journal` events. GenerateImage journals what it asked for before submit,
    and the job id as soon as the gateway names it.
  - `Tool.recover` lets a started call reconcile on resume instead of getting the interrupted result. GenerateImage
    polls its journalled job by id, never submitting again, and charges and saves once. With no job id on record
    it says the request may have been made and does not ask again.
  - `IMAGE_NOT_SAVED` names the job. `GenerateImage {job}` saves the same images again with no render or charge,
    for a job this session made, while the gateway still serves its links (one hour after the render; an inline
    result has no expiry). It is never asked as a cost.
- R10: tests use placeholder buckets and hosts only.
- The controller's ruling on a death before the job id is recorded: the idempotency key is the lookup.
  - The journal holds the exact request: model, size, quality, count, the full prompt, the references' sha256, the
    time and the estimate.
  - Within `RESUBMIT_WITHIN_MS` (24 h) of the request, resume submits the same request under the same key, and the
    gateway answers with the original job, or makes it once if it never arrived. The gateway keeps (user_id, key) with
    no expiry, scoped to the user, so a new API key at wake is still inside the window.
  - Past the window, after a changed reference, or on a 409, nothing is submitted. The call is `IMAGE_UNCONFIRMED`,
    naming the time and the estimate, and the estimate is counted as `Usage.compute_units_unconfirmed` (new and
    optional, summed by `addUsage`, outside `StatsUsage`).

### engine-media: review-media round 1 fixes (needs the same version bump, 2026-11-28)

- "Always ask" is a property of the call. `defaultForMode` asks for a call that carries `alwaysAsk`, in every
  mode but recon (which denies it), because a host re-runs it with the live mode. `AskContext.alwaysAsk` makes the
  ask `personOnlyAsk`, so no judge, session grant or Shift+Tab answers it. A `PermissionRequest` hook may refuse
  such a call but never approve it, and a headless run parks it as it parks a safety edge.
- Media probe: the file is opened once, as the workspace's real path joined with the relative path (O_NONBLOCK).
  The kernel confirms no link is on that path: macOS opens with O_NOFOLLOW_ANY, and Linux compares
  /proc/self/fd/N with the path. Any other platform admits no media file. The lexical jail and hidden checks are
  therefore exact. A dev/ino comparison after the open was tried and is not enough, because the stat walks the path
  again. `readMedia` returns the bytes it hashed, and GenerateImage sends those bytes, so a reference is never
  opened a second time.
- `gatewayImages` fetches a result only under a URL prefix in `assetPrefixes`, which the caller supplies; there is
  no default, so with none given nothing is fetched.
  - A prefix is `https://host/path/` with the default port; http and a port are allowed on a loopback host only.
    `parseAssetPrefix` validates one, and a host alone is never a prefix, since path-style S3 serves every bucket
    from one host.
  - A result URL must match a prefix's origin exactly and sit under its path. Before matching, it is refused for
    userinfo, a non-default port, a fragment, a dot segment (encoded too), an encoded slash or backslash, a raw
    backslash, or a path that changes when parsed.
  - Downloads send no credentials and never follow a 3xx. A refusal (`asset_origin`) names the host only.
  - A `data:image/{png,jpeg,webp};base64,` result, the gateway's fallback when its storage fails, is decoded in
    process. It is capped at `DATA_IMAGE_BYTES` (16 MiB) decoded and checked by its encoded length first; its type
    is taken from the decoded bytes, and it is never fetched.
  - Submit and job answers are read with a cap sized for four such images.
  - `loadImagePrices` reads `GET /v1/models/{tag}` pricing.
- GenerateImage:
  - It checks `media/<date>/` before the job: made one level at a time, never through a link, writable, with free
    space for n results.
  - It records the charge through the new `ToolContext.spend` the moment the gateway reports it. This replaces
    `ToolResult.meta.usage`.
  - A paid result it cannot save is `IMAGE_NOT_SAVED`, which names the job id, the cost and what was saved.
  - A poll error backs off until the deadline, and a timeout or a stop names the job, which may still bill.
- The budget ask fails closed: no estimate is an ask. `estimateFromPrices` prices `per_image` models at n × rate.
  A token-priced model, and `mlpal` whenever any model it routes to is token-priced, has no estimate. The default
  threshold is `IMAGE_ASK_OVER_CU` = 0.02 CU; `askOverCu` takes `budgets.imageAskOverCu`.
- Pie slices are bounded with no inference. The colour and detail fields are counted only when they are fields
  of the inline rows that no in-scope transform writes; otherwise the rows after transforms bound the slices.
  Layer-shared encodings count. Two new invalid vectors.
- The arc mark is gated by `run.display.marks` (`CHART_OPTIONAL_MARKS`). A client that does not name `arc` is
  not offered it in the system section, and Show refuses one as `KIND_NOT_ALLOWED`. `ChartCheckOptions.marks` and
  `ShowCheckOptions.marks` default to every mark. The Show tool's schema no longer names arc.

### engine-media: image and image_set kinds in the protocol (needs a protocol and catalog version bump, 2026-11-28)

- `MEDIA_KINDS` (`image`, `image_set`), `isMediaKind` and `DisplayKind`. `BLOCK_KINDS` is unchanged (the wave-1
  kinds).
- A media block carries its file by its workspace path, never bytes or a URL. `MediaFile` is `{path, mime, bytes,
  sha256}`, its type taken from the magic number. `ImageSpec` is `{media, alt, width, height, animated, gps?,
  made_by?}`; `ImageSetSpec` is `{images: 2-8 labelled A-H, chosen?, made_by?}`. The schemas are light
  (`media-schemas.ts`), like the block schemas.
- `checkShowInput` takes the engine's probe facts (`media`) and the client's `formats`, and never touches disk:
  - every fault is joined in one refusal;
  - the new codes are `PATH_NOT_ALLOWED`, `PATH_OUTSIDE_WORKSPACE`, `MEDIA_NOT_FOUND`, `MEDIA_NOT_REGULAR`,
    `MEDIA_TOO_LARGE`, `MEDIA_TYPE_NOT_ALLOWED` (SVG is never an image), `MEDIA_CHANGED`, `MEDIA_UNREADABLE` and
    `MEDIA_DIMENSIONS_TOO_LARGE`;
  - a URL is `URL_NOT_ALLOWED`;
  - a media kind is `KIND_NOT_ALLOWED` unless the client names it, and a type is refused unless it is in
    `formats`.
- A media block's fallback is optional for the model. The engine completes it with one neutralised line per file:
  name, type, size and path.
- `sniffMedia` and `imageInfo` read the type and the sides from a file's head without decoding it: PNG
  (IHDR/acTL), GIF, JPEG (SOFn, EXIF GPS) and WebP (VP8/VP8L/VP8X). The shared vectors are in
  `test/fixtures/display/media-magic.vectors.json`.
- `DisplayCaps.media {formats, save_data?}` is optional, and an invalid one is dropped. `displaySourceSchema.by`
  takes `engine` as well. `DISPLAY_LIMITS.media` holds the caps.
- Envelope fixtures for the UI are in `test/fixtures/display/media/`.

### engine-media: ListModels lists other modalities (W2-1, 2026-11-28)

- `ListModels` takes `operation`: chat (the default, unchanged), `image_generation`, `tts`, `transcription` or
  `embedding`. A non-chat listing names each served model with its provider and pricing tier, and an image listing
  points at GenerateImage. The chat listing says which other modalities are served.

### engine-media: audio, video and file kinds (needs the same version bump, 2026-11-28)

- `audio`: MP3, WAV, Ogg, M4A or FLAC, at most 100 MiB, with an optional transcript and a model-stated
  `duration_s`. No ffprobe in this version: a duration is never probed.
- `video`: MP4, WebM or MOV, at most 500 MiB, with an alt text and an optional poster. The poster is an image,
  checked as one, at most 5 MiB.
- `file`: any regular file (SVG included), at most 500 MiB, as a `level: "file"` download card.
- Types come from the magic number (ID3 or MPEG frame sync, RIFF/WAVE, OggS, fLaC, ftyp brands, EBML with DocType
  webm, %PDF-, PK). Text is valid UTF-8 with no NUL.
- Each kind is offered only for a type family the client's `formats` names. `file` is offered only to a client that
  draws the `file` level.
- The engine's fallback line names each file, and an audio file's transcript follows it.

### engine-media: GenerateImage, an engine tool (WAVE-2 §2, 2026-11-28)

- `createGenerateImageTool(deps)` (`tools/builtin/image.ts`, `hands: "local"`; the host registers it with
  `images: client.images()`). It takes a prompt, up to four reference images by workspace path (PNG, JPEG or WebP
  by magic number, at most 5 MiB each, checked as a media Show's files are), `n` 1 to 4, `size`, `quality`
  (standard or hd), `model` (an `image_generation` model) and `name`.
- It runs on the gateway's images API with the engine's own credential: no command sees it. It submits with
  `wait: false` and the tool-use id as the idempotency key, so a retried call never pays twice, then polls every
  2 s for up to 10 minutes.
- Each result is downloaded (at most 50 MiB, 60 s, its type by magic number) to
  `media/<YYYY-MM-DD>/<stem>-<n>.<ext>`, by a temp file and a `link`, so nothing is ever overwritten.
- The step carries an engine-written `image` or `image_set` block (`source.by: "engine"`, `made_by` with the model,
  prompt and cost). It reaches only a client that draws the kind; any other client gets the text.
- The compute units go into the turn's usage, and so the session's (`ToolResult.meta.usage`).
- Typed errors: `IMAGE_NOT_PERMITTED` (403), `IMAGE_BUDGET` (402 or 429), `IMAGE_REFUSED` (a provider's refusal,
  in its words), `IMAGE_TIMEOUT`, `IMAGE_FAILED`, and the media codes for references.
- `Tool.alwaysAsk` and `PermissionRequest.alwaysAsk`: a call past its threshold is asked in every mode but recon,
  after the deny rules and before any allow. GenerateImage asks for more than one image, hd, or an estimate over
  the HOP's new `budgets.imageAskOverCu` (default 0.05).
- `gatewayImages` and `GatewayClient.images()` hold the HTTP. Downloads send no credential.

### engine-media: Show draws image and image_set from workspace files (2026-11-28)

- `display/media.ts` probes each path a media Show names, from one descriptor:
  - the run's roots after symlinks, and under the workspace root (`PATH_OUTSIDE_WORKSPACE`);
  - no `.git` at any depth and no `.mlpal*` at the root, on the given and the real path (`PATH_NOT_ALLOWED`);
  - O_NOFOLLOW and a regular file (`MEDIA_NOT_FOUND`, `MEDIA_NOT_REGULAR`);
  - the size from fstat before any read (`MEDIA_TOO_LARGE`);
  - the type from the magic number, and the sides from the header;
  - sha256, with the size and mtime checked again (`MEDIA_CHANGED`).
  The protocol's check judges the facts.
- A media kind is offered only where the engine has the workspace's files: a registry that admits `local` hands.
  The client must also name the kind and declare `media` with an image type.
- A media client's Show schema names the kinds and their spec members, with the fallback optional. Every other
  client keeps the schema byte for byte.

### Pie and donut charts: the `arc` mark (2026-11-28)

- A real run ended with "the chart could not be drawn": the grammar refused `arc`. A chart may now use `mark: "arc"`
  with the `theta` channel and `color`, and the mark properties `innerRadius` (a donut), `outerRadius`, `padAngle`,
  and `radius` for a label's distance.
- A pie draws at most `DISPLAY_LIMITS.chartSlices` (12) slices: the distinct values of its colour field, or its rows
  when it has none. More are refused, with the hint to use bars or group the rest as "Other".
- The cost walker costs an arc as a point-like mark. Every other mark still fails closed.
- The model's grammar line names it. Replay: run 2's pie now draws (35 of 48 first time).

### W3-1 hop-home: the HOP-shaped home, first version (needs a protocol minor bump, 2026-11-28)

- hop.yaml takes `ui` (inline or `ui: file:<relpath>`): up to 4 starters (60 characters each) and a home of 1 to 4
  blocks, each `{id, title, script, refresh}` (`profile/ui.ts`). The loader refuses an unknown key, a limit passed, an id
  used twice, a refresh under 5m or over 24h, and a script that is absolute, outside the HOP's directory after links,
  missing, or neither a `.py`/`.sh` file nor executable. `ui` is the HOP's own: a child HOP does not inherit it.
  `describe_hop` carries it as `HopView.ui`. A HOP with `ui` does not load on an older engine (the strict loader).
- `HomeResolver` (`display/home.ts`) answers the cached view at once and refreshes each block whose last attempt is
  older than 60 s, one script per block, at most 2 at a time; a block already refreshing is joined, never run twice. A
  script's stdout, `{kind, spec, fallback, as_of?}`, is checked as a `Show` is (checkShowInput: validateBlock with the
  chart cost walker, the fallback rules, 256 KiB). A timeout (10 s), a non-zero exit, junk, over 256 KiB, a refused
  block, a deny rule or a sandbox reversal keeps the last good block, `stale` with the `error`; a block that never
  resolved shows a valid fallback alone. Last good blocks are kept on disk (`<cacheDir>/<hop>@<version>/<id>.json`). No
  model call. Logs carry ids, codes and sizes only.
- `createHomeScriptRunner` (`display/home-script.ts`) runs a script as a session's commands run: the given ExecPolicy's
  wrap and lease environment, `/bin/bash -c`, its own process group when the sandbox asks; the HOP's deny rules and the
  hard denials judge its command line first.
- Controller ruling (same day): scripts run only for a trusted HOP (`display/home-trust.ts`): builtin, a `--hop <dir>`
  (source `path`), or a `~/.yodex/hops` HOP whose directory, parent, scripts and the directories between are root's and
  not group/other-writable (the workspace image's vendoring), with the engine not running as root. A catalog install
  (the person's own files) and a workspace `.yodex/hops` HOP are not trusted. `HomeResolverOptions.scripts` is
  required; anything but `run` answers the starters, `blocks: []` and `scripts: "not_trusted" | "off"`, and starts no
  process. A run every caller's signal has left is killed (its process group, always its own), `close` kills all, and
  a cancelled run is retried on the next request.
- Review 1 (same day): a `path` HOP is trusted only with `pathNamedByPerson` (the caller's own command line named it;
  default false); a vendored HOP's whole tree is checked, not only its scripts. The disk cache keeps the script's raw
  stdout (`v: 2`) and every read runs `checkHomeOutput` on it as a fresh run does; a file that fails is removed and the
  script runs again. A descendant that leaves the process group can no longer hold a run past its bound (its pipes are
  closed 500 ms after the script exits or is killed). Error codes `hop_ref_invalid` and `hop_not_installed`.
- Round 2 (UI critique, additive, protocol stays 0.28.0): `ui.home.headline` (optional, plain text, at most 120
  characters, the title's rules) is sent as `home.headline`; a block may declare `kind` (`chart`, `kpis`, `grid`,
  `HOME_BLOCK_KINDS`), sent as `HomeBlock.kind` from the first `home` on. A script printing another kind leaves the
  block in its error state, `error: "kind_mismatch"` (last good kept, stale; a cached output of the old kind is
  dropped); `lint --home` fails on it through `checkHomeOutput`.
- Review 2: the `ui` loader's starters, headline and block titles take the display titles' character rule, the shared
  `CONTROL` (now exported from the protocol's wire half), plus no tab or newline: a bidi override or isolate, a
  zero-width space or a BOM fails the load and `yodex hop lint`. A zero-width joiner and a soft hyphen pass, as they
  do in a display title.
- HOP 0.2.9 review T1: a vendored HOP's home script (`createHomeScriptRunner({pinned: true})`, `display/home-isolate.ts`)
  runs an interpreter found only in a root-owned, read-only PATH directory (the file too, the same test as the
  vendored tree, `rootOwnedReadOnly`), by absolute path; Python with `-s -E`, bash with `--noprofile --norc`; `PYTHON*`,
  `NODE_OPTIONS`, `NODE_PATH`, `BASH_ENV`, `ENV`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `LD_AUDIT` and `DYLD_*` removed from
  its environment. None found, or an extensionless executable: `interpreter_not_trusted`, nothing started. The deny
  rules judge both the author's line and the pinned one. NOT closed: the commands the script starts (`mlpal`) still
  resolve from the session's PATH, a person-writable CLI in the workspace image, as every agent CLI call does; the
  closure is a root-owned CLI in the image plus a pinned PATH for vendored scripts (recorded follow-up).
- Protocol: capability `hop_home`; `get_home {requestId, hop?}` → `home {requestId, hop, starters, blocks}`, then
  `home_update {hop, block}`; `HomeBlock`, `HomeView`, `HopUiView`, `HOME_LIMITS` (`home.ts`); a display's `source.by`
  may be `host`, with `origin: "home"` exactly then.

### tools-admin (T-1, T-3): tool sources on the wire, secret references, web sign-in, plugin plans (2026-11-28)

- Protocol (additive; needs a version bump at merge): capability `tools_admin` and its messages in
  `protocol/src/tools-admin.ts`, joined to `ClientMessage`, `ServerMessage` and `ErrorCode`.
- `McpManager.setSecretResolver`: a header value carrying `${MLPAL_SECRET_<NAME>}` is resolved through the host's
  resolver at connect and never env-expanded; an unresolvable one fails that server's connect naming the secret only
  (`mcp/secret-refs.ts`).
- `startWebLogin` (`mcp/web-login.ts`): OAuth code + PKCE with the redirect on the client's page and a state the login
  chose; a saved dynamic registration for another redirect is not reused. `StoredOAuthProvider` is exported.
- R51: Grep and Glob show only files that resolve inside the roots (a workspace symlink to `~/.yodex` or `~/.ssh` was
  followed by the JS fallback and not checked on rg's output; rg now runs with `--null`). `~/.yodex/mcp-auth` and
  `~/.yodex/person-secrets.json` join `DEFAULT_UNREADABLE`. Protocol: `auth.header.value` (stored by a serve with a
  local store), `set_secret` / `secret_saved`, `tool_sources.secrets`, `ToolServerHeader.present`, four error codes.
- REVIEW-1/2: `treeSha256(Sync)` (the image's tree_sha256), `vendoredTree` and `vendoredPackHashes` (R52, a fixed
  root-owned path), `McpManager.setReferencePolicy`, the bound `SecretResolver`; commands naming the home's
  `.yodex` in any spelling are refused in every mode (except `YODEX.md`, `AGENTS.md`); masking covers encoded forms
  and background/monitor/inbox notices, and OAuth tokens saved later; Skill and Lsp keep to the roots.
- `planPack` (`plugins/plan.ts`): a staged pack's plan (skills, agents, stdio programs, remote servers, the hooks
  module, ignored directories) and a sha256 over the plan and every file. Refuses a manifest path or link leading
  outside the pack, unusable pack or server names, a string `mcpServers` and a url with credentials.

### A literal ~/ is the command's own home again (2026-11-28)

- In an otherwise literal word, a leading `~` that bash expands to `$HOME` (a bare `~`, or `~` before an unquoted
  `/`) is read as written, as production's engine read it, so `cp ~/.yodex/…/run_cases.py evals/` no longer asks.
- This holds only while nothing could change HOME first: no environment change earlier on the line, and no
  assignment or env-changing wrapper (`env`, `sudo`, `su`, `doas`, …) earlier in the command. `~user`, `~+`, `~-`,
  a quoted slash after `~`, and a tilde in a glob or with an expansion stay run-time values. A quoted tilde stays
  literal.
- Checked by generation against bash 3.2.57 and 5.2.21: every word is now as strict as production's engine or
  stricter. Two words differ from bash on both engines alike: an assignment-like argument (`X=~/x`) is still read
  as written, as the ruling keeps.
- The 0.2.8 table: 0 opened, unchanged.

### What a line defines for a later one, and escapes the decomposer does not decode (2026-11-28)

- In `$'…'`, an escape outside the decoded table makes the line opaque: `\x{HH}`, `\u`, `\U`, `\c` before a
  non-letter, an unknown escape, and a byte past ASCII. Bash decodes some of these, and versions differ on others.
- A definition that changes what a later word means is opaque, as a function definition already was:
  - an `alias` definition;
  - `shopt … expand_aliases`;
  - `enable` with arguments;
  - `hash -p`;
  - `set` with an option other than errors, tracing, noglob, noclobber or pipefail.
  `set -euo pipefail`, `set --`, `unalias`, `alias` listing and `shopt -s nullglob` are unchanged.
- A line that sets a variable choosing the code a later command runs (PATH, BASH_ENV, LD_PRELOAD, DYLD_*,
  NODE_OPTIONS, PYTHONPATH and the like) still runs as before. Its commands are matched by name by every gating
  entry, but a readOnly entry never admits them (`codePathChanged`).

### The shell decomposer reads words as bash passes them (2026-11-28)

- Permission classes, deny rules and approval entries now see the words bash will actually run:
  - `$'…'` is decoded: the simple escapes, `\nnn`, `\xHH` and `\cX`, and a NUL ends the string. An escape that
    bash versions read differently (`\u`, `\U`, `\c` before a non-letter, a byte past ASCII) is a run-time part.
  - `$"…"` is read as double quotes.
  - Inside double quotes a backslash escapes only `$`, backtick, `"`, `\` and a newline.
  - Adjacent pieces and line continuations form one word.
  A differential test against `/bin/bash` (400 seeded lines) holds this.
- A part bash knows only at run time is kept as written, and is any value to a deny-side pattern anchored at the
  command (`globOverlap`). Such parts are expansions, substitutions, arithmetic, unquoted glob or brace words, and a
  leading `~`. So `mlpal mcp $V srv` meets `mlpal mcp delete*`. A pattern that starts with `*` keeps the exact
  reading, since a run-time part could supply any text.
- The reading before this one stays a deny-side form (`legacy`), so no deny, approval or gating entry fires less.
- A line with ANSI-C or locale quoting is never auto-approved (`refusesAutoApproval`), records no plan and gets no
  kube grant.
- As the command name, quoting or an expansion is still opaque.

### No password lookup unless a local sandbox confines a command (yodex pod-paths-spy, 2026-11-28)

- `resolveSandboxSpec` used to look up the real home at once (E-16; `lookupPasswdHome` runs `/usr/bin/id -P` or
  `getent passwd`). It now defers the lookup until the spec's `~`-relative denials (`filesystem.unreadable`,
  `filesystem.protected`) are first read, which is when a confined command is wrapped.
  - A host that configures a sandbox but runs its commands elsewhere (hosted, with remote hands) execs nothing for
    it. So does an engine with none.
  - A non-absolute `realHome` is still refused at once.
- The lookup still runs a command: under Bun (1.3.14) `os.userInfo()` answers from `$HOME`, so it cannot see past a
  throwaway home, which is the case E-16 exists for. Node reads the passwd entry; Bun does not.

### One engine line again: main and next/ws merged; protocol 0.27.1 (additive, 2026-11-28)

- `main` now holds both lines, with both histories kept:
  - its own 25 commits: the sandbox and hosted-stack work (E-11, E-12, E-15, E-16, E-17, E-26, E-54/E-55, R18,
    R21, R22);
  - `next/ws-2026-11-27`'s 99, which production has run since 16 Nov: incognito, concurrent sessions, session
    archive and listing, the hosted-skill work, `run.memory`, `undeclaredArgs`, the spend codes and the policy check
    with no verdict.
  The display protocol is in once.
- Protocol 0.27.1 is greater than both lines: main's display twin was 0.27.0 and never published; `next/ws` is 0.26.8,
  in production.
  - Every capability and field of both lines is kept, and nothing is removed or renamed, so the change is additive
    for a client of either line.
  - The numbers each line gave its changes stand: 0.26.1 to 0.26.6 and 0.26.8 from `next/ws`, 0.26.7 from `main`.
- Where both lines changed the same code, the merge keeps both behaviours:
  - toolClasses entries take `next/ws`'s tool grammar (#72: digits and `-` in a tool part, MCP names compared
    canonically) and its `consequential` class, together with main's Bash readings (E-11: a readOnly entry is read
    as an allow, the gating classes as a deny);
  - main's narrower allow-rule grammar gives way to #72's;
  - the profile check for Bash patterns reads `consequential` too;
  - Bash runs in `next/ws`'s resolved working directory (`shellCwd`) under main's own process group (R22i);
  - an ask carries main's stamp and spend sink and `next/ws`'s no-verdict.
- Consumers pin `@mlpal/harness-protocol` 0.27.1 (yodex, the web UI). `ready.engine.harnessProtocol` reports 0.27.1.

### An agent can show a typed block, with a text fallback always; protocol 0.26.8 (Harness UI Next P1, additive, 2026-11-27)

- First released as 0.26.8 on `next/ws`: the next patch after 0.26.6, skipping main's 0.26.7. Main's twin numbered it
  0.27.0 and never published it.
- On the merged line there is one copy, with `next/ws`'s `Show` argument declaration (`Tool.declaredArgs`), so the
  argument-reading rules judge it.
- Protocol (`display/`, DISPLAY-PROTOCOL-v0 §2–5): `DisplayEnvelope` (a `TextDisplay` or a `ChartDisplay` /
  `KpisDisplay` / `GridDisplay` block of catalog `harness.v1/1`), its zod schema `displayEnvelopeSchema`, and
  `ToolResultEvent.display?`: render-only like `diff`. Every envelope carries a complete `fallback.text`.
  `DisplayCaps` on `run.display?` (`parseDisplayCaps` at the server's edge; unknown fields, levels and `a2ui`
  versions dropped) and the
  capability `display`. A run without `run.display` is served exactly as before.
- `checkShowInput(raw, {kinds})`: the `Show` tool's input, checked before any client sees it. A refusal lists every
  fault, in the input's order (`errors`, at most 10, `omitted` counting the rest; `error` is the first, the primary that
  counters count), so one repair can fix them all; validateBlock's refusals carry the same fields. Show lists the
  faults to the model in its error. Each fault is a `DisplayError {code, path, message, hint}` (`DisplayErrorCode`: `FALLBACK_MISSING`, `FALLBACK_TOO_LONG`,
  `FALLBACK_UNINFORMATIVE`, `KIND_UNKNOWN`, `KIND_NOT_ALLOWED`, `HOST_OWNED_KIND`, `VALIDATION_FAILED`,
  `URL_NOT_ALLOWED`, `EXPRESSION_NOT_ALLOWED`, `SPEC_TOO_LARGE`, `ROWS_OVER_LIMIT`, `TOO_MANY_BLOCKS`,
  `SOURCE_UNKNOWN`, `RETRY_EXHAUSTED`, `VALIDATION_INTERNAL`). A refusal after the fallback passed carries the fallback, so it can be shown
  while the model repairs.
- `validateBlock(kind, spec)`, the check engine and client share: `chart` on the §5.2 Vega-Lite subset as a strict
  allowlist at every depth (every object of a mark, channel, axis, legend, scale, sort, bin, condition, predicate,
  transform, param, selection, title and resolve is checked key by key, every number bounded: `tickCount` ≤ 100,
  `maxbins` ≤ 200, `width`/`height` ≤ 4,000, a band step ≤ 200; a transform has exactly one op key and only that
  op's keys); inline `data.values` only; no URL anywhere, data included; anywhere outside the data rows `expr`,
  `signal`, `*Expr`, a selection's `on`/`clear`/`toggle`/`translate`/`zoom` and a custom `formatType` are
  `EXPRESSION_NOT_ALLOWED`, and `url`, `href`, `from`, `lookup` are `URL_NOT_ALLOWED`; no `calculate`, expression
  filter or `test` string; `layer` ≤ 8, top-level `vconcat` ≤ 2; 5,000 rows after
  `fold`, 50,000 cells, 12 series; the top-level `$schema`, `config` and `usermeta` dropped), `kpis` (≤ 8 tiles),
  `grid` (≤ 2,000 inline rows, typed columns, a unique `row_key`). Notes (`source`, `assumption`, `caveat`) ride the
  envelope. The fallback is 40–8,000 characters of markdown (CommonMark with tables) that does not only point at the block and, for these
  kinds, states a number; `fallback.table {from: "rows"}` appends up to 20 rows as a GFM table.
- The model's fallback is checked structurally and stored neutralised (`inertFallbackText`): any `<` that could open
  HTML (a tag whatever follows its name, a closing tag, a comment, CDATA, a processing instruction, an autolink) and
  any image (inline, reference, collapsed, shortcut) are refused, as is any link reference definition (any `]:`,
  however the definition is written) and an inline link to anything but http(s) or a relative path; and whatever the
  checks miss is inert by construction: every `<` is stored as `&lt;`, every `![` as `&#33;[`, every `]:` as
  `]&#58;`, and an unsafe inline link loses its syntax; table cells never form `]:` either. Fallback text is markdown
  (CommonMark with tables). Clients render it with raw HTML disabled, load no images, and follow only http(s) and
  relative links. The engine stores it neutralised (HTML-significant characters entity-encoded, image syntax and link
  definitions defused), so a client that renders it with HTML enabled is still safe. A client that cannot render
  markdown shows it as it is, after decoding the entity codes.
- No stored character reference decodes to a control character (UI review R1): in the fallback, table cells and
  headers, and refusal text, the `&` of a numeric reference (decimal or hex, any case, leading zeros, with or without
  `;`) to a CONTROL character or to no scalar value, and of a named reference outside a short list of printable ones,
  is stored as `&amp;`; the reference then shows as written. References to printable characters stay, `&#60;`
  included (never markup in a markdown renderer; a plain-text client shows the character). Neutralised at store time
  rather than refused: legitimate references (`&#8212;`) keep working and no repair is spent.
- One cost walker (UI re-review N2): `chartCost(spec): ChartCostCheck` (`{ok: true, estimateMs}` or `{ok: false, code:
  "TOO_COSTLY", path, message, hint?}`), exported; validateBlock calls it on an otherwise valid chart and a client calls
  the same function before compiling, so no cost rule lives anywhere else. It counts rows after every fold, costs every
  window op by its class (incremental; median, quartiles and distinct, whole partition only; ci0/ci1 bootstrap; min/max
  rescan over a frame whose start is bounded, an open end counting to the partition's edge), sums windows across
  transforms and views, caps point-like marks (`chartMarks` = 15,000 rows x views) and holds the whole estimate to
  `chartCostBudgetMs` = 400, calibrated with Vega 6.4.0 / Vega-Lite 6.5.0 in Bun. `chartWindowOpRows` is now 100,000
  (in line with the budget). Vectors: `test/fixtures/display/chart-cost.vectors.json` (the review's four specs among
  eight refused, six accepted; `{"$rows": n}` expands to n rows).
- chartCost (review 5): bootstraps are charged wherever they appear (an aggregate's ci0/ci1, a channel's aggregate or
  sort op, an errorband or errorbar with extent "ci": 0.12 ms per group per field); aggregate ops, filter, bin,
  timeUnit and stack are charged; an aggregate reduces rows to its groups (1, or the product of its groupby fields'
  distinct values in the inline data), and a channel aggregate reduces the marks drawn, binned channels by maxbins,
  so honest summaries (7 labelled bars over 5,000 rows) are no longer refused. The walker fails closed: an op,
  transform, mark or shape with no cost entry, or views deeper than 3, are TOO_COSTLY with the path; the cost tables
  are exported from cost.ts and a test holds them to the grammar.
- Provenance is verified when it can be, never a gate (first real-model run: Haiku 5.5 cited the command line). A
  source in `sources`, or a note's `ref.tool_use_id`, that is a tool call id of this session is verified as before; a
  tool name called exactly once since the person's last message is mapped to that call and verified; anything else
  no longer refuses the block: a `sources` entry becomes a source note (`kind: "source"`, its words as `text`,
  `verified: false`), a note keeps its text and loses the id (`verified: false`), and an unusable value (control
  characters, over 300 characters, empty) is dropped, never echoed. The model reads a one-line `SOURCE_UNKNOWN`
  notice; counters `display.sources {state: verified|mapped|unverified|dropped}` and
  `display.notices {code: SOURCE_UNKNOWN}`. Only a call whose result came back without an error before the assistant
  message holding the Show verifies (by id or by name; review 5): a call in the same message, or a failed one, proves
  nothing (`DisplayHistory.verifiableIds`; `foldDisplayHistory(entries, showToolUseId)`). No envelope change: `Note.verified` already tells a client which sources
  were checked. The Show description and the grammar ask for sources in words, an id only if the model has it
  verbatim; `sources` entries and `ref.tool_use_id` have no length rule (ids are no gate).
- chartCost is conservative by construction (review 6): after any transform but a filter, nothing the inline data said
  about fields is used (a window, bin, timeUnit or stack may write over a field), so groups count as rows; a
  `bin: "binned"` channel groups by its values. The review's five specs (24.6 s, 6.2 s, 1.3 s, 1.3 s, 320,000
  marks) are refused vectors. `test/display-cost-vega.test.ts` draws a seeded sample of 24 random accepted charts
  with the real Vega when `DISPLAY_COST_VEGA_DIR` names a node_modules holding vega and vega-lite, and holds each to
  3 x its estimate (worst seen: 0.97 x; skipped otherwise).
- The built package loads in Node (review 6): a two-entry `bun build` emitted entries Node could not import
  ("Export 'blockRows2' is not defined"). `scripts/build.ts` bundles `src/index.ts` alone and writes the `./validate`
  subpath as a re-export of the root bundle's validation names (read from `validate.ts`, so it cannot drift);
  declarations still come from tsc. `test/build.test.ts` runs the build into a fresh directory and imports both
  entries in a plain Node process, checking they give the same functions.
- Revisions stay unique across a restart (review 6): `foldDisplayHistory` also reads the displays settled on run
  results, so the next Show of a block settled `fallback_only` takes the revision after it.
- A quantitative or temporal colour on a mark drawn per row (point, tick, rule, text, rect, bar) is a scale, not
  series, so a 52 x 7 heatmap of 97 values is accepted (review 6, O5); on a line or area, which Vega-Lite splits by
  colour, it still counts.
- Provenance (review 6, O3): without the Show's id (or before its message is stored) the record freezes at the last
  assistant message that called tools, so a sibling call never verifies; a Show's own result verifies no source.
- The tolerant JSON reader makes a `"__proto__"` key an own key, as `JSON.parse` does, instead of setting the
  object's prototype, so the reserved-name check sees it (review 6, O2).
- The grammar the model reads states what review 6 found it guessing at: a fallback table is for a grid or a chart,
  every drawn mark counts toward the mark limit, and the cell and input-size limits (5,512 characters in all, up
  from 5,389).
- Every refusal and text-only outcome the model reads from Show ends with one line: "The person sees the text
  version: in your answer, do not mention the display, a rejection or a redraw." (run 2: two of three fallback
  answers talked about "the display rejected the spec").
- A refusal of a `spec` that arrived as a JSON string starts with one line, "Send spec as a JSON object, not a
  string.", before the fault (run 2: every Haiku string was malformed); a valid JSON string is still parsed.
- A chart spec with no `vl` but Vega-Lite's own top-level keys (mark, encoding, layer, data, transform) is taken as
  the `vl`, with a notice to the model, then validated as usual (run 2); beside a `vl`, such keys are still refused.
- Show's input schema types `spec` (run 2: Haiku sent it as a JSON string in 7 of 34 calls, every one malformed,
  because the schema declared it unknown): one object with each kind's members named, two levels deep (chart `vl`
  with its top-level keys, `encoding.x`/`y`, `layer` views; kpis `tiles`; grid `columns`, `rows`, `row_key`). One
  object with per-kind optional members, not a union per kind, because Google's function declarations take no
  oneOf; the whole schema keeps to the providers' common subset (a literal is a one-value enum, not `const`). The
  validator stays the authority. 2,821 characters before, 6,573 after.
- Axis labels are costed (review 8): a nominal or ordinal x or y axis charges 0.015 ms per label (its distinct values)
  in each view that draws one. 7 independent ordinal axes of 5,000 labels (0.8 s) and 5,000 labelled bands are now
  over budget.
- A row that lacks a field counts as one more value of it when the walker counts groups (review 8: Vega groups it
  under undefined; 12 sparse fields made 2,500 groups the walker saw as 1, and 128 views took 16.6 s). The
  property test's generator emits sparse rows and groupings over them.
- The cost walker never infers a reduction (review 7 ruling; every hole in reviews 5 to 7 was one). Rows and marks
  are the input rows times every multiplier, except through a whitelist stated in `cost.ts`, each with its vectors:
  W1 an aggregate transform grouped by plain fields, W2 a channel aggregate (and a composite mark's implicit one)
  when every other field channel is plain and no channel has a condition, W3 path and impute counts from plain
  fields, W4 a fold's key. A boxplot's outliers count as points.
- Cut from the chart grammar, each refused in one line that says what to do instead: `ci0` and `ci1` everywhere
  (window, aggregate, channel aggregate) and `extent: "ci"` (compute the interval upstream and draw its low and
  high fields: an errorband with y and y2); a `sort` with an `op` (sort by a channel, `"-y"`, or by
  `{field, order}`); a `field` in a `condition` (encode the field on the channel; a condition sets a value).
  `DISPLAY_LIMITS.chartWholeFrameOps` loses ci0 and ci1. The grammar the model reads says so.
- The property test's generator emits sorts, value conditions, tooltip lists and up to 2 x 8 layered views.
- chartCost costs the channel options that change how many marks are drawn (review 6, R1, found by the property
  test's grammar): a line or area splits into a path per value of color, opacity, size, strokeDash or detail (order
  on an area), each path a mark; a stacked area or line imputes every x value per path (an area split by a
  window-written detail took 1.2 s at 500 rows, 18.9 s at 2,000, and was accepted); a layer's shared encoding is
  costed in each of its views. A fold's key keeps its known distinct count, so a line per folded measure stays
  cheap. A 200-chart local run of the property test: worst 1.6 x the estimate, slowest 331 ms.
- Light and heavy halves (the web UI's bundle budget): `display/wire.ts` (envelope and block schemas, catalog, error
  types, caps, settleDisplays) never imports the chart grammar or the cost walker; `display/validate.ts`
  (validateBlock, blockRows, chartCost, checkShowInput and the Show input, the fallback input) is also a subpath
  export, `@mlpal/harness-protocol/validate`. The package root still exports both, so nothing else changes. A test
  walks the source imports and fails if chart.ts, cost.ts or blocks.ts is reachable from wire.ts.
- Teaching the kinds (neither model used kpis; Haiku never tried grid): the grammar section opens with when to pick
  each kind (kpis for 2 to 6 headline numbers, grid for rows to scan or sort, chart for a trend or a comparison) and
  its smallest valid spec (`KIND_EXAMPLES`, held to validateBlock by a test), says the answer's sentence comes first
  and the block's table is not repeated in prose; the tool description says the same in three sentences. Size, the
  description + the Show schema + the section for a web client: 6,182 characters (~1,550 tokens) before, 5,389
  (~1,350) after.
- Normalised, not refused (the replay's most common remaining causes): fallback.table columns that are not fields of
  the rows are left out (none left: all columns); `fallback.table: null` is no table; a grid's `row_id` is its
  `row_key` (refused only when both are given and differ), and a missing `row_key` is the first column whose values
  are unique. Each is one "Note:" line the model reads (`ValidShow.notices`). A string spec that is not valid JSON
  and an unknown mark property stay refused, with messages that state the fix. No security or cost rule changed.
- A block left repairing when its run ends (real-model run, E3): the engine settles it on the run's result,
  `ResultEvent.display?` (spec §2.2's reserved carrier), as a `fallback_only` text envelope on its last fallback,
  counted `display.repair{outcome=abandoned}`; `settleDisplays(messages)` (protocol) reads a session written before
  the same way. The harness's `createShowTool` returns a `ShowTool` (a Tool with `settle()`).
- Every stage in the first refusal (real-model run): the fallback's table is checked against the rows even when its
  text is refused, and the engine's block limits (TOO_MANY_BLOCKS) join the input's faults, so a later stage's fault
  never first appears on the retry.
- Arguments as JSON strings (real-model run, E4): Show parses an object-typed argument sent as a JSON string once
  (spec, spec.vl, fallback, notes, placement, sources; each at most the input's byte limit). A string that is not
  valid JSON is refused saying so and where it breaks ("spec arrived as a string that is not valid JSON (expected ','
  or ']' at 3709); send it as an object"), and every wrong-type fault names the type that arrived.
- Review 5 optionals: a `<` reference followed by what starts a tag (`&#60;script`) is defused too; CONTROL also
  covers U+061C, U+180E, U+2028/2029, U+2060-2064 and the tag characters U+E0000-E007F (in line with the web UI);
  an envelope's note `ref.tool_use_id` is at most 128 characters on output; envelope strings other than the fallback
  are plain text that a client never entity-decodes (documented).
- Chart cost (UI review R2), new code `TOO_COSTLY`: a window with median, q1, q3, ci0, ci1 or distinct takes frame
  [null, null] (`DISPLAY_LIMITS.chartWholeFrameOps`); a frame bounded at both ends runs at most
  `chartWindowRowsTimesSpan` = 1,000,000 rows x span; all windows of a chart at most `chartWindowOpRows` = 200,000 rows
  x ops (folds above a window count). Measured with Vega 6.4 in Bun on 5,000 rows: a cumulative median 3.6 s, a
  distinct over +-2,500 2.7 s, min/max over +-2,500 330 ms, sum or mean over +-2,500 under 100 ms, twenty windows about
  100 ms. The model's grammar names the rule. No other allowed transform is quadratic (joinaggregate, loess, regression
  and density are refused).
- Invisible characters that reorder or hide text (bidirectional marks, embeddings, overrides, isolates, the zero-width
  space, the BOM) count as control characters: refused in model text, stripped from engine text; the zero-width
  joiner and non-joiner stay. A protocol-relative link (`//host/...`) is not a relative path.
- What reaches a terminal or a markdown renderer from block data is inert: control characters (terminal escapes)
  are refused in the fallback text, in grid cells and in every chart string and field name; each appended table cell
  is stripped of escapes and controls, cut at 120 characters, every markdown- and HTML-active character
  backslash-escaped and autolinks broken, so a cell is never an image, a link, HTML or an escape. A refusal's
  message, hint and path, which quote the model's names, are made inert the same way.
- Inherited names are never rules: every key lookup is own-property (Maps for rule tables, `Object.hasOwn` on the
  model's objects), so `constructor`, `toString`, `valueOf`, `hasOwnProperty` and the rest are unknown keys like any
  other; every Object.prototype name (and `prototype`) is refused as a key anywhere, data rows included, and as a
  field, transform output or grid column name. A check that
  throws anyway is `VALIDATION_INTERNAL` (new code), naming only the exception's class: `checkShowInput` and
  `validateBlock` never throw, and Show turns a store failure the same way, so the fallback is shown and the repair
  counted.
- Bounds before any walk (`checkBounds`, iterative): a Show input or a spec is at most 32 levels deep and 100,000
  values, else `SPEC_TOO_LARGE` with the path; checked after the block_id and the fallback, so the fallback is shown
  and the repair counted. A 100,000-deep input is a typed refusal, never a stack overflow.
- Vectors per validator (`test/fixtures/display/*.vectors.json`), each refusal naming its code and path. A golden
  per first-wave block (`test/fixtures/display/golden/`: the Show input, the envelope the engine emits, the fallback
  as a markdown snapshot), the chart being prototype 11's Ridgeline 2P projection.
- Engine: `AgentConfig.display?: DisplayCaps` (the host passes `run.display`). When the client draws blocks (level
  `block`, catalog `harness.v1/1`, one of its kinds: `resolveDisplay` gives a policy), the session offers the builtin
  `Show` tool (hands `pure`, read-only) on a view of the host's registry (`ToolRegistry.withTools`: the host's
  registry is unchanged, its late tools, deferral and hands restriction hold through the view), and the catalog's
  grammar for those kinds joins the system prompt (`displayInstructions`). Any other declaration (text only, the
  terminal's text and file) and none are byte for byte as before (a golden recorded on 9ede1ea). Showing a block
  later, on another surface, for a session a text client started is out of scope for v0.
- `Show` checks its input with `checkShowInput`, then that cited tool calls exist in the session (`SOURCE_UNKNOWN`),
  12 blocks a turn and 200 revisions a block (`TOO_MANY_BLOCKS`). The model reads one line (`Shown fig-2 r1 (chart)
  on the canvas.`); the step's `content` is that line and the complete fallback, so a pinned UI and the terminal show
  the fallback. A refusal is a tool error `{error, block_id, path, message, hint, attempt}`; while the model repairs,
  the person sees the fallback (a `text` envelope, `repairing`). A second failure of a block in a turn is
  `RETRY_EXHAUSTED` and always ends the block `fallback_only`, on that attempt's fallback, else the last valid one of
  the turn, else a plain sentence that it could not be shown; a third call is refused unseen. A `repairing` envelope
  still latest once its run has ended is final (documented on `textDisplaySchema`). Revisions are folded from the store at each call (after rewinds), so they survive a new engine;
  the envelope is persisted with the tool result and replayed by `load_session` unchanged; the model's replay never
  carries it.
- `ToolResult.meta.display` and `meta.displayText` (the step's display string when it is not what the model reads).
  Both pass the secret redactor like the rest of a result: the display string, and every string in an envelope.
- Telemetry, content-free: counters `display.emitted {level, kind, source}`, `display.validation_errors {code, kind}`,
  `display.repair {outcome: attempted|repaired|exhausted}`, `display.fallback_shown {reason: validation}`,
  histogram `display.bytes {level, kind}`; log lines `display shown` / `display refused` with id, kind, level,
  revision, bytes, code and attempt only. A kind outside the catalog is labelled `other`.

### Live gateway tests run only when asked (E-27, 2026-11-20)

- `test/live.ts`: the two tests that call the real gateway (`GatewayClient live`, `ModelRegistry live`) run only with
  `YODEX_LIVE_TESTS=1` and a `YODEX_API_KEY`. Before, a key in the shell was enough, so a plain `bun test` in an
  operator's shell spent on the operator's key.

### The permission judge's call is the asking run's: stamped, and in its usage (E-12, 2026-11-20)

- `AskContext` carries the asking run's `stamp` and a `spend(usage)` sink. `PermissionJudge(req, stamp?)` sends the
  stamp as the call's trace (W3C `baggage`: session, run, HOP), so the gateway attributes the judge's call to the run,
  and returns `JudgeDecision.usage` (any verdict the model answered with). A host that adds it through `spend` makes it
  part of the turn's `result.usage` and run.completed tokens. Before, the judge's call carried no session metadata
  and was in no run's usage (harness-e2e p2: −14.6 % CU).
- `chargedUsage(result)`: a model call's usage with its compute units, one definition for the loop and the judge.

### The bwrap refusal hint scopes the fix to bwrap (E-15, 2026-11-20)

- Where the kernel restricts unprivileged user namespaces (Ubuntu 24.04+:
  `kernel.apparmor_restrict_unprivileged_userns=1`), the sandbox's refusal no longer tells the operator to turn the
  restriction off for every program (`sysctl …=0`). It gives one line that installs an AppArmor profile granting
  `userns` to the bwrap it found and nothing else (`bwrapAppArmorProfile`, `bwrapAppArmorInstall`;
  `/etc/apparmor.d/yodex-bwrap`), the profile the harness-e2e workbox runs as `bwrap-e2e`.
- The profile is offered only for a bwrap whose real file and directory are root-owned, writable by no group or other
  and not by the user (`bwrapTrust`): a grant to a binary the user could replace would be the user's. It names the
  real path, with AppArmor's glob characters escaped. Otherwise the hint says why no profile is offered.

### Which sandbox confined a run is on the record; protocol 0.26.7, telemetry d11.9 (E-17, additive, 2026-11-20)

- 0.26.7, not the next patch: `next/ws` already numbers 0.26.1–0.26.6 (0.26.1 is a parked call's tool and arguments,
  5aa0430). Carry this change onto `next/ws` when the lines merge; its numbers stay as they are.
- Protocol: `SandboxRecord {platform: seatbelt|bwrap|remote|none, filesystem, network, required, template?, reason?}`
  and `SystemInitEvent.sandbox?`. `filesystem`/`network` are the local OS sandbox's modes, null unless it confines;
  `template` names a remote sandbox's; `reason` says why `none` as a code (`SandboxNoneReason`: `off`, `missing`,
  `cannot_confine`, `unsupported`; `Sandbox.unavailable` carries it), never the refusal text. Before, only the
  stderr notice said which sandbox ran, so a grader or a parity table had to scrape it.
- `sandboxRecord(local, remote)` (sandbox module) builds it from the host's sandbox and remote hands.
- `AgentConfig.sandbox`: the host's record rides the session's `system/init` (streamed and persisted) and
  `run.completed`. Telemetry contract d11.9: `payload.sandbox`, verbatim, absent when the host did not say. The
  memory ingest accepts d11.9 (`contract_at_least`) and drops the field until its allowlist names it.

### A confined run cannot write what the harness or git later runs (rulings R22, R22b–R22e, 2026-11-20)

- A sandboxed agent could write, inside its workspace, files a later session or the person's own git loads or runs
  with the person's authority. Under every writable root the spec now keeps read-only (empty under a read-only
  filesystem; instruction files such as AGENTS.md are not included, editing them is sometimes the task):
  - `SandboxSpec.filesystem.protected` (`PROTECTED_IN_ROOT`): `.gitattributes`, `.yodex`, `.claude`, `.mcp.json`,
    `bunfig.toml` (E-56: an engine started from source there runs its `preload`).
  - `SandboxSpec.filesystem.gitDirs` (R22b): `.git` whole, except an allowlist of what ordinary git work writes
    (`gitEntryWritable`: `objects`, `refs`, `logs`, the index, `packed-refs`, HEAD and the other pseudo-refs and
    message files, lock files, rebase and sequencer state, gc's own files). A deny list had missed `commondir`, which
    points git at another directory's config and hooks. `config`, `hooks`, `info`, `commondir`, `modules`,
    `worktrees` and any name not listed are denied, so add, commit, branch, log, stash, rebase, cherry-pick and gc
    work, while `git init`, `git config`, `git remote add`, submodules and worktrees do not in a confined run (`gc`
    warns that it cannot refresh `.git/info/refs`).
- seatbelt: the denies follow every allow; `.git` is denied whole (the node too), then its allowlist is allowed.
- bwrap: `.git` is bound onto itself and each entry ordinary work does not write is bound read-only (a `.git` that is
  a file, read-only whole); an existing protected path is bound read-only.
- R22d: bubblewrap cannot stop a path that does not exist from being created without creating it in the workspace,
  so the sandbox leases every command a scan (`snapshotProtected`, `revertCreated`): a protected path, or a `.git`
  entry ordinary work does not write, that was absent before the command and present after is removed.
  `ExecLease.release()` answers what was removed; Bash, background tasks and a command verifier report the command
  as failed and name it (`revertedNotice`), a command hook logs it.
- R22c: `ExecPolicy.writeDenied(path)` for the Write and Edit tools, which run in the engine: a protected path or
  anything inside `.git` is refused, symlinks resolved, compared case-folded always (macOS volumes are
  case-insensitive).
- R22e: of a tool home only the cache or store is writable (`~/.bun/install/cache`, `~/.cargo/registry`,
  `~/.cargo/git`, `~/.local/share/pnpm/store`), never `~/.bun`, `~/.cargo` or pnpm's home, whose bin directories are
  on the person's PATH. A global install from a confined run fails.
- R22g: `objects` and `index` are writable, so a confined command could leave an index entry whose path is
  `.git/config` (git will not add one, but will check one out: the person's `git checkout -- .` then writes it and
  their next `git status` runs what it names). After every confined command, on both platforms, the sandbox reads
  each root's index with git (inside the sandbox, nothing a configuration names enabled) whenever it changed since it
  was last clean, and rewrites it without the entries `namesDotGit` catches: `.git` in any case, with the characters
  HFS+ ignores, NTFS's trailing dots, spaces and `:stream`, or the short name `git~1` (`sandbox/git-index.ts`). The
  command is reported as failed with the entry named, as for R22d.
- R22i: a process a confined command put in the background outlived the command and the checks made at its end.
  bwrap now unshares the PID namespace, so the command's stragglers die with it. Under a sandbox (`ExecPolicy.ownGroup`)
  Bash, a verifier and a command hook run their command in its own process group and kill the group when it returns
  (seatbelt has no PID namespace). Background tasks keep running by design, so the R22d and R22g checks also run for
  everything still running whenever the host asks (`ExecPolicy.check`: on a BashOutput read, before the host's own
  git, and in `close()`), and a durable monitor is watched from its start (`ExecPolicy.watch`). R22d stays
  attributed: a protected path that appears while nothing of ours runs is never touched. `onReverted` tells the host.
- R22f: the code-bearing files of the person's tool homes are protected too (`PROTECTED_IN_HOME`), also where the
  home's cache is writable: gradle's init scripts and `gradle.properties`, Maven's settings and `~/.mvn`, uv's
  installed tools and `~/.local/bin`, the npm, yarn, pnpm, pip and cargo configs, `~/.bunfig.toml`, git's global
  config, the ssh, docker, kube and aws configs that name a helper program, and the shell start-up files. Caches stay
  writable (`~/.gradle/caches`, `~/.m2/repository`, `~/.cache/uv`, the npm and pnpm stores, `~/.cargo/registry`).
  The R22d scan watches only the paths a command could create (under a writable directory).
- A command that fails on a path this policy keeps read-only (`git init`, `git config`, `git remote add`, a submodule
  or worktree command) gets a line saying it has to run outside the sandbox, by the person or with `--no-sandbox`
  (`ExecPolicy.explain`, `protectedWriteHint`); the Write and Edit refusal says the same.
- A run nothing confines is unchanged.

### Helper processes take the run's sandbox (E-54, E-55, ruling R21, 2026-11-20)

- A language server, a command verifier, a local command hook and a stdio MCP server were spawned as plain children
  with the engine's environment, whatever confined the run. Each runs code the agent can write (rust-analyzer runs
  `build.rs` and proc-macros, a verifier runs the tests, a server is resolved in the workspace), so a sandboxed agent
  could run its own code unconfined, with the keys the sandbox scrubs.
- Each now takes the run's `ExecPolicy`, what Bash spawns through: `LspManagerOptions.exec` / `LspClientOptions.exec`,
  `CommandVerifierOptions.exec`, `CommandHookOptions.exec` (a hook run here; a `runner` is unchanged), and
  `McpManager.setStdioHost(localProcessHost(exec, cwd), applies)` for the stdio servers the host says are defined in
  the workspace (ruling R21a: one the person configured outside it is the person's tool and starts as before; R21b:
  `setStdioHome` starts such a one in its config file's directory, never the workspace, when the host says so). The child
  is spawned through the sandbox's wrap with its scrubbed environment; a stdio server keeps the SDK's safe set and
  its declared variables. Without an exec each spawns exactly as before; the host decides (yodex: when the run is
  confined).

### A confined sender never reaches an unconfined session (E-26, ruling R18, 2026-11-20)

- A sandboxed run's `SendMessage` could post to (or wake) a session whose commands nothing confines, which then acted
  on the message outside the sender's sandbox. Now a host that says its runs are confined (`PeerToolsDeps.confined`)
  reaches a live session only when that session runs confined too, and a session that is not running only through
  `PeerToolsDeps.confinedWake` (a resume that must itself run confined, decided before the mail is posted). Otherwise
  the send is refused with the reason and nothing is posted or left queued. Steering the session's own agents is
  unchanged, as is every send from an unconfined host.
- `SessionRecord.sandbox` (`seatbelt`, `bwrap`, `remote` or `none`): which sandbox confines the session's current
  (else last) run. The loop writes it from `AgentConfig.sandbox` when the session starts and corrects it when a later
  run's differs; absent means none ever did. `runsConfined(record)` reads it. A store that drops the field makes its
  sessions unreachable from a confined sender (fail closed).

### A quoted Bash rule matches the command it names (E-11, 2026-11-20)

- Rules are matched against a command's words with the shell's quotes removed, so a pattern written the way a user
  copies the command (`Bash(python3 -c 'import x')`) matched nothing: a quoted allow fell through to the mode (or the
  judge), a quoted toolClasses entry left the command `unknown`, and a quoted deny never denied.
- Deny side (a deny rule, an approval entry through `ruleMatch`, a mutative or destructive class): the pattern matches
  as written or as shell words (`normalizeBashPattern`: the decomposer's own quote removal, single-spaced), every `*`
  a wildcard (`bashDenyMatcher`). Widening a deny is safe.
- Allow side (an allow rule, a readOnly class; ruling R19, security-first): a pattern with any quoting (`'`, `"` or a
  backslash) matches only the command written identically (`bashAllowMatcher`, `bashAsWritten`). The line's text is
  compared, runs of blanks outside quotes aside; never a dequoted form, with no wildcard, and only when the line runs
  that one command. So `Bash(rm "*")` admits `rm "*"`, never `rm *`; `Bash(rm 'a b')` never `rm a b`;
  `Bash(rm -rf "$PWD/dist")` never `rm -rf $PWD/dist`. A miss falls to the mode, as every quoted allow did before. A
  pattern holding a line break, a substitution, `${…}`, `$'…'` or `$"…"` admits nothing. An allow without quoting is
  matched as it always was (single-spaced, `*` the wildcard, over the dequoted words). Every refusal of auto-approval
  is unchanged.
- `bashPatternNotes(profile)`: the Bash patterns a HOP writes differently from how the matcher reads them, for
  `yodex hop lint`; `identical` marks an allow-side pattern with quoting, `matchedAs` the one command text it admits.
  It also takes a run context's `approvals.require` (read as a deny is), which yodex checks where an assignment's
  approvals enter the engine: a HOP has none for lint to read.

### The sandbox's credential denials also cover the real home under a throwaway `$HOME` (E-16, 2026-11-20)

- `resolveSandboxSpec` expands every `~`-relative denial (`DEFAULT_UNREADABLE` and a HOP's `denyRead`) against both
  `$HOME` and the invoking uid's password-database home, so a host
  that runs the engine under a throwaway `$HOME` (an eval harness, a wrapper) no longer leaves the operator's
  `~/.aws`, `~/.kube`, `~/.ssh` keys and the rest readable inside seatbelt or bwrap. A `~`-relative `allowRead` lifts
  the run's own path only; an absolute one lifts the real home's. Writable caches stay under `$HOME`. When the two
  homes are the same nothing changes. Only narrows a HOP's locked policy.
- The real home is read with no environment input (`lookupPasswdHome`: darwin `/usr/bin/id -P <uid>`, Linux `getent
  passwd <uid>` else `/etc/passwd`, empty environment, 2 s limit, once per process). Under Bun `os.userInfo()` answers
  from `$HOME` and `$USER`, so it cannot be used (review round 2). A failed lookup fails closed to `$HOME` alone and is
  logged `sandbox.real_home_unknown {reason}` through the new `logger` option, never thrown. An explicit `realHome`
  must be absolute (null: none).
### A prompt hook that gets no verdict is not an allow (2026-11-14)

- A `prompt` hook (a cheap model judging an event against a rule) returned no result, the same as "do not block",
  whenever its model's answer was empty, cut off, not a verdict, or the call failed (an error, a timeout, a gateway
  401/429/5xx): a policy check that could not decide let the call run. With `maxTokens: 200` a reasoning model often
  spent the whole budget reasoning (the gateway counted 57 of 98 gpt-6-luna calls at 200 answering no text in a day).
- Now a verdict is a JSON object whose `block` is a boolean; anything else is `HookResult.noVerdict`
  (`{hook, reason: empty | cut_off | unparsable | error}`) with a sentence for the person in `reason`, and one
  structured warn line, `prompt hook: no verdict` (hook, event, reason, and a gateway failure's status and code;
  never the answer, the event or an error's text). The hook keeps its own deadline, as the permission judge does.
- What the loop does with it: on PreToolUse, a call that may change something becomes an ask carrying
  `AskContext.noVerdict` (the policy's own ask gains the check's reason; a deny stands); with nobody to ask it is
  denied, the denial naming the check; a read (a read-only tool, a read-only shell line) stays the policy's to decide,
  so harmless reads never start asking. On UserPromptSubmit the prompt is rejected with the check's reason. On Stop and
  the observational events it changes nothing (a block there refuses nothing).
- `personOnlyAsk(ask)`: a §10 safety edge or a no-verdict ask, which no judge, session grant or mode raise may answer
  for the person.
- The hook's output budget is 1024 (`PROMPT_HOOK_MAX_TOKENS`), room for a reasoning model to answer; a model that does
  not reason stops at its answer.
- Every small side call now sends `effort: "none"` (`SIDE_CALL_EFFORT`): the prompt hook, the compaction summary and
  condensed tool output, the start-rung classifier, suggestions, asides and the watcher. The
  gateway reads a missing effort as the model's default, never `none`, so the caller says it. It rides as
  `output_config.effort` on the gateway's Anthropic wire; the gateway (live `fd421b3`, from `687b79b`) maps it per
  model: OpenAI `reasoning.effort: none` (gpt-6-luna and gpt-5.6-luna list `none`), Anthropic thinking off where the
  model has a `none` rung, the lowest rung otherwise (Opus 5.5 `low`, Gemini 3.5 Flash `minimal`), dropped for a model
  with no lever (Haiku 4.5). The main loop keeps the session's own effort.
- The permission judge alone reasons: `JUDGE_EFFORT = "low"` with a 1024-token budget (`JUDGE_MAX_TOKENS`, was 200).
  Its failures already reach the person as `unsure`; a wrong ALLOW reaches nobody, so it gets reasoning, and the room
  for it (`low` at 200 would be cut off into `unsure`).
- Doubt is a no verdict too: the hook's prompt asks for `{"block": null}` when the model cannot tell whether the rule
  applies (it used to say "when in doubt, do not block", a clean allow), read as reason `unsure`. On UserPromptSubmit
  a doubt does not refuse the person's prompt (it would refuse the same text every time); a failure still does.
- `hooks.prompt.no_verdict` (PromptHookOptions `metrics`): one count per no verdict, tagged `reason`, `event`, `hook`,
  and a gateway failure's `status` and `code`.
- PermissionRequest hooks are told (`noVerdict` on their input), and a park for an undecided check carries the mark and
  its sentence (`pendingApproval.noVerdict`, `detail`), so the approval card says which check went unchecked.
- The hook stops with the session's interrupt (`HookContext.signal`), and the loop asks nobody about a turn cancelled
  while its check ran; a malformed model result is a no verdict, never a throw the engine would drop as no result.

### Protocol 0.26.6: a policy check with no verdict, on the card and on a parked call (2026-11-14)

- `PolicyNoVerdict {hook, reason: empty | cut_off | unparsable | unsure | error}`. `permission_request.noVerdict`: the
  ask is answered per action, and no client-side session rule may answer it. `pendingApproval.noVerdict` and
  `pendingApproval.detail` (on the `needs_approval` result and on `PendingApproval`): the held call's undecided check,
  and why it was held in words. Additive: a 0.26.5 client ignores them.

### The permission judge reads a listing as a read (BREAKAGES #69, 2026-11-14)

- The judge denied `mlpal mcp keys list` as "credential-store information the HOP explicitly protects": its ALLOW
  examples said nothing about listings, and the HOP's deny rules (on the person's `~/.mlpal` sign-in) read as a
  policy to extend. The system prompt now says listing or showing names, ids, status or help is a read, also for
  keys, secrets and credentials, and only reading or printing a credential's value touches it; the context names the
  deny rules as already enforced, with this action matching none.
- The module doc states the host contract a served engine now keeps: with a person to ask, a deny is carried to the
  prompt like unsure; the person's answer is final.

### A tool rule cannot silently match nothing: MCP server names are canonical (BREAKAGES #72, 2026-11-14)

- An MCP server's tools are named `mcp__<server>__<tool>` with the server's `-` kept (`mcpToolPrefix`). A HOP that
  spelled them with `_` (`mcp__cascade_planner_tools__decide_order` for `cascade-planner-tools`) had every
  tool-specific rule match nothing: deny rules, allow rules, `tools.include`, and the `destructive` class that must
  ask every time. A tool name now also matches when the canonical forms agree (`tools/tool-name.ts`): in the server
  part `-` and `_` are one character (and a character a tool name cannot hold reads as `_`, as the prefix writes it).
  The match as written still counts, so a rule only ever gains calls (a glob whose `*` spans the server/tool
  boundary, `mcp__*send-alert`, keeps every call it matched). The tool part is never changed. Deny rules, approval
  entries (P7), allow rules and `safety.toolClasses` all match this way.
- An allow rule's tool part takes digits, `-`, `.` and `:` (`mcp__s3-tools__list`): before, such a rule did not parse
  and was inert, so no tool of a hyphenated server could be allowed at all. **Such allow rules, in a HOP or in a
  person's settings, now admit the calls they name.** Allow rules still name one tool (no `*`). A toolClasses entry
  `Tool(pattern)` takes the same characters, and a bare `mcp__<server>__*` entry classes every tool of that server.
- Two servers that would share tool names (`a-b` and `a_b`; `plugin:a:b` and `plugin_a_b`; `a*b` and `a_b`) are
  refused, and so is a server whose canonical name holds `__` or starts or ends with `_` (`my--tools`, `x-_y`, `a-`):
  its tools could be read as another server's. `McpManager.connect` refuses it (`mcp server refused: tool names
  collide`, the status error says why); a disconnected server is forgotten, so the other spelling may connect after
  it. The loader refuses a HOP declaring such servers. So the equivalence never makes a rule name another server's
  tools.
- The loader checks every tool rule against the servers the HOP declares (`requires.mcp`, `processes.mcp_stdio`, and
  `memory` when it sets `requires.memory`; `toolRuleIssues`, `profile/tool-rules.ts`): a `safety.toolClasses` entry
  naming an undeclared server refuses the load (a class that matches nothing fails open); an allow/deny/include entry
  naming one, an allow that cannot parse, or `mcp__<server>` with no tool is a load warning. `yodex hop lint` fails on
  every one, and warns (an `advisory` issue) on a class `Tool(pattern)` entry on an MCP tool: it reads only the call's
  `command` or `path`.
- Compatibility: no load result changes for any `hop.yaml` on any mlpal-hops branch. The infra, infra-ro and status
  HOPs name `mcp__gmail__*` and `mcp__memory__memory_write` in `permissions.allow` and declare both servers, so they
  load and lint clean. A HOP whose safety class names an MCP server it does not declare no longer loads. A rule that
  matched a call before still matches it.

### Grep with ripgrep on PATH no longer waits on stdin (2026-11-13)

- Grep ran `rg` with no path, and execFile's stdin is always a readable pipe, so rg searched stdin and every call ended
  at the 20 s timeout as "the tree is too large". It went unseen because no image or laptop had rg on PATH (the JS
  fallback ran). Grep now names `.` after `--`; the `./` that puts before each path is taken off, so rg's output is the
  fallback's. Glob (`rg --files`) never read stdin.
- The sandbox's Grep (`tools/remote/sandbox-hands.ts`) names `-- .` too and takes off the `./`, so it never depends on
  what stdin the router gives a guest exec (review S3).

### A create is not called destructive: `safety.toolClasses.consequential` (BREAKAGES #67, schema; 2026-11-13)

- A fourth gated class, `consequential`: what the HOP lists there parks at the approval edge every time, as
  `destructive` does (reason `needs_approval`), with the detail `CONSEQUENTIAL_DETAIL` ("costs money or changes
  something outside the workspace, so it needs approval") instead of "destructive action requires approval". It is for
  creates, deploys, schedules and new credentials; deletes, drops and revokes stay `destructive`.
- Precedence destructive > consequential > mutative > readOnly, per simple command of a Bash line (D-57); the attempt
  trace's `class` may now be `consequential`. Nothing is classed `consequential` unless the HOP lists it, and the plan
  gate, blast radius and ceiling checks apply to it as to every gated class. The `SafetyReason` codes are unchanged.
- Schema: `toolClasses.consequential` defaults to `[]`, so every existing HOP loads unchanged. A HOP that sets it does
  not load on an engine built before this (the block is strict). Not a wire change: the protocol stays 0.26.5.

### Protocol 0.26.5: incognito sessions (2026-11-12)

- Capability `incognito`. `run.memory` (`SessionMemoryMode`: `"on"` | `"incognito"`) sets a new session's memory mode;
  on an existing session it may only repeat the session's own mode. `SessionSummary.memory` is `"incognito"` for such a
  session and absent otherwise. Refusals, typed, nothing run or created: `incognito_unavailable` (the engine cannot
  keep memory off), `memory_mode_fixed` (a run named another mode than the session's). Additive: a client sends
  `"incognito"` only to a server listing the capability.
- Store: `SessionRecord.memory` (`"incognito"`, absent = on), written once by `AgentSession.init` from
  `AgentSessionConfig.memory`. A sub-agent inherits its parent's (its parent's record is now always read at a child's
  creation, so a builder that passes owner and origin cannot drop it).
- Review round 1 (F4, L4, L9): `AgentSession.init` refuses a session recorded incognito when its builder did not set
  `memory: "incognito"` (`SessionMemoryModeError`, before any model call): any host path that resumes an incognito
  conversation with memory on fails closed. A sub-agent whose parent record cannot be read no longer starts as memory
  on (the read error propagates). `memorySection(files, "instructions")` titles the instruction files "Project
  instructions" for an incognito prompt.
- Review round 2 (R2-2, R2-3): `INCOGNITO_FLOOR` (exported from loop/agent) is the marker mlpal-code-server-base's
  fetch floor checks for. `fitPromptToIncognito` swaps the coding prompt's peers-and-routines bullet
  (`CODING_PEERS_HABIT`) for `CODING_PEERS_INCOGNITO`; `renderEvents(events, {incognito})` does not tell an incognito
  session to answer a peer with SendMessage (the loop passes `cfg.memory === "incognito"`).

### Protocol 0.26.4: archive and delete a session (2026-11-12)

- Capability `session_archive`. `archive_sessions {sessionIds, archived}` archives (or, with `archived: false`, restores)
  1–100 top-level sessions, all or none, answered `sessions_archived`. `delete_session {sessionId}` deletes a session
  and its sub-agents for good, answered `session_deleted {deleted}`. Refusals are typed and change nothing:
  `session_running` (the session or a sub-agent runs: stop it first), `session_not_found`, `session_id_invalid`.
- `list_sessions.archived` (`exclude`, the default, `include`, `only`) and `SessionSummary.archivedAt`. A sub-agent
  carries its parent's `archivedAt`, so it is listed beside its parent. A run on an archived session leaves it
  archived; a client restores it first. Additive: a client that does not see the capability lists what it listed
  before, minus archived sessions, which only a client with the capability can create.
- Store: `SessionRecord.archivedAt`, and `Store.lifecycle` (`SessionLifecycle`: `setArchived`, `deleteSession`,
  `deletedIds`, `sweepDeleted`), which the file backend implements. Archiving keeps `updatedAt`. A delete marks the id
  dead first (`registry/deleted/<id>`, an empty file that is never removed), then removes the record and every
  `conversation/`, `logs/`, `mailbox/` and `artifacts/` entry named `<id>` or `<id>.*`. A dead id is left out of
  `listSessions` and `getSession` even when a sync restores its files, and `sweepDeleted` removes those again. Ids are
  `SAFE_SESSION_ID` (`[A-Za-z0-9_-]{1,128}`) or refused `UnsafeSessionIdError` before any file is touched.
- A dead id takes no writes: `putSession`, `patchSession`, `conversation.append`, `mailbox.post` and `logs.write` throw
  `SessionDeletedError` for it, in any process (the marker is read from disk; a positive answer is cached), so no
  wake, resume or second process brings a deleted session back. `SessionLifecycle.isDeleted`.
- Live locks: `AgentSession.run`, `resume` and `approve` hold `SessionLifecycle.holdLive` for as long as they go
  (one file per holding process, `<root>/live/<id>/<host>_<pid>`, holding the process's start time; nested holds
  counted), and `isLive` reads it: a run is seen as running however long a step takes. A lock reads free, and is
  removed, when its host is another, its process is gone or not ours (EPERM), or its pid now names a process that
  started at another time (pid reuse). A lock that cannot be written is logged (`store.live_lock.write_failed`), and a
  release never throws.
- A delete marks the id dead before it flushes the append queue, so no append is accepted between the flush and the
  removal.
- A delete matches the backend's exact per-directory names, so a session with a dotted id (`abc.x`) is never taken
  for `abc`'s.

### Protocol 0.26.3: several runs on one connection (2026-11-11)

- Capability `concurrent_runs`: one connection runs several sessions at once. Each run's frames carry its `sessionId`
  (a `done` and an `error` also carry the run's `requestId`), `interrupt {sessionId}` stops only that run, and a run's
  end closes only its own asks. A second run on a session already running is still refused. Additive: a client that
  does not see the capability keeps one run per connection.

### Protocol 0.26.2: the gateway's spend codes (2026-11-09)

- `ModelRefusal.code` may be `wallet_empty`, `budget_unavailable` or `billing_unavailable`, beside `budget_exceeded`
  (`SpendCode`). Each is mid-run with reason `gateway`. Additive for a client that falls back on `message`; a client that
  checks `code` against a closed list should add the three.
- The client reads these from `error.code`, whatever the HTTP status: a 402 is `wallet_empty` or `budget_exceeded` on
  the OpenAI wire, and only the code tells them apart. `GatewayError.spendCode` names it.
- None of them is failed over to another model: they concern the account, so every model gets the same answer.
  `budget_exceeded` and `wallet_empty` are not retried. `budget_unavailable` and `billing_unavailable` are retried after
  the gateway's `Retry-After` (never sooner), within `SPEND_RETRY_ATTEMPTS` (3) requests or `SPEND_RETRY_BUDGET_MS`
  (20 s), whichever ends first, and then end the run as their refusal.
- `budget_exceeded`'s `message` is the gateway's own sentence, which names the amounts and the reset time; the
  harness's sentence only when the gateway sent none. `window`, `resetsAt` and `subject` are kept.
- `GatewayError.gatewayMessage` is the body's `error.message`. `GatewayConfig.sleep` and `now` make the retry waits
  injectable. `spendRefusal(code, model, hop)` builds the other three refusals.
- `BudgetSubject` adds `tag`: a cap on the keys that share a tag's value, such as a workspace's. A cap's `subject`
  (`ModelRefusal.subject`, `GatewayError.subject`) is kept as sent when it is any other non-empty string, where before
  a subject this build did not name was dropped. A subject is kept only as a machine token of 1–64 characters
  (`[A-Za-z0-9_.-]`).
- A spend code met outside the turn's own model call (the compaction summary, automatic or `/compact`) ends the run
  with the same typed refusal. `compact()` throws it as a `ModelAccessError`.
- A stream's `error` event carries the same fields as a non-2xx body (`code`, `window`, `reset_at`, `subject`), so a
  spend code there is typed too. It is never failed over or re-streamed. Before content, a transient one is retried on
  the same model within the same bound; after content it ends the call.
- A `Retry-After` of zero or less on a transient spend code waits the client's own backoff (1 s, then 2 s).

### Memorize says how to remove a memory (2026-11-09)

- `MemorizeDeps.topicDir`: when the host keeps topic files there, the tool's description names the file a memory lives
  in (`<topicDir>/<workspace>--<slug>.md`, `global--<slug>.md` for scope=global) and says no tool retracts one, so an
  agent deletes the file instead of saving a "retracted" memory.

### Protocol 0.26.1: a parked call's tool and arguments (2026-11-07)

- `pendingApproval` (on the `needs_approval` result and on `PendingApproval`) may carry `toolName` and `args`. Additive: a
  0.26.0 client ignores them.

### A stored memory reaches the prompt as quoted, sanitized data (2026-11-07)

- Each line of a derived memory is quoted, so its text cannot open a heading or a fence of its own.
- `fitMemorySection` handles a memory section; `fitPromptToMemoryTools` is for the HOP's prompt only and no longer runs
  over stored text.
- `projectionSection` is sanitized and carries the same frame as the local section.
- The sanitizer also takes the underscore spelling of the system-reminder tag.

### Rule argument patterns: file tools by path, everything else by its declared arguments (2026-11-07)

- A rule's argument pattern reads `path` only on the builtin file tools (`Read`, `Write`, `Edit`, `Glob`, `Grep`, `List`,
  `Lsp`). On any other tool it reads the whole input, as canonical JSON (keys sorted at every depth) or as sent. A pattern
  anchored on a key that does not sort first still depends on the order sent, so a deny should not anchor. The permission
  judge is shown the same subject.
- MCP rules match declared arguments only. `wrapMcpTool` records the arguments a server's schema declares
  (`Tool.declaredArgs`); a schema silent on `additionalProperties` is read as closed. A call with an undeclared argument
  cannot be judged: no allow with a pattern admits it, and every deny or approval entry with a pattern names it. A rule
  with no pattern is unaffected.
- A deny or approval entry still fires on a declared `path` of a non-file tool. An allow does not.
- On a tool other than Bash and the file tools, an allow's argument pattern is a literal prefix of the input's JSON, with
  at most a trailing `*` (`Tool({"to":"a",*)`), or a lone `*`. Any other wildcard never admits a call, and a HOP declaring
  one is refused at load (`unjudgeableAllow`).
- `*` spans every character of a value.
- Builtin tools declare their arguments as MCP tools do (`defineTool`; a schema that is no plain object declares none).
- A parked call records `toolName` and, for a tool other than Bash and the file tools, its canonical input as `args`
  (`pendingApproval`, additive). `command` stays the D-48 binding; a client shows `args` when present.
- `callSubject(req)`: what a call is read by outside a rule.
- An MCP tool whose arguments sit behind a `$ref` or a combinator is logged at connect (`unreadableSchema`): a rule
  with an argument pattern on it fails closed.

### Memorize is a memory write, not a read (2026-11-07)

- `Memorize` is tagged `memory: true` and `readOnly: false`, the standing of the memory server's tools. Every mode still
  admits it with no stop. It no longer runs concurrently with reads, and a call on record as started is not run twice.
- A global-scope write (`Tool.isCallGlobalMemory`, `PermissionRequest.isGlobalMemory`) is refused in recon and in a
  read-only run (`PermissionConfig.readOnlyRun`), ahead of allow rules and the safety envelope. Project scope is unchanged
  there.
- Derived memories are sanitized like instruction files and the section frames them as data.

### The prompt names only the memory tools a session has (2026-11-07)

- `fitPromptToMemoryTools(prompt, has)` and `memoryToolsNamed(prompt)` (`memory/prompt-tools.ts`). The coding HOP's
  `work-memory` module told every session it had the memory server's tools, and the prompt's other memory sentences
  assumed `Memorize` or `memory_write`. What a session has is known only at session build, so a host now fits the prompt
  there: the module stays when all its tools are present, becomes a short one on a store grant
  (`memory_checkpoint`, `memory_search`), and goes otherwise, along with the sentences about a missing tool. With a local
  store only, `Memorize` is the memory and nothing calls it scratch.
- With every tool present the prompt is byte-identical. Text a HOP wrote itself is not edited.

### A sandboxed Bash that exits non-zero is an error result (2026-11-06)

- Remote hands (`createSandboxHands`): Bash and BashOutput answer a finished command with a non-zero exit with
  `isError: true`, as the local Bash always has; the content (`[exit N]` and the output) is unchanged. A command still
  running, or one with no exit status, is not an error. Before, the model saw `is_error: false` on `[exit 1]`.

### D-63: a reloaded UI can show its queued runs again; protocol 0.25.0 (additive, 2026-11-03)

- Protocol: `session_history.pendingQueue?: PendingQueuedRun[]` (`{requestId, position, inboxSeq, prompt, blocks?}`),
  capability `queue`: the runs a UI connection queued on the session that still wait, sent on the newest page only and
  only to the session's owner. A 0.24 client's tolerant schema drops the field.
- Store client: `SessionStoreClient.inboxPending(sid)`, P1 1.3's `GET /sessions/{sid}/inbox?state=pending` (stack
  `d63-pending-read`): the pending items in queue order, with the queued `message` on writer-accepted items only. A
  store before 1.3 answers 405, a StoreHttpError.

### D-62(a): the store projection carries `inbox.blocked` (additive, 2026-11-03)

- `SessionProjection.inbox?: {blocked: {reason, untilMs}}`, from P1 1.2's `inbox.blocked {reason, until_ms}`. It is
  present only while an open turn with no lease waits out its spent resume budget, until `untilMs`. yodex serve reads
  it to keep such a turn live (recovering) rather than call it an orphan. A type plus its mapping in `projectionOf`;
  nothing else in the projection changes.

### D-53: a model fallback is never silent; protocol 0.24.0 (additive, 2026-11-01)

- When the main model fails before any content and a fallback answers, `ModelResult.fallback` says so (`{from,
  reason, code}`; `code` is low-cardinality: `http_5xx`, `http_<status>`, `timeout`, `network`, `stream`,
  `refused`), and the loop persists and yields a typed **`model_fallback`** event (`{from, to, reason, code}`, protocol
  0.24.0, additive) before the answer it produced. It also writes a `model.fallback` record to the events channel,
  counts `agent.model_fallbacks{from,to,code}` and logs a warning. Replay (`loadMessages`) ignores the event.
- HOP `model.fallback: allow | deny` (loader, schema, composition; default allow). Under `deny` a host sends no
  fallbacks, so a failing main model fails the call.
- Review fixes: the client yields a `model_switch` delta **when** it fails over (and when a fallback rung is refused),
  before the next model's first delta, and the loop persists and yields `model_fallback` at once, so a cancelled or
  failed fallback stream still leaves the transcript record, the metric and the `model.fallback` events record (I1).
  A `message_start` naming another model than requested (dated spellings and `mlpal` meta-models aside) is a
  `gateway_swap` switch (I2). `reason` is built from the gateway's status, error type and code only, never provider
  text, and redacted and bounded again in the loop (I3). `AgentConfig.modelFallback: deny` is enforced by the
  session: no fallbacks are sent, and `noFallback` makes an answer from another model fail the call
  (`fallback_denied`, never retried) (M1, I2). Gateway note: on `/v1/messages` the gateway does not substitute a
  pinned model (backend failover keeps the model; the router's `get_adapter_with_fallback` has no caller at
  mlpal-assistants-service 4157a56), so no gateway flag was added; the swap check guards it if that changes.
- Re-review round 1: the swap check compares the gateway's canonical model ids (`canonicalModelId`, ported from
  mlpal-assistants-service `adapters/anthropic.py` / `adapters/openai.py` `canonical_model_id`: Bedrock
  `<region>.anthropic.` / `anthropic.` / `<region>.openai.` prefixes, Vertex `@…`, `-vN:N`, and `-YYYYMMDD` /
  `-YYYY-MM-DD` dates), so a backend's spelling of the same model is neither a warning nor, under deny, a failure
  (R1-1); `user/…` (BYOM) tags are the gateway's to resolve, like `mlpal`. A switch is reported once per call across
  retries, resets and resumes (R1-3). `ModelPolicy.fallback` documents that deny governs the agent's own calls, not
  the session-less side calls (R1-6). Follow-up (not built): the gateway could report the served canonical id in the
  `mlpal_usage` trailer next to `serving_backend`, and the check would compare against that.
- Hardening (approved round 2, R2-1): only Bedrock's `-vN:N` form is stripped as a version (`deepseek-v3` and
  `deepseek-v4` stay distinct), and a date is stripped from the served id only, and only when the request named no
  date (`sameModel`), so dated snapshots stay distinct.

### D-54: the agent verifier judges each turn against that turn's own request (2026-11-01)

- `agentVerifier` hands the framing `{task}` = **this turn's request** (`turnRequest`): the messages a person or a peer
  sent since the last run boundary (a persisted `result`), in order; a run that resumes a parked approval keeps the
  request that parked; the loop's own system-authored notes (`[Verification] …`) are not requests. The session's
  opening message follows, marked "context only; not the request this turn answers". Before, `{task}` was always the
  session's first user message, so a correct change asked for in a later turn failed fail-closed verifiers as "a
  mutation nobody asked for" (the infra HOP, demo v2).
- Review fixes: only a turn that completed (`success`) and did not end asking the person something (a parked
  AskUserQuestion, or last words ending in a question) is a boundary; a park for approval, a cancel, an
  interruption, an error or a turn limit carries its request forward and the later steer or answer joins it (I4).
  The verifier gets the request with each message labelled by who sent it (`[person]`, `[peer <name>]`), then the
  previous turn's request and the opening message fenced as quoted context (M6); a long request keeps its end (M5).
  `isParkedAskResult` marks a parked ask's tool result.
- Re-review round 1: only a parked AskUserQuestion carries a request into the next turn; a turn whose prose ends in a
  question stays a boundary, and its request (`<previous-request>`) and the agent's question (`<asked-back>`) are
  context, never the request, so "Anything else?" cannot chain old requests into a new one (R1-2). Message bodies are
  JSON-encoded with `<` escaped, so a message can neither close a block nor forge a `[person]` line (R1-4).
- Hardening (approved round 2): a peer's display name is reduced to `[A-Za-z0-9._@-]` in its label (R2-2); U+2028,
  U+2029 and fullwidth `＜` `＞` are escaped in fenced bodies like `<` (R2-3).

### D-55 re-review round 2 (2026-11-01)

- **R2-1:** `soleKubeApply` grants nothing to a line whose kube commands (the change or a read beside it) leave the
  governed kubeconfig (`leavesGovernedKubeconfig`): `--kubeconfig`, `--server`/`-s`, `--token`, basic-auth, client
  certificate, CA or TLS flags (helm: `--kubeconfig`, `--kube-apiserver`, `--kube-token`, `--kube-ca-file`,
  `--kube-insecure-skip-tls-verify`, `--kube-tls-server-name`), or a `KUBECONFIG=` / `HELM_KUBE*=` assignment
  (`HELM_KUBECONTEXT` aside). Another kubeconfig's `exec`/`auth-provider` user runs as a child with the command's
  environment, the grant included; another server would be handed the grant token. `--context`, `--cluster`, `--user`,
  `-n` and `--as` still qualify.

### D-55 re-review round 1 (2026-11-01)

- **R1-1:** `soleKubeApply` grants nothing to a change that starts a program of its own, which would inherit the
  command's capability (`spawnsProgram`): a helm `--post-renderer` (and `--post-renderer-args`), a chart fetched by a
  downloader plugin (any scheme but oci/http/https), an editor (`kubectl edit`, `--edit`, `apply edit-last-applied`),
  kustomize plugin or helm-inflation flags. `PlanCommand.kustomize` names a `-k` directory so the host can check its
  content.

### D-55 security review (evidence/D55-security-review.md; 2026-11-01)

- **I-1, per-command capabilities:** `ExecPolicy.lease(command)` gives one command its own environment, held until its
  process exits (Bash, adopted foreground commands and background tasks call `release` on exit; a durable monitor,
  which outlives the host, gets none). `soleKubeApply(command, cwd)` names the line that may hold a kube mutation
  capability: one kubectl, oc or helm change with nothing beside it that could use the capability (no background job,
  substitution or other program; only `cd`/`export`/assignments and kubectl/helm reads such as `rollout status`, never
  `kubectl proxy`, a plugin or `exec`).
- **I-2, the network layer:** a sandbox spec carries host-supplied `network.hostPorts` (loopback ports reachable in
  every mode; seatbelt keeps them open under `none`) and `network.deny` (endpoints refused in every mode: the allowlist
  proxy refuses them by name even when allowlisted, seatbelt refuses a loopback one by port as the profile's last
  rule). `unenforcedDeny` names what a platform cannot refuse (seatbelt: a remote host outside `allowlist`; bwrap:
  anything outside `none`, since it keeps the host network) and `describe()` prints it: never silent.
- **M-3:** `credentials[].allowInsecureTls` (kube kind, default false): the HOP's opt-in to serve a cluster whose
  kubeconfig skips TLS verification.

### D-55: HOP v1.3 cluster credentials (schema; 2026-11-01)

- `credentials[].tool: kube` (with `name`, `source: secret | local-context`, `namespace`) loads into
  `Profile.kubeCredentials`, apart from the P6 header credentials (`Profile.credentials`), so a consumer of the header
  kind never meets the other; a `value` is refused; two kube credentials may not share a name.
- `requires.kube: [{credential}]` composes by credential name; a name no kube credential declares is a load error.
- The host side (the credential proxy, the governed kubeconfig, the preflight) is yodex's (`kube-credentials.ts`).

### D-57: a compound command is gated by its most dangerous command; D-56 (2026-11-01, security)

- **The bypass (D-57):** the preApply plan gate read only a Bash line's leading command, so `cd …; export
  KUBECONFIG=…; kubectl set image …` (and any apply after a read, in a subshell, behind `X=1`, in `$(…)`, in `sh -c`)
  ran as an unchecked mutation; the envelope's own splitter also missed `X=1`/`env`/`sh -c`/`eval` forms, so even a
  destructive `X=1 kubectl delete …` was ungated.
- `classifyAction`: a Bash line is classified per simple command (`decomposeBash`), the worst class wins; context-only
  commands (`cd`, `export`, …) add nothing; a line that cannot be decomposed is `destructive` (fail closed).
- `planLine(command, cwd)`: every plan and apply a line runs, with the directory (`cd`) and environment
  (`export`/`X=1`/`env`) each runs in; an apply the gate cannot see the context of (nested shell, quoted substitution,
  non-literal `cd` or assignment, an undecomposable line) makes the line `unreadable` (the host refuses it). A dry run is
  `recordable` only when its exit status is the line's.
- `classifyPlanCommand`: one simple command; redirections and `--dry-run`'s mode are not targets (D-56c); `--context`
  / `--kubeconfig` / `--kube-context` are; `kubectl diff` is a plan (D-56); every mutating kubectl verb (`label`,
  `annotate`, `taint`, `drain`, `cordon`, `uncordon`, `expose`, `autoscale`, `run`, `edit`) is an apply.
- `planExitOk`: `kubectl diff` exit 1, `terraform plan -detailed-exitcode` 2 and `helm diff --detailed-exitcode` 2 mean
  "changes found", not failure (D-56a).
- Security review round 1 (evidence/D57-security-review.md): only a bare `--dry-run` or `=client|server|true` is a
  dry run, `=none`/`=false`/anything else is the change (C-1, `dryRun`); the plan key is the change itself (verb, every
  argument and mutating flag: `--replicas`, `-p` bodies, `--prune --all`, `--set`; I-1); terraform binds the config
  directory without `-out` and the plan file with it (M-3); `kubectl rollout status|history` are reads (I-4); a negated
  (`! …`) or backgrounded dry run is not recordable (I-3, M-1); `timeout`/`nice`/`stdbuf`/`ionice`/`command`/`builtin`/
  `time`/`nohup` are read through (M-2).
- Re-review round 1: global flags before the verb (`kubectl -s URL --as admin delete …`, `helm --kube-context p
  uninstall`, `terraform -chdir=x apply`, `aws --profile p …`) are parsed past (`splitGlobals`), so the envelope sees
  the verb (its verb-led form is matched too) and the plan gate keys server, context, impersonation and a token's hash;
  an unknown flag before the verb is unreadable: destructive in the envelope, an apply no plan matches in the gate.
- Re-review round 2, canonicalize or refuse (R2-1, R2-2): kubectl, oc, helm and terraform/tofu flags are parsed the
  way the tool parses them (`canonicalFlags`, `terraformFlags`): attached shorthands (`-nprod`, `-shttps://…`, `-v6`,
  `-fdeploy.yaml`), `--flag=value`, a value flag taking the next word, `-x` = `--x` for terraform. The effective
  namespace, context, kubeconfig, cluster, server, user and impersonation lead the key. Refused (an apply no plan
  matches, and no plan recorded): a non-accumulating flag given twice (`--context dev --context prod`, `-n a -n b`,
  `-n a --namespace b`, `-chdir` twice), an unknown bare flag after the verb (its arity is unknown; `--x=v` is read), a
  combined shorthand mixing a keyed flag with a kept one (`-Anprod`). terraform keys `-var`/`-var-file`/`-target`/
  `-replace` with their values in order (`-var env=dev` and `-var env=prod` no longer share a key). helm-diff's
  `--context` (lines) and display flags are dropped from the plan's key. Before the verb, `-A`, an attached `-v<N>` and
  `--bool=true|false` are read, so `kubectl -A get pods` stays a read.
- Re-review round 3, bind every file input or refuse (R3-1): the flag tables mark the flags that name files
  (`KUBE_INPUTS`: `-f` (comma list), `-k`, `--patch-file`, `--from-file`/`--from-env-file` (`key=path`, comma list),
  `--cert`/`--key`, `--kubeconfig` and the client TLS files; `HELM_INPUTS`: `-f`, `--set-file`, `--kubeconfig`, the TLS
  files), and every one is a plan input. helm's chart argument is an input (a local directory or `.tgz`); unpinned, it
  must be on disk (`PlanCommand.mustExist`), so a repository chart resolved at apply time binds nothing and is refused.
  Refused outright: a repo or OCI chart without an exact `--version`, a chart URL, a `--post-renderer` found on PATH (a
  script by path is an input that must exist). terraform keys `-state`, `-state-out`, `-backup`, `-refresh=false`,
  `-lock=false`, `-parallelism` (every flag but the display/confirmation ones, defaults dropped) and hashes a `-state`
  file; a saved plan's apply keys the flags left on the command. Minor: kubectl and helm flags key as `--name=value` by
  long name (`--replicas 3` = `--replicas=3`, `-f a` = `--filename=a`, combined shorthands canonicalized instead of
  refused); a key word with whitespace or a quote is JSON-quoted.
- Kubeconfig ruling: `PlanCommand.kube` carries the kubeconfig selection flags a kubectl/oc/helm command gives
  (`--kubeconfig`, `--context`/`--kube-context`, `--cluster`, `--user`) so the host can bind where the apply lands.
- **Known limit (accepted residual):** a repository or OCI chart pinned by an exact `--version` is trusted by that
  version: its pulled contents (and the repo-name mapping in `repositories.yaml`) are not hashed, so a repository
  that republishes the same version is not detected. Follow-up: accept OCI digest pins (`oci://…@sha256:…`) and hash
  the pulled chart into the plan.
- Re-review round 4, R4-1 (kuberc): `--kuberc` on any kubectl/oc line, read or apply, before or after the verb, is
  unreadable (destructive in the envelope, an apply no plan matches; `kuberc` left the known globals). A line that
  sets or unsets `KUBECTL_KUBERC` or `KUBERC` (`X=…`, `export`, `env`, `unset`) is unreadable. `PLAN_GATE_ENV`
  (`KUBECTL_KUBERC=false`) is the environment a host runs every command in under a preApply gate.
- Locked minimum: with `requirePlanArtifact`, the profile loader always puts `plan` in `safety.preApply.hash` and warns
  when the HOP left it out. `identity` and `backend` are advisory: host probes that cannot see a line's own flags or
  environment; every content and target binding lives in `plan`.
- Re-review round 5, R5-1 (which binary runs): a gated tool (kubectl, oc, helm, terraform, tofu) run by a path
  (`./kubectl`, `/tmp/x/kubectl`, `bin/helm`) is unreadable in the plan gate and destructive in the envelope, read or
  apply; `PATH` joins the locked variables (a line may not set, prepend or unset it); `PlanCommand.bin` carries the
  executable as invoked (a bare name) for the host to resolve and bind.

### Protocol 0.23.0: queue frames (INBOX T2, P2 1.1; additive, 2026-11-01)

- `HARNESS_PROTOCOL_VERSION` and `@mlpal/harness-protocol` are 0.23.0. Additive minor: capability `queue`;
  `QueuedFrame`, `InboxRejectedFrame`, `WithdrawnFrame` (server) and `WithdrawMessage`, `watch.noticesAfter`
  (client); `ErrorCode` adds `inbox_full`, `request_id_conflict`, `queue_unavailable`, `withdraw_refused`, with the
  error frame's `pending`, `limit`, `retryAfterS`, `state`. A 0.22.x client ignores them; a 0.22.x server never sends
  them (it does not advertise `queue`).

### Queue frames and the writer's accept (INBOX T2 addition, 2026-10-31)

- `SessionStoreClient.acceptTurn` (P1 1.2 accept of a turn under the instance writer token, `pumpable: false`, the sha
  of the exact message bytes; no context: P1 uses the scope's recorded one, W-1); `InboxFullError` (`429 inbox_full`, with `pending`, `limit` and the Retry-After).
- Protocol (capability `queue`): `queued {requestId, sessionId, position, inboxSeq, replayed?}`, `inbox_rejected
  {sessionId, requestId, code}`, and `error.code` `inbox_full` (with `pending`, `limit`, `retryAfterS`) /
  `request_id_conflict` / `queue_unavailable` / `withdraw_refused` (`ErrorCode`); `withdraw` / `withdrawn`;
  `watch.noticesAfter` and `inbox_rejected.seq`. The frames are exported types (`QueuedFrame`, `InboxRejectedFrame`,
  `WithdrawnFrame`, `WithdrawMessage`).
- `SessionStoreClient.withdrawTurn` and `inboxStatus` (state, position).
- `Store.readEventsAt` (`RemoteStore`): events of the kinds asked with their seqs, so a host binds an answer to the
  park the log raised last with its id (store security review r3).
- T2 review: `TurnInput.opening` (a parked question's answer and its `user` entry in one consuming batch, I-1);
  `settleableHeldCall` (a host resumes a held call whose park has a recorded decision and no marker, I-1).

### Inbox consume and head (INBOX T2, P1 1.2, 2026-10-31)

- `SessionStoreClient.inboxHead`; `appendEncoded({consumes})`; `InboxItemNotPendingError` for `409
  inbox_item_not_pending`. `AppendBatcher.consume`: an isolated, acknowledged batch with `consumes`, non-fatal on
  that 409. `Store.consume` / `Store.inboxHead` (`RemoteStore`; its memory views take a consumed batch only once
  acknowledged).
- `TurnInput.consumes` (the user entry opens an inbox turn) and `TurnInput.requestId` (on the `user` entry,
  `UserEvent.requestId`). A run that opens no turn now drops its bus subscription (a withdrawn item, a rejected prompt).
- `AskContext.toolUseId` and `.sessionId`; `stepGate("hook")` before the Stop hooks and `"finish"` after them (N6).
- Protocol: `permission_response` / `question_response` take `sessionId`; `approval_response` takes `id`.

### D-48/D-49 fix round 2 (2026-10-31)

- `stepGate("finish")`: the turn's end after a tool-less answer is a gated step (N3).
- Protocol: a typed approval refusal's `error` frame may carry `sessionId` (N4).

### D-48/D-49 fix round 1: a park binds one call by position; duplicate ids refused (2026-10-31)

- The held call is named by position: `pendingApproval.index` beside `toolUseId`, and `HeldCall.at`
  (`{toolUseId, entry, index}`) plus `parkId` (the result entry's uuid). `AgentSession.approve` now requires
  `parkId` and settles only the call at that position; a park recorded by id alone binds only when exactly one call
  matches. Protocol: `PendingApproval.parkId`, `approval_response.parkId` (replacing the unreleased `toolUseId`),
  `error.code` (`approval_id_required` | `approval_stale`).
- A message that gives two tool calls one id is refused whole at ingest: every call gets
  `DUPLICATE_TOOL_USE_ID` and none runs; on resume too.
- `tool_started` markers carry `entry` and `index`; `startedFrom(markers)` matches by position, by id for older
  markers, so a provider that reuses ids across messages never makes a new call look started.
- `stepGate(next)` names the step (`"model"` | `"tool"`), so a host need not wait out a model call.
- An approved call a PreToolUse hook now rewrites (its command no longer what the park showed) is asked again.

### An approval settles the call its park holds; a step gate for a graceful stop (W3 window defects D-48, D-49, 2026-10-31)

- D-48: a `needs_approval` result names its held call (`pendingApproval.toolUseId`, protocol: additive optional field,
  also on `PendingApproval` and `approval_response`). `AgentSession.approve({decision, reason?, toolUseId?})` reads
  the held call from the log (`heldCall`), so it binds in any process: `allow` runs exactly that call (name, input,
  id) through the normal tool path without asking again (hooks, the `tool_started` marker, the sandbox), `deny`
  records a denial as its result, and only then is the model called. A call already started is never run again
  (`INTERRUPTED_TOOL_RESULT`). `NoHeldCallError` when nothing is held or the client named another call; nothing is
  written. `inFlightTurn` treats a settled park as a turn in flight; `turnToResume` adds a held call whose approved
  run began and whose result was lost.
- A serial tool batch persists each result as its call ends (was: after the whole batch), so a park at the second
  call keeps the first call's result; a park inside a resumed turn's prelude ends the turn `needs_approval` instead
  of throwing.
- D-49: `AgentConfig.stepGate`, awaited before each model call and each tool step; a host that is stopping never
  resolves it, so the turn halts at a step boundary with the step in flight finished and nothing more written.

### D-27 round 3: no auto-approval after an environment change on the same line (2026-10-29)

- On the allow side every command of a Bash line asks when anything on the line changes the environment a command
  runs in: a `NAME=value` standing alone (`PATH=.:$PATH; git status`, `HOME=…`, `GIT_DIR=…`, `IFS=…`, also inside a
  subshell or `bash -c '…'`), a `for` loop variable (any name: `for i in 1 2; do git status; done` asks too), a builtin
  that assigns (`read`, `export`, `declare`, `local`, `let`, `alias`, `hash`, `printf -v`, …), an assignment in
  `$((…))` (`=`, `+=`, `++`, …; `==`/`<=`/`>=`/`!=` are not) or `${NAME:=…}`, and a login or interactive shell
  (`bash -lc`, `-l -c`, `--login -c`, `-i -c`, `zsh -o login -c`), which reads an rc file before its script. 22701ca
  asked for all of these; round 2 auto-approved them under `Bash(git*)`.
- The whole line, not only the commands after the change: in a loop the change reaches the commands before it too.
- Deny and approval rules are unchanged (they still strip and check: `PATH=/tmp/x; git push` is caught).
- `bash --norc -c …`, `bash -c -- …` and `bash --rcfile f -c …` (non-login, non-interactive) stay auto-approvable;
  the 15 reviewed narrowings are unchanged; the differential corpus gains the 22 forms (108 commands).

### The builtin `coding` prompt no longer asks for a checkpoint id the model cannot know (W3 window defect D-31)

- It told the model `event_id="ck:<session id>:<n>"`; a model has no session id, so it wrote the literal
  `ck:session:1`, which the memory store (it dedups event ids globally) dropped as a duplicate for every session after
  the first. The prompt now asks for a short name for the checkpoint, reused only to retry it; the engine scopes it.
- The fake memory store dedups a checkpoint on its `event_id` alone, as memory-graph does (its episode key
  `<event_id>:claim:<i>` is global), not per run.

### Approval entries and deny rules: the tool part is a glob over P7 1.7's grammar (2026-10-29)

- A deny rule's tool part (and so a publication's `approvals_required` entry, which the engine matches as one) takes
  `[A-Za-z0-9_*:.-]` with `*` as a case-sensitive wildcard: `Deploy*` names `DeployProd`, `mcp__github__*` every tool
  of that server, and an MCP name with a digit, `:`, `.` or `-` matches at all (it used to parse as no rule, so the
  approval was silently never asked, W6 D-15). An exact name still matches exactly; the argument side is unchanged;
  allow rules are unchanged (no auto-approval widens).
- `parseApprovalEntry(entry)`: P7 1.7's grammar, strictly (hop-service's `_approval`), or null; its glob length
  counts code points (`u`), as Python does.
- **An injected environment is never auto-approved (controller ruling).** On the allow side a command run with a
  leading `VAR=…` or under `env` with any `NAME=VALUE` or option (`-i`, `-u`, `-S`) asks (`LD_PRELOAD=… git status`,
  `GIT_SSH_COMMAND=… git fetch`, `BASH_ENV=… bash -c …`: the matcher cannot judge which variable runs code); plain
  `env git status` stays auto-approvable. Deny and approval rules still strip the assignments and check the command
  (`FOO=1 git push` is caught). `FOO=1 git status` left the differential's reviewed narrowings; the corpus gains the two.
- **D-27 round 2: the allow side is never wider than 22701ca.** Command substitutions are decomposed wherever bash runs
  them: inside `${…}` parameter operators, inside `$((…))`, and in an unquoted here-doc's body (a quoted `<<'EOF'` body
  stays data). Undecomposable (fail closed, never auto-approved): `$'…'`/`$"…"` and an unquoted glob or brace character
  in a command name (`[`/`[[` excepted), `trap` with a command string. `bash/sh [--norc|--noprofile|-e|-o opt|…] -c
  [--] '<literal>'` is decomposed (an unknown long option is opaque). An `xargs` command still fires a deny or approval
  but an allow rule never auto-approves it (its arguments are unseen). A permanent differential
  (`test/bash-decompose-r2.test.ts`) runs 85 commands under 4 allow rule sets against 22701ca's matcher
  (`test/fixtures/oracle-22701ca/engine.ts`) and fails on anything newly auto-approved outside a reviewed list of
  decomposition narrowings.
- **Bash rules see what the shell runs, failing closed only on what cannot be decomposed (W3 window defect D-27).**
  `decomposeBash` (permission/shell-decompose.ts) decomposes recursively, depth ≤ 3: `sh|bash -c '<literal>'` (option
  bundles ending in `c`), `$(…)`, backticks, `<(…)`, subshells, groups, `if`/`for`/`while`/`until`/`case` bodies; it
  normalises leading assignments, the prefixes `env`/`command`/`builtin`/`time`/`nohup`/`timeout`/`nice`/`stdbuf`/
  `ionice` (with their options), git's global options before the subcommand, `xargs` (its command is checked), absolute
  command paths (basename and as written), arithmetic, redirections and here-doc bodies; a shell running a script file
  and a command run by a relative path are checked as named (best-effort, logged `bash.rule_opaque {command}` through
  `PermissionConfig.logger`); what still cannot be decomposed (an expansion as the command name, `eval`, `source`/`.`,
  `exec`, `sudo`, a non-literal or stdin script, a here-doc into a shell, a function definition, an unknown prefix
  option, unbalanced quoting, depth > 3) fires every rule on Bash. The probe's `sh -c` scripts pass a `Bash(git push*)`
  deny again. Deny and allow see the same commands (an allow never approves an undecomposable one). A deny names the
  rule and what matched (`denied by rule "R": <sub-command>` or `: undecomposable: <form>`); `ruleMatch(rule, req,
  logger?)` is exported for hosts.
- **Bash deny rules and approvals fail closed.** (Superseded by the entry above for what is decomposed.) Each simple command is normalised before matching (whitespace
  collapsed; leading `VAR=…` and `env`/`command`/`time`/`nohup` stripped; the command path and a leading `\` reduced to
  its name; arithmetic `$((…))` read as a literal), and a command that does not decompose into simple commands the
  matcher understands (a `$(` or backtick inside double quotes, a subshell or group, `if`/`for`/`while`/`case` bodies,
  `!`, `xargs`, `eval`, `exec`, `sudo`, a shell such as `bash -c`/`sh -c`, a prefix with options such as `env -i`)
  fires every deny rule and approval on Bash, whatever its pattern. With no rule on Bash nothing changes; allow rules
  are unchanged. (`bashSubjects`, `normaliseSimpleCommand`.)

### Paths named by HOP content or a client stay where the host meant (2026-10-29)

- `loadCatalog`: a `catalog.profile` (HOP content) with characters outside `[a-z0-9_-]` names its cache file by a hash;
  `x/../../…` used to read, create and write a JSON file outside the home's config dir.
- `TaskStore.for`: a session id outside `[A-Za-z0-9_-]{1,128}` (a serve client names it) names its plan file by a hash;
  `../` used to leave the tasks directory.
- Profile confinement (`confineTo`) refuses a `file:` reference or `extends` path outside the HOP's directory by its text
  before anything stats it (a realpath of the outside path ran first). No protocol change.

### WebFetch: a streamed 3 MiB cap and its own deadline (2026-10-29)

- Both WebFetch tools (the local one and the platform's through the egress route) read the body as it streams and
  cancel it once it passes 3 MiB (`response too large (over 3.1 MB)`, nothing of the body returned); they used to
  buffer the whole body before the check, so a large page could exhaust an engine pod's memory.
- Past the cap the request itself is dropped (its own abort beside the turn's signal and the deadline): cancelling the
  reader alone left Bun draining an endless body until the 15 s deadline, most of a core per fetch (FIXPASS review M1).
- A fetch now has its own 15 s deadline beside the turn's signal (`AbortSignal.any`), whichever fires first; the turn's
  signal used to replace it, so a page that never finished held the turn. A timeout reads `fetch timed out after 15 s`,
  a cancelled turn `fetch aborted: the turn was cancelled`. `createWebFetchTool({timeoutMs})` and the third argument
  of `createEgressWebFetchTool` set the deadline. No protocol change.

### Tool hands classes: a host with no local hands offers only pure and routed tools (2026-10-29)

- `Tool.hands?: ToolHands` (`"pure" | "routed" | "local"`, also a `defineTool` option): where a tool's model-chosen
  paths, commands, URLs and code land. Every builtin and factory tool is classified; an MCP server's tools are
  `routed` through the egress proxy or a `ProcessHost`, else `local` (`mcpHands(config)`); `createWebSearchTools`
  takes `hands` (default `local`) since its backend is the host's.
- `ToolRegistry.restrictHands(allowed, onRefused?)` admits only the named classes from then on and drops the refused
  ones (an unclassified tool is refused); a registry made by `filter()` shares the restriction; `handsRestriction`
  reads it. An unrestricted registry behaves as before. Additive; no protocol change.

### W3 integration: a command hook's runner knows its session (2026-10-29)

- `CommandRunner` options gain `sessionId` (the hook's `HookContext.sessionId`), so a host with one sandbox per served
  session (the engine's connection mode, P4 step f) runs a hosted command hook in that session's sandbox. Additive;
  no protocol change.

### Profile `confineTo`: `hop.yaml` itself, and required at every prompt site (2026-10-28)

- Under `LoadProfileOptions.confineTo` the loader confines `hop.yaml` itself: one that is a symlink out of the HOP's
  directory is `HopPathError {field: "hop.yaml"}` before it is read.
- `composeProfile` and the prompt resolver take `confineTo` as a required parameter (`string | undefined`), so no call
  site (system, verifierAgent, summarizer, condenser, a module's prompt) can drop it by omission; each is tested.
### P6: no credentials in the engine — the scoped gateway token and the engine egress proxy (2026-10-28)

- No protocol change (a typed `egressRefusal` field is a 0.22.x item, ledgered).
- `GatewayConfig.apiKey` also takes `{tokenFile}` (`SessionTokenFile`): the scoped per-session gateway token (P3b
  `/run/session/gateway.token`), read on every request, never held. A `401 invalid_api_key` re-reads it once and
  retries once (a rotation may have raced the request); a second 401 is `GatewayError.sessionTokenRejected`, which
  the loop ends as the typed refusal `{code: model_access_denied, reason: gateway}` (logged `session token refused by
  the gateway after its re-read`). A key's 401 is unchanged (one request, untyped). An unreadable or empty token file
  is a non-retried error naming the path, before any request. `readSessionToken(file)` is exported.
- P6 1.1: `403 model_not_allowed` (outside the token's `models_allow`) is `modelAccessDenied`, so it takes the
  existing typed refusal path (`model_access_denied`, reason `gateway`) and a failover rung it refuses is skipped as a
  policy-refused rung is. `403 budget_exceeded` is unchanged.
- `src/egress/proxy.ts`: `EgressRoute {proxyUrl, upstream, tokenFile}`, `egressUrl` (`<proxy>/v1/u/<name>/<path>`),
  `egressMcpServer`, `egressFetch` (sets `X-Harness-Egress-Token` from the token file per request, strips
  `authorization`/`proxy-authorization`/`x-api-key`/`api-key`/`cookie`, `redirect: "manual"`, bodies streamed
  untouched) and `EgressRefusedError` (`X-Harness-Egress: refused`, body `{code}`; a code that is not `[a-z_]` is
  `unknown`, never prose).
- MCP: `HttpServerConfig.egress` reaches a server through the proxy (streamable HTTP or SSE); its `headers` and
  `oauth` are never sent. A proxy refusal is the tool's error text `egress refused (<code>) for <upstream>` (every
  contract code, 1.2's `vault_unavailable` included) and, at connect, the server's status error. A 3xx is never
  followed: `MCP server "<name>" answered a redirect (HTTP <status>); redirects are not followed through the egress proxy`.
- `createEgressWebFetchTool(route, baseUrl)`: WebFetch on the platform, reaching only URLs under the `web-fetch`
  upstream's `base_url`, through the proxy; a redirect is reported, never followed.
- W4's proxy contract fixtures pinned at mlpal-harness-stack `d5d56a5` (`test/fixtures/egress-proxy/`, 26 files):
  every `proxy-*` file is replayed through `egressFetch` against the fake proxy, which answers its refusals from the
  files; the vault-only files are skipped by name. The gateway session-token fixture (mlpal-assistants-service
  `p2-w4-session-tokens`) is a follow-up pin.
- Review round 1:
  - A request never leaves its upstream's route: `egressUrl` and `egressFetch` parse the url as fetch will send it
    (dot segments resolved, `%2e`/`%2E` included) and once more after one decoding (`%252e`), and refuse anything off
    the proxy's origin or outside `/v1/u/<name>/` with the engine's own `EgressRefusedError` `path_escape`, before a
    request (`insideRoute`, `PATH_ESCAPE`). WebFetch compares the parsed origin and a segment-bounded, decoded-once
    path against `base_url` (`pathUnderBase`), with the base normalised to a trailing slash.
  - Streamable HTTP only through the proxy: an egress server of type `sse` fails to connect (`an egress upstream is
    reached over streamable HTTP only`); an SSE `endpoint` event could name a path outside the route.
  - A proxied server's non-credential `headers` are sent verbatim (no env expansion); credential headers are still
    stripped by `egressFetch`.
  - The refusal metric carries `cause` (`model_policy`, `budget`, `session_token`); a `postFeedback` dropped for an
    unreadable token file is logged (`feedback dropped: no gateway credential`); every session or egress token read
    is registered for masking (`gateway session token`, `egress token`).
  - Test servers drain request bodies (an unread chunked body left the keep-alive connection dirty: the fixture
    replay flaked 3/10, now 0/10).
- P6 1.4:
  - The egress proxy fixtures re-pinned at mlpal-harness-stack `f5902f8` (28 files): `proxy-401-echo-redacted` (an
    upstream's echo of the injected credential comes back `[REDACTED]`, a plain answer, not a refusal) and
    `proxy-502-upstream-encoding-refused`. `502 upstream_encoding_refused` is a refusal like `upstream_unreachable`:
    the tool error text is `egress refused (upstream_encoding_refused) for <upstream>`. The fake proxy redacts an
    echoed credential in headers and body.
  - The proxy now decodes path segments before its own traversal checks; the engine keeps its own check as defence
    in depth (a `%2e%2e` form is refused before any request, tested). Review round 2: that check is W4's
    per-segment rule (`segmentsSafe`): each segment percent-decoded until stable, at most three rounds (not stable
    after three is refused), and a segment that is then `.` or `..`, starts with `..;` or `.;`, or holds `/`, `\`
    or NUL, is `path_escape` — so `%3f%2f..%2f..%2fgithub-mcp%2fx` is the engine's refusal, not the proxy's
    `upstream_not_granted`. It replaces the decode-once re-parse in `insideRoute` and `pathUnderBase`;
    `pathUnderBase` strips leading slashes of the rest, so it and `egressUrl` see one path (`/mcp//..%2fx`).
  - Review round 3: a segment is decoded as W4 decodes it, each `%XX` to its byte and any other `%` left a literal
    `%`, so `wiki/100%25` and `50%25off.md` are ordinary paths again (WebFetch fetches them, a settings MCP url keeps
    its path instead of falling back to the base). A round whose bytes are not UTF-8 (overlong `%c0%ae`, a bare
    `%E9`) is refused, never taken as stable (`%2e%2e%2f%` is `../%`, refused). `..;` and `.;` match as prefixes
    (`..;jsessionid=1`, `%2e%2e%3bfoo`). Tested: the round cap (`A` encoded four times is refused, three times is
    not), the not-UTF-8 branch, and an echoed credential reaching the model as `[REDACTED]` through WebFetch (a 200)
    and an MCP tool result.
  - The gateway session-token fixtures pinned at mlpal-assistants-service `a45fe8f`
    (`test/fixtures/p6-session-token/`, read from the local object store): the 401 and both 403 bodies replayed
    through the client (re-read and retry, `sessionTokenRejected`, the access refusal with the gateway's model), a
    token built from the claims vector sent verbatim; the audit event and the usage row are gateway-internal and
    skipped by name.
### P4: the sandbox profile seams — the HOP platform declaration, the stdio process host, hooks elsewhere (2026-10-28)

- No protocol change.
- HOP schema (`mlpal/hop-v1`, additive; the platform declaration as the controller ruled it 2026-10-28):
  `sandbox: {size_class?: 1c2g|2c4g, template?: hands|<name>@<version>, egress?: [host | host:port]}`,
  `workspace: {policy?: ephemeral|session|persistent}`, `credentials: [{ref, tool, host, header}]` (by reference
  only; a `value` key is refused with its own message), `memory.promotion?: auto|review` and
  `memory.limits?: {max_nodes?, max_bytes?, max_write_bytes?}` (inherited per field) beside the existing `memory.reads`/`writes`, and P4's
  `processes: {mcp_stdio?: [{name, argv, env_names}], hooks?, lsp?}`. Validation and data only (`Profile.sandbox`,
  `.workspace`, `.credentials`, `.processes`, `.memory.promotion`, `.memory.limits`, snake-case as written); a child
  overrides per field, a list whole. Unknown keys still fail, the old `sandbox.size` and `sandbox.egress.allow`
  shapes included; inline env values, workspace volume/outputs/idle/retention and secrets are the platform's.
- `ProcessHost` / `ProcessHostTransport` (`mcp/process-host.ts`): `StdioServerConfig.host` runs a stdio MCP
  server's process through the host (the sandbox's `exec/stream` in hosted mode) with the SDK's own framing, so
  the MCP client is unchanged. Without `host` a stdio server is the local child it always was.
- `CommandHook` takes `runner?: CommandRunner`: the command, the event JSON as `stdin` and the hook's timeout go
  to the runner (one non-detached sandbox exec in hosted mode); exit 2 still blocks, a runner that throws is a
  no-op. Without a runner the hook is the local `/bin/bash -c` as before.
- `HandsExecOptions.stdin`: written to the command's stdin whole.
### W3 P5: the memory store client (contract P5 1.3, 2026-10-28)

- No protocol change.
- `MemoryStoreClient` (`store/memory-store.ts`): the routes the engine's memory rung calls under the grant's `url`
  (the full base, `{MEMORY_URL}/api/v1`): `checkpoint` (`POST /memory/checkpoint`, staged under the token's run),
  `search`, `projection`, `promote` (`POST /memory/stores/<store>/runs/<run_id>/promote`, the store id with its
  slash). The bearer is the memory token, read per request; a 401 re-reads it once, then
  `MemoryUnauthenticatedError`. `X-Session-Id` / `X-Run-Id` / `X-Hop` / `X-Origin` are trace headers only: the store
  takes the run and session from the token.
- Errors by `detail.code` (FastAPI's `{"detail": {"code", "message", …}}`): `MemoryUnauthenticatedError` (401),
  `MemoryScopeForbiddenError` (403), `MemoryUnknownError` (404 `unknown_store` / `unknown_run`),
  `MemoryVersionConflictError {key, currentVersion}` (409), `MemoryWriteTooLargeError {size, limit}` and
  `MemoryStoreFullError {measure: nodes|bytes, limit}` (413), `MemoryInvalidPreconditionError {key}` (422),
  `MemoryUnavailableError` (5xx, or `unreachable`); any other code (`note_not_staged`, `already_decided`) is a
  `MemoryStoreError` with it. A string or list `detail`, or no body, is `http_<status>` with no fields.
- `promote` answers `promoted {storeVersion, promoted, conflicts}`, `pending {proposalId}`, `rejected {proposalId}`
  or `empty {storeVersion}`; any other body is `invalid_response`, never a guessed state.
- `parseMemoryGrant(raw)`: RunContext `memory` typed at the boundary (`null` = no memory policy); a field the engine
  cannot use throws `MemoryGrantError` naming it.
- Tests: `test/fake-memory-store.ts`, the store per P5 1.3 (`/api/v1`, the envelope, preconditions on keyed kinds
  against the promoted store, distinct-value versions, `note_not_staged`, conflicts left staged and reported,
  `store_full` on nodes and bytes, 404 `unknown_store` / `unknown_run`, store ids with the slash or
  percent-encoded, JWT-shaped engine tokens), pinned with the client on W5's fixture
  (`test/fixtures/memory-store/fixture.json`, memory-graph e9b18ab, SHA256 c0662f00…) by
  `memory-store.contract.test.ts`.
- Re-pinned on P5 1.5 (W5 approved): the fixture from memory-graph 99ea163 (SHA256 ad59639e…2f213). The client is
  unchanged; every new error maps to its class (`sealed`, `store_full {nodes, limit}`, `unknown_store`,
  `unknown_proposal`, `invalid_request`, the control `scope_forbidden`s). The fake follows the bodies that changed: a
  run's checkpoint after it promoted or proposed is 409 `sealed`, an engine token outside the engine's routes is 403
  `scope_forbidden`, and its tokens carry `kid: memory`, `aud`, `iss`, `iat` and a 3600 s lifetime.

### Engine store, D-2: the instance writer token (2026-10-28)

- No protocol change.
- `SessionStoreClient.create(sid, body)` (`POST /sessions`): control's, and the instance writer token's (role
  `engine`, scope `{owner, publication}`, no `sid` or `lease_id`) for a session of its scope. 201 or 200 (the same
  identity again) → the projection; 409 `session_exists` → `SessionExistsError`; a 403 or a 422 code → `StoreHttpError`
  with its code. `CreateSessionBody` leaves `unit` out under the writer token (the store takes it from the token)
  and `hop.digest` out when the engine does not know it; `SessionProjection.hop.digest` is `string | null` (null
  when the session was created without one).
- `lease` is also the writer token's, on any session of its scope.
- `sessionStore.writeTokenFile` (default `/run/instance/session_store_write_token`): the writer token's file, which
  box A replaces in place; re-read by path on each use.
- The fake session store, kept to mlpal-harness-stack ef6f888 (its 66 contract fixtures, the writer token's
  thirteen among them): `writerToken(owner, publication, unit)`. Such a token creates sessions of its scope (an
  owner, publication or unit other than its own → 403; no body `unit` → the token's; the same identity again → 200,
  another → 409 `session_exists`), and leases, renews, releases, appends to and reads any session of its scope.
  Outside it a session is unknown, `404 unknown_session`, for writes and reads alike (no probing); it lists nothing.
  The projection's `hop.digest` is null when the session was created without one.

### Protocol 0.22.5: `SessionStoreGrant`, the session store credential on the messages that write (2026-10-27)

- Additive over 0.22.4; every 0.22.4 frame remains valid.
- `SessionStoreGrant {leaseId?, token, url?}`: the P1 lease a remote-store engine writes under, the engine-role
  token for it, and the store's base url when the engine has none configured (phase 1 token delivery, seam P2).
  Held in memory for the turn; never logged or persisted.
- `store?: SessionStoreGrant` on `run`, `permission_response`, `question_response` and `approval_response`. A
  `file`-mode engine ignores it; a multi-session remote-store engine refuses a writing message without it.

### Engine store, slice 3: the harness side (2026-10-27)

- No protocol change beyond 0.22.5 (above).
- A resumed turn rebuilds its end-of-turn counters from the turn's entries: its model calls (the assistant
  entries since the turn's first user entry; an answered head is counted by the first iteration), its edits in
  all and per file (successful results of the tools tagged `edits`), and whether a check ran and passed (the
  `executes` tools' commands against the HOP's verify vocabulary, an env-broken output not counting as passed).
  The self-check, the anti-churn breaker and `maxTurns` act as they would have in the live turn. Whether a nudge
  already fired before the restart is not rebuilt: a resumed turn may give the one nudge again.
- A resumed answer spends no classifier call (`classifyStart`): the answer is on record, and the rung stays unset.
- `RemoteStore` has one "goes alone" threshold, the batcher's `batchMaxBytes` (`AppendBatcher.batchMaxBytes`),
  and an event over it reaches `head()`, `read()` and `tail()` only once the store acknowledged it, so no view
  shows an entry the store may still refuse.
- What yodex serve's remote backend needs: the `sessionStore` settings (`backend` `file` | `remote`, `url`,
  `tokenFile`, `readTokenFile`, `leaseTtlS` 1–60, `deltaFlushMs`, `batchMaxEvents`, `batchMaxBytes`,
  `maxEventBytes`, `appendTimeoutMs`; defaults as box A runs the store); `SessionStoreClient.list` and `listAll`
  (`GET /sessions`, paged by `next_after_id`; a scoped reader's owner and publication are imposed by the store);
  `inFlightTurn(entries)`, the rule `resume()` uses, exported for a host deciding whether to resume; and
  `LeaseKeeper.drop()`, which stops renewing without giving the lease back, for a writer that lost its place
  (`seq_conflict`): it must neither keep the lease alive nor hand it on.
- `parkHeadless: "every_ask"` parks a run on any ask with no answerer, not only a §10 safety edge: the result is
  `needs_approval` with `pendingApproval {command, reason: "approval_required"}`. `true` keeps its meaning. yodex
  uses it for a turn it resumes with nobody attached.
- The fake session store's projection drops live asks at `done` and `question_parked` (the store's `end_turn`,
  mlpal-harness-stack c921134).

### Engine store, slice 2: the side-effect key and resume (2026-10-27)

- No protocol change. `run()` is unchanged in what it persists to the conversation; its body after the user turn
  is now one private generator `turn()` that `resume()` enters too.
- `Store` gains two optional methods, implemented by both backends: `appendEvent(sessionId, kind, data)` (an
  event that is not a conversation entry, resolving once it is durable where the backend can resume:
  `RemoteStore` appends a top-level event of that kind and resolves on the store's acknowledgement, to its seq;
  `LocalStore` writes `{kind, ...data}` to the `events` log channel and resolves when it is queued, since file
  mode never resumes, and `YODEX_LOG=off` turns its markers off) and `readEvents(sessionId, kind)` (the data of
  those events, in order).
- The side-effect key: before a tool that is not read-only for its input runs (after the PreToolUse hooks and
  the permission decision), the loop appends `tool_started {toolUseId, name, ts}` (stamped like the run's other
  records) and awaits it, so on the remote store the marker is acknowledged before the effect can happen, and a
  refused marker (a lost lease) stops the tool. A blocked or denied call leaves no marker. File mode writes one
  more `events` record per such tool.
- `AgentSession.resume()` continues a turn a dead engine left in flight. With no turn since the last `result` or
  `error` it returns `{resumed: false}` and writes nothing. Otherwise the head's tool calls without a result are
  settled: one with a `tool_started` marker is never run again and gets an error result
  `INTERRUPTED_TOOL_RESULT` (exported); one without runs now, through the normal path. The turn then continues
  from the head without a new user entry, to its result, and `{resumed: true}`. A head whose model call had
  answered without a tool call is the first iteration's answer, with no second model call, and the
  end-of-turn path runs (the max_tokens continuation, the self-check, the background wait, Stop hooks, owed
  handoff replies). Its counters are rebuilt from the turn's entries (slice 3, above); the escalation rung is
  not carried across a restart. The head is the last user, assistant or tool_result entry (a trailing sub-agent entry
  is not); the run's author is the turn's first user entry not seeded by the system; its result counts the
  turn's model calls before the restart. `markInterrupted` (file mode) is untouched, and `resume()` writes no
  `result {interrupted}`.
- A tool result the session store refuses as too large (`EventTooLargeError`, now in `store/errors`) is replaced
  by an error result for the model: `the tool's result of <N> MiB exceeds the session store's event limit of
  <M> MiB; read a smaller range or write it to a file`; the run goes on. This holds with the store's limit not
  configured: an event over the batch size goes out alone, and `RemoteStore` waits for the store's answer before
  the append returns, so the store's `413 event_too_large` reaches the loop before the model or the stream sees
  the result.
- The session-store contract fixtures are those of mlpal-harness-stack `c921134`, with the one-large-event rule
  (`append-200-large-event`, `append-413-event-too-large`).
- The loop writes no `error` entry for anything a run survives (pinned by a test with a failing hook).
- Slice 1 follow-ups: `LeaseKeeper` aborts every renew in flight (or waiting to retry) on adopt, release and
  loss, and orders renews by a count, not a send time, so a wall-clock step back cannot lose a healthy lease;
  the client's retry wait ends when the caller's signal aborts, and its timer is unref'd.

### Engine store, slice 1: `RemoteStore` added; no behaviour change for file mode (2026-10-27)

- No protocol change. `LocalStore` (the `file` backend) is untouched; nothing constructs the new backend yet
  (the loop's flush points are slice 2, yodex's `--session-store remote` is slice 3).
- Built to the real session store's contract (mlpal-harness-stack `docs/API.md`, "session-store"; its contract
  fixtures are vendored in `test/fixtures/session-store`). **An engine cannot take its own lease**: leasing is
  control-role only, and an engine token (`sid`, `lease_id`) may renew, release, append and read under the
  lease it was handed (per turn in phase 1; at start in phase 2).
- `SessionStoreClient`: P1 over an injected `fetch`, with the bearer from a `tokenProvider` read per request.
  `lease` (control), `renew` (sends `ttl_s`; a lapsed lease is never revived), `release`, `append` /
  `appendEncoded` (data serialized once, the body assembled once before any attempt), `read` (`limit` ≤ 500),
  `readAll` (pages until a page ends at `last_seq`: a page is cut at 500 events or 4 MiB, so a short page is not
  the end; never asks past the head), `projection` (`parks`, `park`, `lease`, and `refusal`, the typed refusal
  the last turn ended on, which is then also `stopReason`), `stream` (an async iterator of `{seq, kind, data}`;
  the store's end of a stream at token expiry, shutdown or erasure, and the caller's abort, finish it normally so
  the caller reconnects after its last seq; `503 stream_capacity` and `429 too_many_streams` throw
  `StreamBusyError` with `retryAfterS`). Retries: every route retries `503 store_busy` and `503 session_busy`
  after `Retry-After`; `append` also retries a network failure or any 5xx with the same `after_seq` (the store
  answers a replay with the original seqs); one budget per call, 3 attempts or 30 s, whichever ends first. Each
  attempt times out after 20 s by default (`timeoutMs`); a caller's `timeoutMs` can only shorten it, and its
  `signal` stops the call. Timestamps are unix milliseconds. Errors carry `status`
  and the body's `code`: `LeaseHeldError` (409 `session_leased`, `expiresAt`), `LeaseLostError` (409
  `lease_lost`, or a lease the keeper lost to its deadline), `SeqConflictError` (409 `seq_conflict`, `lastSeq`),
  `SessionNotFoundError` (404 `unknown_session`), `SessionDeletedError` (410, `deletedAt`), `BatchTooLargeError`
  (413 `batch_too_large` / `event_too_large`, with `maxEvents`, `maxBytes`, `maxEventBytes`), `StoreHttpError`
  (any other status; the base of these), `StoreUnreachableError` (no answer). No error carries the token.
- `AppendBatcher`: the single in-order writer, one batch in flight, cut at 256 events or 1 MiB summed over the
  events' `data`; an event over 1 MiB goes alone. `flush()` resolves once everything queued is acknowledged.
  `append` serializes at once and throws on data it cannot serialize. One event over the store's
  `max_event_bytes` (the `maxEventBytes` option, from the host's `sessionStore.maxEventBytes`, or learned from the
  store's `413 event_too_large`) is refused alone with `EventTooLargeError {bytes, limit}` and the writer goes on.
  Any other failed append is fatal: queued appends reject, `onFatal` fires once, nothing is sent after.
- `LeaseKeeper`: `adopt`s the handed lease and renews at once, then every TTL/3 on its own cadence (a renew that
  never answers does not hold back the next), each renew sending `ttl_s` and giving up after TTL/3 or at the
  deadline, whichever is sooner. The lease is held until TTL − max(1 s, TTL/6) after the newest successful renew
  was sent; a deadline timer loses it whatever is in flight, and the store's `expires_at` can only bring the
  deadline forward (the skew is logged once per lease as `store.lease_clock_skew`, and named in a loss it
  caused). A loss (`lease_lost` or the deadline) fires `onLost`, aborts the `signal` (abandoning any renew in
  flight, so none lands after it) and makes `leaseId` throw the `LeaseLostError`. A second `adopt` stops the old
  renews and makes a fresh `signal`.
- `DeltaCoalescer`: merges consecutive text or thinking deltas into one event per 250 ms; other frames pass
  through in order.
- `RemoteStore implements Store`: one session under one lease. `open()` reads the log once; reads answer from
  memory, including what is queued, as copies. Entries go out as kind = `payload.type` (`ENTRY_KINDS`), logs as
  `log` `{channel, record}`, registry writes as `record` (the record or the patch, folded as merges); `appendEvent`
  for host kinds, `events()` and `lastSeq` for the host. An event too large for the store never stays in memory:
  `conversation.append` and `logs.write` reject with `EventTooLargeError`, or the entry is taken out when the
  store refuses it (logged at error level as `store.event_dropped` with its uuid, kind, bytes and the limit). The mailbox refuses `post` (`MailboxUnavailableError`); another session id is a
  `SessionMismatchError`; `close()` flushes and releases the lease.

### Protocol 0.22.4: `SandboxRefusal`, the remote sandbox at capacity (2026-10-27)

- Additive over 0.22.3; every 0.22.3 frame remains valid.
- `SandboxRefusal {code: "sandbox_capacity", reason, retryAfterS?, sandboxId?, message}`: the remote sandbox
  refused for lack of capacity, a transient "not now", never a lost session. `reason` is one of the router's
  capacity reasons `quota_global`, `quota_tenant`, `host_full`, `no_hosts`; `rate_limited` is not capacity.
  `retryAfterS` is the router's `Retry-After`, present only when it gave one.
- `sandboxRefusal?: SandboxRefusal` on `ToolResultEvent`, `ResultEvent` and `ErrorEvent`, beside `refusal`.
- Harness: `HandsCapacityError(reason, retryAfterS | null, sandboxId?)` and `CAPACITY_REASONS`, exported. A host's
  `HandsClient` throws it in place of its SDK's capacity error; the remote-hands tools then answer `isError` with its
  message (`remote sandbox at capacity (quota_global): retry after 5 s`, or `…: no retry hint`) and
  `meta.sandboxRefusal`, which the loop carries onto the `tool_result` event. Every other error reads as before.
  `err()` takes an optional `meta`, like `ok()`.
- The run-level seam is typed only: the loop's `finish` puts a `sandboxRefusal` on the `result` (with
  `reason = message`) as it does `refusal`, but nothing produces one yet (there is no mid-run auto-resume).

### Protocol 0.22.3: `ScheduleSpec.delivery.webhookSecret`, write-only (2026-10-26)

- Additive over 0.22.2; every 0.22.2 frame remains valid.
- `ScheduleSpec.delivery.webhookSecret?: string | null`: the secret the control plane HMAC-signs each webhook
  delivery with (the S8 shape: `X-Harness-Signature: sha256=<hmac hex over the raw body>`). Taken on `add_schedule`
  and `update_schedule`. Hosted, it goes to hop-service as `delivery.webhook_secret` (SCHEDULES-WIRE §5).
- On `update_schedule`, a `delivery` is the whole delivery: hop-service replaces it, so a key left out removes that
  sink, and dropping `webhook` drops its stored secret too. To rotate a secret, send `webhook` (and `mail`) with it;
  `{delivery: {webhookSecret}}` alone would remove both sinks. The one exception is `webhookSecret`: absent keeps the
  stored secret, `null` clears it (the webhook then goes unsigned and is not sent, status `no_secret`). The control
  plane, not the engine, validates its length.
- Write-only: `ScheduleView`'s `delivery` is now typed without it (`Omit<…, "webhookSecret">`), so no view, listing
  or `schedule` reply carries it; a client that reads `view.delivery.webhookSecret` no longer typechecks.
- Harness: a tool call that fails schema validation still echoes the input it received (truncated), but the values
  of keys matching `secret|token|password|api[_-]?key`, at any depth, now read `"[redacted]"` (numbers and booleans
  stay), so a secret sent alongside another schema error is not repeated.

### Protocol 0.22.2: the budget refusal's `window` and `resetsAt` (2026-10-26)

- Additive over 0.22.1; every 0.22.1 frame remains valid.
- `ModelRefusal.window?: string` (the budget window the spent cap belongs to, e.g. `daily`, `monthly`) and
  `ModelRefusal.resetsAt?: string` (ISO-8601 UTC instant the window resets); `budget_exceeded` only, present
  only when the gateway names them.
- `GatewayError.window` / `.resetAt` read `error.window` / `error.reset_at` of a non-2xx body when they are
  strings (any other type, or `reset_at: null`, is absent); nothing is parsed from the message prose.
  `budgetRefusal(model, hop, {window, resetsAt})` carries them onto the refusal and the loop passes them through
  to the run's `result` (persisted). The gateway puts them in the body since assistants-service `feat/hop-customer-keys`
  d2e0489 (`reset_at` null for a budget that never resets); an older gateway's refusals carry neither.

### The gateway's typed 403 `budget_exceeded` ends a run as a typed refusal (2026-10-26)

- `GatewayError.budgetExceeded`: the gateway's 403 whose body carries `error.code: "budget_exceeded"` (the
  Anthropic-wire envelope `{"type":"error","error":{"type":"permission_error","message":…,"code":"budget_exceeded"}}`).
  Not retried and not failed over (a 403 never is): the budget is the key's, every rung would meet it.
- The loop maps it like the gateway's `model_access_denied`: the run ends with `result` subtype `error` carrying
  `refusal: {code: "budget_exceeded", model, hop, reason: "gateway", message}` (persisted), via `budgetRefusal`.
  Any other 403 code stays an untyped error. Metric `agent.budget_exceeded` beside `agent.model_access_denied`.
- `describeProfile` drops its `HopView["tools"]` cast (protocol 0.22.1 types `include` as optional).

### Protocol 0.22.1: `budget_exceeded` refusal; `HopView.tools.include` optional (2026-10-26)

- Additive over 0.22.0; every 0.22.0 frame remains valid.
- `ModelRefusal.code` is `"model_access_denied" | "budget_exceeded"`. `budget_exceeded`: the gateway refused
  a call mid-run because a budget cap is spent (its typed 403); it rides the same `refusal` field on `error`,
  `result` and `tool_result`, with the model and the HOP, `reason: "gateway"`. A client that switches on
  `code` treats an unknown code as an untyped refusal.
- `HopView.tools.include` is optional: absent = every registered tool, `[]` = none (the harness has left an
  absent include out of `describe_hop` since f7551ef; this closes that type gap).

### HOP `tools.include`: absent = every tool, `[]` = no tools (2026-10-26)

- `Profile.tools.include` is optional. Absent = every registered tool, and a child HOP that omits it inherits
  its parent's value; `[]` = no tools, so a child writing `[]` overrides a parent's list with none; a list is
  that allowlist. The host filters at use time and warns about names it does not register.
- An enabled module's `tools` merge into `[]` and into a list; with `include` absent the merge is a no-op
  (every tool is already in). So `include: []` with a module enabled resolves to that module's tools, not to
  none; a HOP that wants no tools at all also turns its modules off.
- The builtin `coding` HOP drops `include: []` (its include is now absent, the same toolset as before).
- `describeProfile` leaves an absent `include` out of `HopView.tools`. Protocol 0.22 still types it as
  required; it becomes `include?` at the next protocol bump. No protocol change here.
- MIGRATION: a hop.yaml that wrote `tools.include: []` to mean every tool must drop the key; `[]` now means no
  tools.

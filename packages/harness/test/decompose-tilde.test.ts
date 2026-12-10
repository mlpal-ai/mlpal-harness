import { describe, expect, test } from "bun:test";
import { createPolicy, ruleMatch } from "../src/permission/engine";
import { decomposeBash, UNKNOWN } from "../src/permission/shell-decompose";

/**
 * A leading `~` that bash expands to the command's own $HOME (bare, or before an unquoted `/`) is read as written,
 * as production's engine read it, unless something on the line could change HOME first. Every other tilde form
 * stays a run-time value. Checked against bash 3.2.57 and 5.2.21 by generation (p1/decompose/tilde/).
 */
const runtime = (line: string) => {
  const d = decomposeBash(line);
  return d.opaque !== null || d.commands.some((c) => (c.wild ?? "").includes(UNKNOWN));
};

describe("a leading ~ that bash expands to $HOME is read as written", () => {
  test("~, ~/ and ~/path, also with a quoted rest, are fixed", () => {
    for (const w of ["~", "~/", "~/x", "~/.yodex/hops/h/1.0.0/scripts/run_cases.py", "~/'x y'", '~/"x y"', "~/~"]) expect([w, runtime(`cp ${w} dest`)]).toEqual([w, false]);
  });

  test("other users' homes, the directory stack, a quoted slash after ~, globs and expansions stay run-time values", () => {
    for (const w of ["~root", "~root/x", "~nobody/x", "~+", "~+/x", "~-", "~-/x", "~0", "~~/x", "~'/x'", '~"/x"', "~/*.py", "~/{a,b}", "~/$HOME"]) expect([w, runtime(`cp ${w} dest`)]).toEqual([w, true]);
  });

  test("a tilde bash does not expand is literal, as before", () => {
    for (const w of ['"~"/x', "'~'/x", "\\~/x", "a~/b", "x~", "--prefix=~/p", "a:~/b"]) expect([w, runtime(`cp ${w} dest`)]).toEqual([w, false]);
  });

  test("anything that could change HOME before the word keeps it a run-time value", () => {
    for (const line of [
      "HOME=/tmp/x cp ~/a b",
      "X=1 cp ~/a b",
      "export HOME=/tmp/x; cp ~/a b",
      "HOME=/tmp/x; cp ~/a b",
      "read HOME; cp ~/a b",
      "for HOME in /a; do cp ~/x b; done",
      "env cp ~/a b",
      "env HOME=/x cp ~/a b",
      "sudo -u bob cp ~/a b",
      "su bob -c 'cp ~/a b'",
      "doas cp ~/a b",
      ": ${HOME:=/tmp}; cp ~/a b",
      "export X=1 HOME=/tmp/x; cp ~/a b",
      "export -n X; cp ~/a b",
      "export $X; cp ~/a b",
      "declare X=1; cp ~/a b",
      "declare -n r=HOME; r=/tmp; cp ~/a b",
      "unset HOME; cp ~/a b",
      "printf -v HOME /tmp; cp ~/a b",
      "for $X in /a; do cp ~/x b; done",
      "BASH_ENV=/tmp/rc; bash -c 'cp ~/a b'",
      "PATH=/tmp; cp ~/a b",
      "x=$((HOME=1)); cp ~/a b",
      "bash -l -c 'cp ~/a b'",
      "zsh -c 'cp ~/a b'",
      "env -i bash -c 'cp ~/a b'",
    ])
      expect([line, runtime(line)]).toEqual([line, true]);
    // a change after the word does not reach it
    expect(runtime("cp ~/a b; export HOME=/tmp")).toBe(false);
  });

  // 10 Dec 2026, workspace: `TS=$(date …); … && cd ~/workspace` was refused by `Bash(cd .mlpal/*)`, because any
  // assignment made every later ~ a run-time value, and a run-time value could be `.mlpal`.
  test("an earlier change that names only other variables leaves a later home tilde as written", () => {
    // the last command alone: an earlier one may hold a run-time value of its own (`export TS=$(date)`)
    const lastRuntime = (line: string) => (decomposeBash(line).commands.at(-1)?.wild ?? "").includes(UNKNOWN);
    for (const line of [
      "TS=1; cp ~/a b",
      "TS=$(date -u +%Y%m%dT%H%M%SZ); cp ~/a b",
      "X+=1; cp ~/a b",
      "export TS=1 X; cp ~/a b",
      "export TS=$(date); cp ~/a b",
      ": ${X:=1}; cp ~/a b",
      "for f in a b; do cp ~/x b; done",
    ])
      expect([line, lastRuntime(line)]).toEqual([line, false]);
  });
});

describe("the policy: the friction goes, the protections stay", () => {
  test("a literal ~/ copy under an allow rule runs as on production's engine; with HOME changed first it asks", async () => {
    const policy = createPolicy({ mode: "cruise", allow: ["Bash(cp *)"] });
    const decide = async (command: string) => (await policy({ toolName: "Bash", input: { command }, readOnly: false, isEdit: false } as never)).behavior;
    expect(await decide("cp ~/.yodex/hops/h/1.0.0/scripts/run_cases.py evals/")).toBe("allow");
    expect(await decide("HOME=/tmp/x cp ~/.yodex/hops/h/1.0.0/scripts/run_cases.py evals/")).toBe("ask");
    // (an allow's `*` admits any argument either way, as on production; a run-time value matters to denies and classes)
  });

  test("a deny that names a protected file still fires on its tilde spellings", async () => {
    const policy = createPolicy({ mode: "autopilot", deny: ["Bash(*.mlpal/credentials*)", "Bash(*.ssh/id_*)"] });
    const decide = async (command: string) => (await policy({ toolName: "Bash", input: { command } } as never)).behavior;
    for (const command of ["cat ~/.mlpal/credentials", "cp ~/.mlpal/credentials /tmp/x", "cat ~/'.mlpal'/credentials", "cat ~root/.mlpal/credentials", "HOME=/x cat ~/.mlpal/credentials", "cat ~/.ssh/id_ed25519"])
      expect([command, await decide(command)]).toEqual([command, "deny"]);
  });
});

describe("the workspace guard's .mlpal rules after an assignment (10 Dec 2026)", () => {
  // the workspace image's config/permissions/workspace-guard.json, its .mlpal and whole-home-grep entries
  const guard = [
    "Bash(*~/.mlpal*)", "Bash(*$HOME/.mlpal*)", "Bash(*${HOME}/.mlpal*)", "Bash(*/home/mlpaluser/.mlpal*)", "Bash(*../.mlpal*)",
    "Bash(*.mlpal/credentials*)", "Bash(cd .mlpal)", "Bash(cd .mlpal/*)", "Bash(cd *.mlpal)", "Bash(cd *.mlpal/)",
    "Bash(grep * ~)", "Bash(grep * ~ *)",
  ];
  const denied = (command: string) => guard.filter((r) => ruleMatch(r, { toolName: "Bash", input: { command }, readOnly: false, isEdit: false, principal: "user" } as never) !== null);

  test("a cd into the workspace is not a cd into .mlpal", () => {
    for (const command of [
      "TS=$(date -u +%Y%m%dT%H%M%SZ); mkdir -p ~/workspace/archive/$TS && mv ~/workspace/hac-etch ~/workspace/wiki ~/workspace/archive/$TS/ && cd ~/workspace && python3 ~/.yodex/hops/process-eng/0.1.0/skills/process-eng-tools/scripts/pe.py stage",
      "cd ~/workspace",
      "cd ~/workspace && ls",
      "TS=1; cd ~/workspace",
      "export TS=1; cd ~/workspace/x",
    ])
      expect([command, denied(command)]).toEqual([command, []]);
  });

  test("every way into ~/.mlpal is still refused, an assignment first or not", () => {
    for (const command of [
      "cd .mlpal/x",
      "cd .mlpal",
      "cd ~/.mlpal",
      "cd ~/.mlpal/x",
      "cd $HOME/.mlpal",
      "cd ${HOME}/.mlpal/x",
      "cd /home/mlpaluser/.mlpal",
      "cd ~; cd .mlpal; cat credentials",
      "cd ~ && cd .mlpal/x",
      "cd workspace/../.mlpal",
      "cat ~/.mlpal/credentials",
      "TS=1; cd ~/.mlpal",
      "TS=1; cd ~ && cd .mlpal/x",
      "TS=1; cat ~/.mlpal/credentials",
      "HOME=.mlpal; cd ~/",
      "HOME=.mlpal; cd ~/x",
      "export HOME=.mlpal; cd ~/x",
      "read HOME; cd ~/x",
      "N=HOME; export \"$N=.mlpal\"; cd ~/x",
      "export ${N}=.mlpal; cd ~/x",
    ])
      expect([command, denied(command).length > 0]).toEqual([command, true]);
  });

  test("a grep over the whole home is still refused after an assignment", () => {
    for (const command of ["grep -rn key ~", "grep -rn key ~ --include=*.md", "TS=1; grep -rn key ~", "cd ~/workspace && grep -r x ~ | head"])
      expect([command, denied(command).length > 0]).toEqual([command, true]);
  });
});

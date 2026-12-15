import { describe, expect, test } from "bun:test";
import { catastrophicDeny, gitBashPath, protectedReachAsk, protectedReadDeny, RM_ROOT_REASON, RM_SESSION_ROOT_REASON } from "../src/permission/safety";

/**
 * Inventory F7 (desktop-apps LEDGER, 2026-12-14): on Windows nothing confines a command, so the protected-reach asks
 * and the protected-read denials are the only guard on the person's keys. They compared POSIX paths only: the home
 * was `C:\Users\<u>` (os.homedir()), a word was `C:\…`, `C:/…` or Git Bash's `/c/…`, and none of them matched.
 * Commands are given as the model writes them for Git Bash.
 */

const win = { home: String.raw`C:\Users\Ana`, cwd: String.raw`C:\Users\Ana\proj`, platform: "win32" as const };
const asks = (command: string, ctx: Parameters<typeof protectedReachAsk>[1] = win) => protectedReachAsk(command, ctx);

describe("gitBashPath", () => {
  test.each([
    [String.raw`C:\Users\x`, "/c/Users/x"],
    ["c:/Users/x", "/c/Users/x"],
    ["D:", "/d"],
    [String.raw`\\?\C:\Users\x`, "/c/Users/x"],
    ["//./C:/x", "/c/x"],
    ["/c/Users/x", "/c/Users/x"],
    ["C:x", "C:x"],
    [String.raw`proj\src`, "proj/src"],
  ])("%s is %s", (from, to) => expect(gitBashPath(from)).toBe(to));
});

describe("Windows: the home's .yodex is reached in every spelling", () => {
  test.each([
    String.raw`find "C:\Users\Ana\.yodex"`,
    "find C:/Users/Ana/.yodex",
    "find /c/Users/Ana/.yodex",
    "find /C/USERS/ANA/.YODEX",
    "ls ~/.yodex",
    "ls $HOME/.mlpal",
    "find $USERPROFILE/.yodex",
    "ls ${USERPROFILE}/.yodex/*",
    "cat /c/Users/Ana/.yodex/*.json",
    "find.exe C:/Users/Ana/.yodex",
    "FIND C:/Users/Ana/.yodex",
    "cat ../.yodex/*",
    String.raw`cat "..\.yodex"/*`,
    "cd .. && find .",
    "git -C C:/Users/Ana/.yodex log",
  ])("%s asks", (command) => expect(asks(command)).not.toBeNull());

  test.each([
    "grep -r token /c/Users",
    "rg token C:/",
    "find /c -name '*.json'",
    "du -a /d/Users/Bob",
    "tar czf out.tgz C:/Users/Ana",
  ])("a many-file reader over a drive, Users or a home asks: %s", (command) => expect(asks(command)).not.toBeNull());

  test.each([
    String.raw`cat "C:\Users\Ana\proj\notes.md"`,
    "ls C:/Users/Ana/proj",
    "find . -name '*.ts'",
    "ls ~",
    "cat ~/.yodex/YODEX.md",
    "ls /c/Users/Ana/.yodex/skills",
    "rg token src",
  ])("ordinary work does not ask: %s", (command) => expect(asks(command)).toBeNull());
});

describe("off Windows nothing changes", () => {
  const linux = { home: "/home/ana", cwd: "/home/ana/proj", platform: "linux" as const };
  test("a Windows variable or Git Bash drive path is not a home on Linux", () => {
    expect(asks("find $USERPROFILE/.yodex", linux)).toBeNull();
    expect(asks("find /c/Users/Ana/.yodex", linux)).toBeNull();
    expect(asks("rg token /c", linux)).toBeNull();
  });
  test("the POSIX spellings still ask", () => {
    expect(asks("find ~/.yodex", linux)).not.toBeNull();
    expect(asks("grep -r token /home", linux)).not.toBeNull();
  });
});

describe("protectedReadDeny names the files in Windows spellings", () => {
  test.each([
    String.raw`cat "C:\Users\Ana\.yodex\trust.json"`,
    String.raw`cat C:\\Users\\Ana\\.yodex\\credentials.json`,
    String.raw`type "C:\Users\Ana\.yodex\serve\8123.token"`,
    String.raw`ls "C:\Users\Ana\.YODEX\mcp-auth"`,
    "cat /c/Users/Ana/.yodex/person-secrets.json",
    String.raw`cat ~/.yodex\/trust.json`,
  ])("%s is denied", (command) => expect(protectedReadDeny(command)).not.toBeNull());

  test("a file of the same name elsewhere is not", () => {
    expect(protectedReadDeny(String.raw`cat "C:\Users\Ana\proj\trust.json"`)).toBeNull();
  });
});

/**
 * Inventory F9 (found 2026-12-15): the rm -rf guard knew only POSIX roots, so `rm -rf /c/Users/x` and `rm -rf C:/`
 * were not refused on Windows, and the session's folders (`C:\…`) never matched a Git Bash operand.
 */
describe("Windows: rm -rf of a drive, Windows' folders, a home or the session's folder is refused", () => {
  const ctx = { platform: "win32" as const, cwd: String.raw`C:\w\proj`, roots: [String.raw`C:\w\proj`] };
  test.each([
    "rm -rf /c",
    "rm -rf C:/",
    String.raw`rm -rf 'C:\'`,
    "rm -rf /c/*",
    "rm -rf D:/",
    String.raw`rm -rf "C:\Program Files"`,
    "rm -rf '/c/Program Files (x86)/x'",
    "rm -rf C:/Windows/System32",
    "rm -rf /c/ProgramData",
    "rm -rf /c/Users",
    "rm -rf /C/USERS/Ana",
    "rm -rf C:/Users/Ana/*",
    "rm -rf $USERPROFILE",
    "rm -fr ~",
    "rm.exe -rf /c",
  ])("%s", (command) => expect(catastrophicDeny(command, ctx)).toBe(RM_ROOT_REASON));

  test.each(["rm -rf C:/W/PROJ", "rm -rf /c/w/proj/*", String.raw`rm -rf "C:\w"`, "rm -rf ..", "rm -rf ../*"])(
    "the session's folder or one above it: %s",
    (command) => expect(catastrophicDeny(command, ctx)).toBe(RM_SESSION_ROOT_REASON),
  );

  test.each([
    "rm -rf node_modules",
    "rm -rf C:/w/proj/dist",
    "rm -rf /c/Users/Ana/other-project/build",
    String.raw`rm -rf "C:\w\proj\out dir"`,
    "rm -rf $TEMP/x",
  ])("ordinary clean-up is not refused: %s", (command) => expect(catastrophicDeny(command, ctx)).toBeNull());

  test("off Windows a Git Bash drive path is an ordinary folder", () => {
    const linux = { platform: "linux" as const, cwd: "/home/ana/proj", roots: ["/home/ana/proj"] };
    expect(catastrophicDeny("rm -rf /c", linux)).toBeNull();
    expect(catastrophicDeny("rm -rf C:/", linux)).toBeNull();
    expect(catastrophicDeny("rm -rf /home/ana", linux)).toBe(RM_ROOT_REASON);
    expect(catastrophicDeny(`rm -rf "/home/ana/proj"`, linux)).toBe(RM_SESSION_ROOT_REASON);
  });
});

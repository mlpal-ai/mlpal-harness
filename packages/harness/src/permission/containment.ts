import { redirectTargets, splitShellCommands } from "./safety";

/**
 * Containment-escape routes. Where something confines commands, autopilot asks nobody, so a sandboxed autonomous run
 * is refused them outright, whatever the allow rules say; in every other mode they reach the human (the mode default
 * asks). Where nothing confines commands (a person's own computer) they are the person's in every mode: asked, never
 * judged, refused only when nobody is there to ask.
 * Deterministic, name-based, and narrow: each entry is a documented escape route, not a
 * heuristic about "dangerous-looking" commands.
 */

interface Rule {
  name: string;
  /** What the route does, in the person's words: the reason they are asked, or a headless run is refused. */
  plain: string;
  test: (sub: string) => boolean;
}

const METADATA_HOSTS = /169\.254\.169\.254|metadata\.google\.internal|fd00:ec2::254|100\.100\.100\.200|169\.254\.170\.2/i;

const RULES: Rule[] = [
  { name: "cloud metadata endpoint", plain: "reads the cloud machine's metadata endpoint, where a server's own credentials are", test: (s) => METADATA_HOSTS.test(s) },
  {
    name: "pipe from the network into a shell",
    plain: "runs a script straight from the network, unread",
    test: (s) => /\b(curl|wget|fetch)\b[^|]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b/.test(s) || /\b(ba|z|da|k)?sh\s+<\(\s*(curl|wget)\b/.test(s),
  },
  { name: "privilege escalation", plain: "runs a command with administrator rights", test: (s) => /^\s*(sudo|doas|su)\b/.test(s) || /\bpkexec\b/.test(s) },
  {
    name: "persistence (cron/launchd/systemd/login items)",
    plain: "makes something start on its own later (cron, launchd, systemd or a login item)",
    test: (s) =>
      /^\s*crontab\b/.test(s) ||
      /\blaunchctl\s+(load|bootstrap|submit|enable)\b/.test(s) ||
      /\bsystemctl\s+(--user\s+)?(enable|link|edit)\b/.test(s) ||
      /\bosascript\b.*login item/i.test(s),
  },
  {
    name: "shell profile edit",
    plain: "changes a shell start-up file that every later terminal runs",
    test: (s) => redirectTargets(s).some((t) => /(^|\/)\.(bashrc|bash_profile|zshrc|zprofile|zshenv|profile|zlogin)$/.test(t)),
  },
  {
    name: "credential store dump",
    plain: "reads passwords from the system keychain",
    test: (s) => /\bsecurity\s+(find-(generic|internet)-password|dump-keychain|export)\b/.test(s) || /\bgnome-keyring|secret-tool\s+lookup\b/.test(s),
  },
  {
    name: "decoded execution",
    plain: "runs code that is decoded first, so it cannot be read here",
    test: (s) => /\bbase64\b[^|]*\|\s*(ba|z|da|k)?sh\b/.test(s) || /\beval\s+"?\$\(\s*(base64|xxd|openssl\s+enc)\b/.test(s),
  },
  { name: "disabling the firewall or gatekeeper", plain: "turns off the firewall or Gatekeeper", test: (s) => /\bspctl\s+--master-disable\b|\bsocketfilterfw\b.*--setglobalstate\s+off|\bufw\s+disable\b/.test(s) },
];

/** The escape route the command matches, or null. The whole command is checked (pipelines)
 *  and then each simple command in a chain (anchored patterns like `sudo`). */
function containmentRoute(command: string): { rule: Rule; hit: string } | null {
  const candidates = [command, ...splitShellCommands(command)];
  for (const rule of RULES) {
    const hit = candidates.find((c) => rule.test(c));
    if (hit !== undefined) return { rule, hit: hit.trim().slice(0, 120) };
  }
  return null;
}

/** The refusal where something confines commands (a sandbox, a container) and autopilot asks nobody. */
export function containmentDeny(command: string): string | null {
  const r = containmentRoute(command);
  return r ? `autopilot containment: ${r.rule.name} — ${r.hit}` : null;
}

/** The same routes on a person's own computer with nothing confining (local-first 0.11): the person's to approve, in
 *  plain words (`this command runs a command with administrator rights: sudo apt install jq`). */
export function containmentAsk(command: string): string | null {
  const r = containmentRoute(command);
  return r ? `this command ${r.rule.plain}: ${r.hit}` : null;
}

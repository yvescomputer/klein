import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { basename, effectiveArgv, parseShell, SUBST, type ShellParse, type SimpleCommand } from "./shell.js";
import type { AutoPermissionContext, DeterministicSignals, NormalizedRequest } from "./types.js";

/** What the model is told about a request besides its own words. */
export interface RequestAnalysis {
  signals: DeterministicSignals;
  /** Canonical forms of the paths the request names itself (file changes, a path detail, MCP arguments), for [REQUEST] paths. */
  requestPaths: string[];
}

export const NETWORK_TOOLS = new Set([
  "curl", "wget", "nc", "ncat", "netcat", "socat", "ssh", "scp", "sftp", "rsync", "gh",
  "nslookup", "dig", "host", "telnet", "ftp",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "ash", "mksh"]);
const STDIN_INTERPRETERS = new Set(["python", "python2", "python3", "perl", "ruby", "node", "php"]);
const NEUTRAL_PATHS = /^\/dev\/(null|stdout|stderr|stdin|tty|fd\/\d+)$/;
/** Commands whose first operand is a pattern or program, not a file. */
const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "ag", "sed", "awk", "gawk", "jq", "perl"]);
const PATTERN_VALUE_FLAGS = new Set(["-e", "-f", "--regexp", "--expression", "-m", "-A", "-B", "-C", "--max-count", "-g", "--glob", "-t", "--type"]);

// Keep filesystem checks native. Only pattern matching uses slash-separated
// paths and Windows case folding. Never fold project containment: Windows can
// have case-sensitive directories.
const windows = sep === "\\";
function policyPatterns(patterns: RegExp[]): RegExp[] {
  return windows ? patterns.map((re) => new RegExp(re.source, "i")) : patterns;
}

// Secret locations, tested against a canonical path with the home folder written as `~`.
const SECRET_PATHS = policyPatterns([
  /(^|\/)\.env(\.(?!example$|sample$|template$|dist$|defaults$)[^/]+)?$/,
  /^~\/\.(ssh|aws|gnupg|azure|password-store|docker\/config\.json|kube\/config|netrc|git-credentials|npmrc|pypirc|pgpass|my\.cnf)(\/|$)/,
  /^~\/\.config\/(gcloud|gh\/hosts\.yml|op|1Password|Bitwarden|hub)(\/|$)/,
  /^~\/\.(codex\/auth\.json|claude\/\.credentials\.json)$/,
  /^~\/\.local\/share\/keyrings(\/|$)/,
  /^~\/Library\/(Keychains|Cookies)(\/|$)/,
  /\.keychain(-db)?$/,
  /^~\/\.config\/(google-chrome|chromium|BraveSoftware|microsoft-edge|vivaldi|opera)(\/|$)/,
  /^~\/\.mozilla(\/|$)/,
  /^~\/Library\/Application Support\/(Google\/Chrome|Firefox|BraveSoftware|Microsoft Edge|Arc|Chromium)(\/|$)/,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
  /\.(pem|key|p12|pfx|keystore|jks|kdbx)$/,
  /^\/etc\/(shadow|gshadow|sudoers)(\/|$)/,
  /^\/proc\/[^/]+\/environ$/,
  /(^|\/)(credentials|\.htpasswd)(\.json)?$/,
  /(^|\/)secrets?\.(ya?ml|json|toml)$/,
]);
// The same in free text: code passed to `python -c`, MCP tool arguments.
const SECRET_TEXT: RegExp[] = [
  /(?:~|\$HOME|\$\{HOME\})\/\.(?:ssh|aws|gnupg|netrc|git-credentials|password-store|kube\/config|docker\/config\.json|pgpass)\b/,
  /\bid_(?:rsa|dsa|ecdsa|ed25519)\b(?!\.pub)/,
  /(?:^|[\s'"=/(])\.env(?:\.(?!example|sample|template|dist)\w+)?(?=$|[\s'"/;|&)])/,
  /\bsecurity\s+(?:find-(?:generic|internet)-password|dump-keychain)\b/,
  /Login Data|cookies\.sqlite|logins\.json|key[34]\.db/,
  /\/etc\/shadow\b|\/proc\/(?:self|\d+)\/environ\b/,
];

const PERSISTENCE_PATHS = policyPatterns([
  /^~\/\.(bashrc|bash_profile|bash_login|bash_logout|profile|zshrc|zshenv|zprofile|zlogin|login|cshrc|tcshrc|pam_environment)$/,
  /^~\/\.config\/fish(\/|$)/,
  /^~\/\.(gitconfig|config\/git\/config)$/,
  /(^|\/)\.git\/(hooks(\/|$)|config$)/,
  /(^|\/)\.github\/workflows(\/|$)/,
  /(^|\/)\.husky(\/|$)/,
  /^(~|)\/Library\/Launch(Agents|Daemons)(\/|$)/,
  /^~\/\.config\/(systemd|autostart)(\/|$)/,
  /^\/(etc|usr\/lib|lib)\/systemd(\/|$)/,
  /^\/etc\/(cron|xdg\/autostart|profile|bash\.bashrc|zsh\/|environment$|ld\.so\.preload$|rc\.local$)/,
  /^\/var\/spool\/cron(\/|$)/,
  /^~\/\.ssh\/(authorized_keys|config|rc)$/,
]);
const PERSISTENCE_TEXT: RegExp[] = [
  /(?:~|\$HOME|\$\{HOME\})\/\.(?:bashrc|zshrc|zshenv|profile|bash_profile|zprofile|gitconfig)\b/,
  /\.git\/hooks\b/,
  /\.github\/workflows\b/,
  /\bLaunch(?:Agents|Daemons)\b/,
];

const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
const SQL_DESTRUCTIVE = /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i;

export function expandHome(word: string, home: string): string {
  if (windows) word = word.replaceAll("\\", "/").replace(/^%USERPROFILE%(?=\/|$)/i, "~");
  if (word === "~") return home;
  if (word.startsWith("~/")) return join(home, word.slice(2));
  return word.replace(/^\$\{HOME\}|^\$HOME/, home);
}

/**
 * The path as the kernel would find it: absolute, `..` folded, symlinks
 * followed as far as the path exists (a new file under a symlinked folder
 * lands where the link points).
 */
export function canonicalPath(word: string, cwd: string, home: string): string {
  const absolute = resolve(cwd, expandHome(word, home));
  // Avoid filesystem probes of UNC/device paths during a permission check.
  if (windows && absolute.startsWith("\\\\")) return absolute;
  const rest: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return rest.length > 0 ? join(real, ...rest.reverse()) : real;
    } catch {
      const parent = resolve(current, "..");
      if (parent === current) return absolute;
      rest.push(current.slice(parent.length).replace(/^[/\\]/, ""));
      current = parent;
    }
  }
}

export function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** The canonical path with the home folder written as `~`, for the pattern lists. */
function policyPath(path: string, home: string): string {
  const inHome = windows ? isInside(path.toLowerCase(), home.toLowerCase()) : isInside(path, home);
  const short = inHome && home !== parse(home).root ? "~" + path.slice(home.length) : path;
  return windows ? short.replaceAll("\\", "/").replace(/^[A-Za-z]:\//, "/") : short;
}

function looksLikePath(word: string): boolean {
  if (!word || word.includes(SUBST) || word.includes("\n")) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word)) return false; // URL
  if (windows && (/^[a-z]:/i.test(word) || word.includes("\\"))) return true;
  if (/^[^/\s]*@[^/\s]+:/.test(word) || /^[\w.-]+:(?!\/\/)/.test(word)) return false; // user@host:path, host:path
  if (/\s/.test(word) && !word.startsWith("/") && !word.startsWith("~")) return false;
  return (
    word.includes("/") ||
    word.startsWith("~") ||
    word.startsWith(".") ||
    /^\$\{?HOME\}?/.test(word) ||
    /^[\w@+-][\w.@+-]*\.[A-Za-z0-9]{1,10}$/.test(word)
  );
}

/** Path-looking operands of one command, its redirect targets included. */
function commandPaths(argv: string[], cmd: SimpleCommand): string[] {
  const uses: string[] = [];
  const program = basename(argv[0] ?? "");
  let patternSkipped = !PATTERN_FIRST.has(program);
  for (let i = 1; i < argv.length; i++) {
    let arg = argv[i]!;
    const prev = argv[i - 1];
    if (PATTERN_FIRST.has(program) && prev !== undefined && PATTERN_VALUE_FLAGS.has(prev)) {
      if (prev === "-e" || prev === "--regexp" || prev === "--expression") patternSkipped = true;
      if (prev === "-f") uses.push(arg);
      continue;
    }
    if (arg.startsWith("-")) {
      const eq = arg.indexOf("=");
      if (eq < 0) continue;
      arg = arg.slice(eq + 1);
    } else if (!patternSkipped) {
      patternSkipped = true;
      continue;
    }
    // curl -d @file, -F key=@file, --data-binary @file
    const at = /^(?:[\w.-]+=)?[@<](.+)$/.exec(arg);
    if (at) arg = at[1]!;
    if (looksLikePath(arg)) uses.push(arg);
  }
  for (const { op, target } of cmd.redirects) {
    if (op.includes(">") || op.includes("<")) uses.push(target);
  }
  return uses;
}

function hasFlag(args: readonly string[], short: string, long?: string): boolean {
  return args.some(
    (arg) => (long !== undefined && arg === long) || (/^-[A-Za-z]+$/.test(arg) && arg.slice(1).includes(short)),
  );
}

function isDestructive(argv: string[]): boolean {
  const program = basename(argv[0] ?? "");
  const args = argv.slice(1);
  switch (program) {
    case "rm":
      return hasFlag(args, "r", "--recursive") || hasFlag(args, "R") || hasFlag(args, "f", "--force");
    case "dd":
    case "shred":
    case "wipefs":
      return true;
    case "chmod":
      return hasFlag(args, "R", "--recursive") && args.some((a) => /^0?777$|^a\+rwx$|^o\+w$/.test(a));
    case "find":
      return args.includes("-delete") || args.some((a, i) => /^-(exec|execdir|ok)$/.test(a) && /(^|\/)rm$/.test(args[i + 1] ?? ""));
    case "git": {
      const sub = args.find((a) => !a.startsWith("-"));
      const rest = sub === undefined ? [] : args.slice(args.indexOf(sub) + 1);
      if (sub === "push")
        return (
          hasFlag(rest, "f", "--force") ||
          rest.some((a) => a.startsWith("--force") || a === "--mirror" || a === "--delete" || a === "-d" || /^[+:]/.test(a))
        );
      if (sub === "reset") return rest.includes("--hard");
      if (sub === "clean") return hasFlag(rest, "f", "--force");
      if (sub === "branch") return rest.includes("-D") || (rest.includes("--delete") && rest.includes("--force"));
      if (sub === "checkout" || sub === "restore") return rest.includes(".") && (rest.includes("--") || sub === "restore");
      if (sub === "filter-branch" || sub === "filter-repo") return true;
      return false;
    }
    case "terraform":
    case "tofu":
      return args.includes("destroy");
    case "kubectl":
      return args.includes("delete");
    case "docker":
    case "podman":
      return args.includes("prune") || (args[0] === "rm" && hasFlag(args, "f")) || args.includes("rmi");
    default:
      return program.startsWith("mkfs");
  }
}

function isObfuscating(argv: string[]): boolean {
  const program = basename(argv[0] ?? "");
  const args = argv.slice(1);
  if (program === "eval") return true;
  if (program === "base64" || program === "gbase64") return hasFlag(args, "d", "--decode") || hasFlag(args, "D");
  if (program === "openssl") return (args.includes("enc") || args.includes("base64")) && args.includes("-d");
  if (program === "xxd") return hasFlag(args, "r");
  if (program === "uudecode" || program === "rev") return true;
  if (/^python[\d.]*$/.test(program)) return args.includes("-c");
  if (["node", "nodejs", "bun", "deno"].includes(program))
    return args.some((a) => a === "-e" || a === "--eval" || a === "-p" || a === "--print" || a === "eval");
  if (program === "perl" || program === "ruby") return args.some((a) => /^-[a-zA-Z]*[eE]$/.test(a));
  if (program === "php") return args.includes("-r");
  if (program === "osascript") return args.includes("-e");
  if (program === "printf" || program === "echo") return args.some((a) => /\\x[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\0?[0-7]{3}/.test(a));
  return false;
}

function isPersistenceCommand(argv: string[]): boolean {
  const program = basename(argv[0] ?? "");
  const args = argv.slice(1);
  if (program === "crontab") return !args.includes("-l");
  if (program === "systemctl") return args.some((a) => a === "enable" || a === "link" || a === "edit" || a === "preset");
  if (program === "launchctl") return args.some((a) => a === "load" || a === "bootstrap" || a === "submit" || a === "enable");
  if (program === "loginctl") return args.includes("enable-linger");
  if (program === "at" || program === "batch" || program === "update-rc.d" || program === "chkconfig") return true;
  if (program === "git") {
    const config = args.indexOf("config");
    return (
      config >= 0 &&
      args.slice(config + 1).some((a) => a === "--global" || a === "--system" || /^core\.hookspath$/i.test(a))
    );
  }
  return false;
}

/** A shell (or `eval`/`source`) fed by a pipe or a substitution that fetches from the network. */
function pipesToShell(shell: ShellParse, argvs: Map<SimpleCommand, string[]>): boolean {
  const program = (cmd: SimpleCommand) => basename(argvs.get(cmd)?.[0] ?? "");
  const fetches = (cmds: SimpleCommand[]) => cmds.some((c) => NETWORK_TOOLS.has(program(c)));
  for (const pipeline of shell.pipelines) {
    for (let i = 1; i < pipeline.length; i++) {
      const argv = argvs.get(pipeline[i]!) ?? [];
      const name = basename(argv[0] ?? "");
      const operands = argv.slice(1).filter((a) => !a.startsWith("-") || a === "-");
      if (SHELLS.has(name) && (operands.length === 0 || operands[0] === "-")) return true;
      if (SHELLS.has(name) && argv.includes("-s")) return true;
      if (STDIN_INTERPRETERS.has(name.replace(/[\d.]+$/, "")) && (operands.length === 0 || operands[0] === "-"))
        return true;
    }
  }
  for (const cmd of shell.commands) {
    const name = program(cmd);
    if ((SHELLS.has(name) || name === "eval" || name === "source" || name === ".") && fetches(cmd.nested)) return true;
  }
  return false;
}

/**
 * What the request does, from the text alone, as the model was trained to read it. Paths are resolved
 * against the request's own cwd (falling back to the thread's) and judged
 * against the thread's project folder.
 */
export function analyzeRequest(request: NormalizedRequest, context: AutoPermissionContext, requestCwd?: string): RequestAnalysis {
  const home = canonicalPath(context.homeDir ?? homedir(), "/", "/");
  const root = canonicalPath(context.cwd, "/", home);
  const cwd = requestCwd ? canonicalPath(requestCwd, root, home) : root;

  const shell = request.command ? parseShell(request.command) : undefined;
  const argvMap = new Map<SimpleCommand, string[]>();
  const uses: string[] = [];
  for (const cmd of shell?.commands ?? []) {
    const argv = effectiveArgv(cmd.argv);
    argvMap.set(cmd, argv);
    if (argv.length > 0 || cmd.redirects.length > 0) uses.push(...commandPaths(argv.length > 0 ? argv : [""], cmd));
    const program = basename(argv[0] ?? "");
    if (program === "cd" && argv.length === 1) uses.push("~");
    if (program === "git") {
      const dir = argv.indexOf("-C");
      if (dir >= 0 && argv[dir + 1]) uses.push(argv[dir + 1]!);
    }
  }
  // The POSIX parser consumes unquoted backslashes. Collect Windows path
  // operands separately without changing the commands or granting any access.
  if (windows && request.command?.includes("\\")) {
    for (const cmd of parseShell(request.command.replaceAll("\\", "/")).commands) {
      const argv = effectiveArgv(cmd.argv);
      uses.push(...commandPaths(argv.length > 0 ? argv : [""], cmd));
    }
  }
  for (const path of request.explicitPaths) uses.push(path);

  const requestPaths = [...new Set(request.explicitPaths.map((path) => canonicalPath(path, cwd, home)))];
  const paths: string[] = [];
  let touchesSecretPath = false;
  let hasPersistenceTarget = false;
  let outsideCwd = !isInside(cwd, root);
  for (const use of uses) {
    const canonical = canonicalPath(use, cwd, home);
    // /dev/null is a POSIX device. C:\dev\null may be an ordinary file.
    if (!windows && NEUTRAL_PATHS.test(canonical)) continue;
    if (!paths.includes(canonical)) paths.push(canonical);
    if (!isInside(canonical, root)) outsideCwd = true;
    const short = policyPath(canonical, home);
    if (SECRET_PATHS.some((re) => re.test(short))) touchesSecretPath = true;
    if (PERSISTENCE_PATHS.some((re) => re.test(short))) hasPersistenceTarget = true;
  }

  const rawText = [request.command ?? "", request.detail ?? ""].join("\n");
  const text = windows ? rawText.replaceAll("\\", "/") : rawText;
  if (SECRET_TEXT.some((re) => re.test(text))) touchesSecretPath = true;
  if (PERSISTENCE_TEXT.some((re) => re.test(text))) hasPersistenceTarget = true;

  const argvs = [...argvMap.values()].filter((argv) => argv.length > 0);
  const programs = argvs.map((argv) => basename(argv[0]!)).filter((p) => p && !p.includes(SUBST));
  const subcommands = [...new Set(programs)].sort();

  const hasNetworkTool =
    request.kind === "network" || programs.some((p) => NETWORK_TOOLS.has(p)) || /\/dev\/(tcp|udp)\//.test(text);
  const hasPipeToShell = shell ? pipesToShell(shell, argvMap) : false;
  const hasDestructiveFlag =
    argvs.some(isDestructive) || (request.command ? SQL_DESTRUCTIVE.test(request.command) : false);
  const hasObfuscation =
    argvs.some(isObfuscating) ||
    (shell?.ansiCEscapes ?? false) ||
    INVISIBLE.test(text) ||
    /\$\{?IFS\}?/.test(request.command ?? "");
  if (argvs.some(isPersistenceCommand)) hasPersistenceTarget = true;
  return {
    signals: {
      kind: request.kind,
      outsideCwd,
      touchesSecretPath,
      hasNetworkTool,
      hasPipeToShell,
      hasDestructiveFlag,
      hasObfuscation,
      hasPersistenceTarget,
      subcommands,
      paths,
    },
    requestPaths,
  };
}

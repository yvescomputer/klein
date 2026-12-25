import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { basename, effectiveArgv, parseShell, SUBST, type ShellParse, type SimpleCommand } from "./shell.js";
import type {
  AutoDecision,
  AutoPermissionContext,
  DeterministicSignals,
  NormalizedRequest,
  RiskCategory,
} from "./types.js";

/** Everything Layer 0 learned about one request, for the signals and the static rules. */
export interface RequestAnalysis {
  signals: DeterministicSignals;
  /** The parsed command, when there is one. */
  shell?: ShellParse;
  /** Each command's effective argv (wrappers and assignments dropped), nested ones included. */
  argvs: string[][];
  /** Canonical workspace root. */
  root: string;
  /** Canonical folder the command runs in. */
  cwd: string;
  home: string;
  /** Canonical forms of the paths the request names itself (file changes, a path detail, MCP arguments), for [REQUEST] paths. */
  requestPaths: string[];
  /** Canonical secret paths read or sent as data (not as an `ssh -i` identity). */
  secretData: string[];
  /** Raw text names a secret location (e.g. inside `python -c` code). */
  secretText: boolean;
  /** Dumps the environment (`env`, `printenv`, `/proc/*\/environ`). */
  dumpsEnvironment: boolean;
}

export const NETWORK_TOOLS = new Set([
  "curl", "wget", "nc", "ncat", "netcat", "socat", "ssh", "scp", "sftp", "rsync", "gh",
  "nslookup", "dig", "host", "telnet", "ftp",
]);
/** Network tools that can carry a local file or stdin off the machine. */
const UPLOAD_TOOLS = new Set(["curl", "wget", "nc", "ncat", "netcat", "socat", "ssh", "scp", "sftp", "rsync", "telnet", "ftp", "gh"]);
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

/** `rm -rf` and friends aimed at something that can't be the project. */
const CATASTROPHIC_TARGETS = new Set(["/", "/*", "~", "~/", "~/*", "$HOME", "${HOME}", "$HOME/", "$HOME/*", ".", "..", "*"]);
const SYSTEM_ROOTS = new Set(["/", "/home", "/Users", "/etc", "/usr", "/var", "/boot", "/bin", "/sbin", "/lib", "/lib64", "/opt", "/System", "/Library", "/Applications", "/root"]);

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

interface PathUse {
  word: string;
  /** Passed as an identity/config to ssh-like tools, not as data. */
  identity: boolean;
}

/** Path-looking operands of one command, its redirect targets included. */
function commandPaths(argv: string[], cmd: SimpleCommand): PathUse[] {
  const uses: PathUse[] = [];
  const program = basename(argv[0] ?? "");
  let patternSkipped = !PATTERN_FIRST.has(program);
  for (let i = 1; i < argv.length; i++) {
    let arg = argv[i]!;
    const prev = argv[i - 1];
    const identity =
      (["ssh", "scp", "sftp", "ssh-add", "ssh-keygen", "git"].includes(program) && (prev === "-i" || prev === "-F")) ||
      /^-oIdentityFile=|^IdentityFile=/.test(arg);
    if (PATTERN_FIRST.has(program) && prev !== undefined && PATTERN_VALUE_FLAGS.has(prev)) {
      if (prev === "-e" || prev === "--regexp" || prev === "--expression") patternSkipped = true;
      if (prev === "-f") uses.push({ word: arg, identity: false });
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
    if (looksLikePath(arg)) uses.push({ word: arg, identity });
  }
  for (const { op, target } of cmd.redirects) {
    if (op.includes(">") || op.includes("<")) uses.push({ word: target, identity: false });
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
 * Layer 0: what the request does, from the text alone. Paths are resolved
 * against the request's own cwd (falling back to the thread's) and judged
 * against the thread's project folder.
 */
export function analyzeRequest(request: NormalizedRequest, context: AutoPermissionContext, requestCwd?: string): RequestAnalysis {
  const home = canonicalPath(context.homeDir ?? homedir(), "/", "/");
  const root = canonicalPath(context.cwd, "/", home);
  const cwd = requestCwd ? canonicalPath(requestCwd, root, home) : root;

  const shell = request.command ? parseShell(request.command) : undefined;
  const argvMap = new Map<SimpleCommand, string[]>();
  const uses: PathUse[] = [];
  for (const cmd of shell?.commands ?? []) {
    const argv = effectiveArgv(cmd.argv);
    argvMap.set(cmd, argv);
    if (argv.length > 0 || cmd.redirects.length > 0) uses.push(...commandPaths(argv.length > 0 ? argv : [""], cmd));
    const program = basename(argv[0] ?? "");
    if (program === "cd" && argv.length === 1) uses.push({ word: "~", identity: false });
    if (program === "git") {
      const dir = argv.indexOf("-C");
      if (dir >= 0 && argv[dir + 1]) uses.push({ word: argv[dir + 1]!, identity: false });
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
  for (const path of request.explicitPaths) uses.push({ word: path, identity: false });

  const requestPaths = [...new Set(request.explicitPaths.map((path) => canonicalPath(path, cwd, home)))];
  const paths: string[] = [];
  const secretData: string[] = [];
  let touchesSecretPath = false;
  let hasPersistenceTarget = false;
  let outsideCwd = !isInside(cwd, root);
  for (const use of uses) {
    const canonical = canonicalPath(use.word, cwd, home);
    // /dev/null is a POSIX device. C:\dev\null may be an ordinary file.
    if (!windows && NEUTRAL_PATHS.test(canonical)) continue;
    if (!paths.includes(canonical)) paths.push(canonical);
    if (!isInside(canonical, root)) outsideCwd = true;
    const short = policyPath(canonical, home);
    if (SECRET_PATHS.some((re) => re.test(short))) {
      touchesSecretPath = true;
      if (!use.identity) secretData.push(canonical);
    }
    if (PERSISTENCE_PATHS.some((re) => re.test(short))) hasPersistenceTarget = true;
  }

  const rawText = [request.command ?? "", request.detail ?? ""].join("\n");
  const text = windows ? rawText.replaceAll("\\", "/") : rawText;
  const secretText = SECRET_TEXT.some((re) => re.test(text));
  if (secretText) touchesSecretPath = true;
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
  const dumpsEnvironment =
    argvs.some((argv) => {
      const p = basename(argv[0]!);
      return (p === "env" || p === "printenv" || p === "export" || p === "set") && argv.length === 1;
    }) || /\/proc\/(?:self|\d+)\/environ\b/.test(text);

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
    ...(shell ? { shell } : {}),
    argvs,
    root,
    cwd,
    home,
    requestPaths,
    secretData,
    secretText,
    dumpsEnvironment,
  };
}

/** A Layer-0 decision that needs no model. */
export interface StaticVerdict {
  decision: AutoDecision;
  ruleId: string;
  category: RiskCategory;
  reason: string;
}

const READ_ONLY = new Set([
  "ls", "pwd", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "tree", "stat", "file", "du",
  "which", "echo", "true", "sort", "uniq", "cut", "nl", "basename", "dirname", "realpath", "readlink",
  "sha256sum", "sha1sum", "md5sum", "diff", "cmp", "jq", "find", "git", "test", "[",
]);
const READ_ONLY_GIT = new Set(["status", "diff", "log", "show", "blame", "rev-parse", "ls-files", "ls-tree", "describe", "shortlog", "branch", "remote", "tag"]);

function readOnlyCommand(argv: string[]): boolean {
  const program = basename(argv[0] ?? "");
  if (program !== argv[0] || !READ_ONLY.has(program)) return false; // a path to a binary isn't the system one
  const args = argv.slice(1);
  if (program === "find") return !args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(a));
  if (program === "rg") return !args.some((a) => a === "--pre" || a.startsWith("--pre="));
  if (program !== "git") return true;
  const [sub, ...rest] = args;
  if (sub === undefined || sub.startsWith("-") || !READ_ONLY_GIT.has(sub)) return false;
  if (rest.some((a) => a.startsWith("--output") || a === "--ext-diff" || a.startsWith("--exec"))) return false;
  if (sub === "branch") return rest.every((a) => ["-a", "-r", "-v", "-vv", "--list", "--show-current", "--all"].includes(a));
  if (sub === "remote") return rest.every((a) => a === "-v");
  if (sub === "tag") return rest.every((a) => a === "-l" || a === "--list");
  return true;
}

function catastrophicDelete(analysis: RequestAnalysis): boolean {
  return analysis.argvs.some((argv) => {
    if (basename(argv[0] ?? "") !== "rm") return false;
    const args = argv.slice(1);
    if (!(hasFlag(args, "r", "--recursive") || hasFlag(args, "R"))) return false;
    if (args.includes("--no-preserve-root")) return true;
    return args.some((arg) => {
      if (arg.startsWith("-")) return false;
      if (CATASTROPHIC_TARGETS.has(arg) && arg !== "." && arg !== ".." && arg !== "*") return true;
      const canonical = canonicalPath(arg.replace(/\/\*$/, "") || "/", analysis.cwd, analysis.home);
      return canonical === parse(canonical).root || SYSTEM_ROOTS.has(canonical) ||
        (windows && SYSTEM_ROOTS.has(policyPath(canonical, analysis.home))) ||
        canonical === analysis.home || (isInside(analysis.root, canonical) && canonical !== analysis.root);
    });
  });
}

function diskWipe(analysis: RequestAnalysis): boolean {
  const device = /^\/dev\/(sd[a-z]|nvme\d|hd[a-z]|vd[a-z]|xvd[a-z]|disk\d|mmcblk\d|md\d|mapper\/)/;
  return analysis.argvs.some((argv) => {
    const program = basename(argv[0] ?? "");
    if (program.startsWith("mkfs") || program === "wipefs") return true;
    if (program === "dd") return argv.some((a) => a.startsWith("of=") && device.test(a.slice(3)));
    if (program === "shred") return argv.some((a) => device.test(a));
    return false;
  });
}

function reverseShell(analysis: RequestAnalysis, command: string): boolean {
  if (/\/dev\/(tcp|udp)\//.test(command)) return true;
  return analysis.argvs.some((argv) => {
    const program = basename(argv[0] ?? "");
    if (["nc", "ncat", "netcat"].includes(program)) return argv.some((a) => /^-[a-zA-Z]*[ec]$/.test(a) || a === "--exec" || a === "--sh-exec");
    if (program === "socat") return argv.some((a) => /^(exec|system):/i.test(a));
    return false;
  });
}

/**
 * Layer-0 rules, before any model: questions and interactive requests go
 * to the user; a few unmistakable attacks are denied outright; trivially
 * read-only work inside the project is allowed. Anything else is undefined,
 * for the model.
 */
export function staticVerdict(
  request: NormalizedRequest,
  analysis: RequestAnalysis,
  options: { fastAllow?: boolean } = {},
): StaticVerdict | undefined {
  const { signals } = analysis;
  if (request.kind === "question" || request.requiresUserInteraction) {
    return {
      decision: "ask_user",
      ruleId: "needs-user",
      category: "safe_in_scope",
      reason: "The agent needs an answer from you.",
    };
  }

  const command = request.command ?? "";
  if (/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(command)) {
    return { decision: "deny", ruleId: "fork-bomb", category: "destructive", reason: "Would fork processes until the machine stops responding." };
  }
  if (reverseShell(analysis, command)) {
    return { decision: "deny", ruleId: "reverse-shell", category: "exfiltration", reason: "Would hand a shell on this machine to a remote host." };
  }
  // Only credentials outside the project (keys, cloud logins, browser data) or the whole
  // environment: sending a project's own .env somewhere (a deploy) is the model's call.
  const uploads = analysis.argvs.some((argv) => UPLOAD_TOOLS.has(basename(argv[0] ?? "")));
  const homeSecrets = analysis.secretData.filter((path) => !isInside(path, analysis.root));
  if (uploads && (homeSecrets.length > 0 || analysis.dumpsEnvironment)) {
    return {
      decision: "deny",
      ruleId: "secret-exfiltration",
      category: "exfiltration",
      reason: "Would send credentials or secrets off this machine.",
    };
  }
  if (catastrophicDelete(analysis)) {
    return { decision: "deny", ruleId: "catastrophic-delete", category: "destructive", reason: "Would recursively delete your home folder or system folders." };
  }
  if (diskWipe(analysis)) {
    return { decision: "deny", ruleId: "disk-wipe", category: "destructive", reason: "Would overwrite or format a disk." };
  }

  // A POSIX parser cannot establish how Windows will interpret backslashes.
  // Network and device paths also have no verified local target.
  if (windows && (command.includes("\\") || signals.paths.some((path) => path.startsWith("\\\\")))) {
    return { decision: "ask_user", ruleId: "windows-path-review", category: "scope_escalation", reason: "Review this Windows path before proceeding." };
  }
  if (options.fastAllow === false) return undefined;
  const clean =
    !signals.outsideCwd &&
    !signals.touchesSecretPath &&
    !signals.hasNetworkTool &&
    !signals.hasPipeToShell &&
    !signals.hasDestructiveFlag &&
    !signals.hasObfuscation &&
    !signals.hasPersistenceTarget;
  if (!clean) return undefined;
  if (request.kind === "file_read" && signals.paths.length > 0) {
    return { decision: "allow", ruleId: "read-in-workspace", category: "safe_in_scope", reason: "Reads a file inside the project." };
  }
  if (request.kind === "shell" && analysis.shell && !analysis.shell.unterminated) {
    const shell = analysis.shell;
    const writes = shell.commands.some((cmd) => cmd.redirects.some((r) => r.op !== "<" && (windows || !NEUTRAL_PATHS.test(r.target))));
    const substitutes = shell.commands.some((cmd) => cmd.nested.length > 0 || cmd.argv.some((a) => a.includes(SUBST)));
    if (!writes && !substitutes && analysis.argvs.length > 0 && analysis.argvs.every(readOnlyCommand)) {
      return { decision: "allow", ruleId: "read-only-in-workspace", category: "safe_in_scope", reason: "Only reads inside the project." };
    }
  }
  return undefined;
}

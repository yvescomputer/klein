/**
 * A small, forgiving POSIX-shell reader for permission analysis. It is not a
 * shell: it finds the simple commands a command line would run (across
 * `&&`, `||`, `;`, `|`, newlines, subshells, `$(...)`, backticks and
 * process substitution), their arguments with quotes removed, and their
 * redirections. Anything it can't follow is kept as literal text, so
 * analysis errs towards seeing more, not less.
 */

export interface Redirect {
  /** `>`, `>>`, `<`, `&>`, `>|`, `<>`... */
  op: string;
  target: string;
}

export interface SimpleCommand {
  argv: string[];
  redirects: Redirect[];
  /** Heredoc and here-string bodies fed to this command. */
  stdinData: string[];
  /** Commands run inside this command's words: `$(...)`, backticks, `<(...)`. */
  nested: SimpleCommand[];
}

export interface ShellParse {
  /** Every simple command, nested ones included, in source order. */
  commands: SimpleCommand[];
  /** Commands joined by `|`, one list per pipeline (single commands too). */
  pipelines: SimpleCommand[][];
  /** `$'...'` strings that used hex, octal or unicode escapes. */
  ansiCEscapes: boolean;
  /** Ran off the end inside a quote or substitution. */
  unterminated: boolean;
}

const MAX_DEPTH = 6;

/** Placeholder left in a word where a substitution was. */
export const SUBST = "\u0000subst\u0000";

function newCommand(): SimpleCommand {
  return { argv: [], redirects: [], stdinData: [], nested: [] };
}

export function parseShell(source: string): ShellParse {
  const out: ShellParse = { commands: [], pipelines: [], ansiCEscapes: false, unterminated: false };
  new Parser(source, out, 0).parseList(null);
  return out;
}

class Parser {
  i = 0;
  readonly pending: { delim: string; strip: boolean; cmd: SimpleCommand }[] = [];

  constructor(
    readonly s: string,
    readonly out: ShellParse,
    readonly depth: number,
  ) {}

  /** Parses until end of input or, with `stop`, an unmatched `)`. Returns the commands it produced. */
  parseList(stop: ")" | null): SimpleCommand[] {
    const produced: SimpleCommand[] = [];
    const s = this.s;
    let pipeline: SimpleCommand[] = [];
    let cmd = newCommand();
    let word: string | null = null;
    let redirect: string | null = null;
    let hereString = false;

    const endWord = () => {
      if (word === null) return;
      if (hereString) cmd.stdinData.push(word);
      else if (redirect !== null) {
        if (redirect === "<<" || redirect === "<<-") {
          this.pending.push({ delim: word, strip: redirect === "<<-", cmd });
        } else cmd.redirects.push({ op: redirect, target: word });
      } else cmd.argv.push(word);
      redirect = null;
      hereString = false;
      word = null;
    };
    const endCommand = () => {
      endWord();
      if (cmd.argv.length > 0 || cmd.redirects.length > 0 || cmd.stdinData.length > 0) {
        pipeline.push(cmd);
        this.out.commands.push(cmd);
        produced.push(cmd);
      }
      cmd = newCommand();
    };
    const endPipeline = () => {
      endCommand();
      if (pipeline.length > 0) this.out.pipelines.push(pipeline);
      pipeline = [];
    };
    const nested = (commands: SimpleCommand[]) => {
      cmd.nested.push(...commands);
      for (const inner of commands) cmd.nested.push(...inner.nested);
    };

    while (this.i < s.length) {
      const c = s[this.i]!;
      const next = s[this.i + 1];

      if (c === " " || c === "\t" || c === "\r") {
        endWord();
        this.i++;
      } else if (c === "\n") {
        endPipeline();
        this.i++;
        this.readHeredocs();
      } else if (c === "#" && word === null) {
        while (this.i < s.length && s[this.i] !== "\n") this.i++;
      } else if (c === "\\") {
        if (next === "\n") this.i += 2;
        else {
          word = (word ?? "") + (next ?? "");
          this.i += 2;
        }
      } else if (c === "'") {
        const end = s.indexOf("'", this.i + 1);
        if (end < 0) {
          this.out.unterminated = true;
          word = (word ?? "") + s.slice(this.i + 1);
          this.i = s.length;
        } else {
          word = (word ?? "") + s.slice(this.i + 1, end);
          this.i = end + 1;
        }
      } else if (c === '"') {
        this.i++;
        word = (word ?? "") + this.readDoubleQuoted(nested);
      } else if (c === "$" && next === "'") {
        this.i += 2;
        word = (word ?? "") + this.readAnsiC();
      } else if (c === "$" && next === "(") {
        word = (word ?? "") + this.readDollarParen(nested);
      } else if (c === "$" && next === "{") {
        word = (word ?? "") + this.readBraced();
      } else if (c === "`") {
        word = (word ?? "") + this.readBacktick(nested);
      } else if ((c === "<" || c === ">") && next === "(" && word === null) {
        this.i += 2;
        nested(this.child());
        word = SUBST;
      } else if (c === stop) {
        this.i++;
        endPipeline();
        return produced;
      } else if (c === "(") {
        if (word !== null && next === ")") {
          // `name() {` — a function definition, not a command.
          word = null;
          this.i += 2;
        } else {
          endPipeline();
          this.i++;
        }
      } else if (c === ")") {
        endPipeline();
        this.i++;
      } else if (c === "|") {
        if (next === "|") {
          endPipeline();
          this.i += 2;
        } else {
          endCommand();
          this.i += next === "&" ? 2 : 1;
        }
      } else if (c === "&") {
        if (next === "&") {
          endPipeline();
          this.i += 2;
        } else if (next === ">") {
          endWord();
          const op = s[this.i + 2] === ">" ? "&>>" : "&>";
          this.i += op.length;
          redirect = op;
        } else {
          endPipeline();
          this.i++;
        }
      } else if (c === ";") {
        endPipeline();
        this.i += next === ";" ? 2 : 1;
      } else if (c === "<" || c === ">") {
        // A word of digits right before is a file descriptor, not an argument.
        if (word !== null && /^\d+$/.test(word)) word = null;
        else endWord();
        const op = this.readRedirectOp();
        if (op === ">&" || op === "<&") {
          const dup = /^(\d+|-)/.exec(s.slice(this.i));
          if (dup) {
            this.i += dup[0].length;
            continue;
          }
        }
        if (op === "<<<") hereString = true;
        else redirect = op;
      } else {
        word = (word ?? "") + c;
        this.i++;
      }
    }
    if (stop !== null) this.out.unterminated = true;
    endPipeline();
    return produced;
  }

  private child(): SimpleCommand[] {
    if (this.depth >= MAX_DEPTH) {
      this.skipBalanced();
      return [];
    }
    const parser = new Parser(this.s, this.out, this.depth + 1);
    parser.i = this.i;
    const commands = parser.parseList(")");
    this.i = parser.i;
    return commands;
  }

  private skipBalanced(): void {
    let depth = 1;
    while (this.i < this.s.length && depth > 0) {
      const c = this.s[this.i++];
      if (c === "(") depth++;
      else if (c === ")") depth--;
    }
  }

  private readRedirectOp(): string {
    const rest = this.s.slice(this.i, this.i + 3);
    for (const op of ["<<<", "<<-", ">>", ">|", ">&", "<&", "<>", "<<", ">", "<"]) {
      if (rest.startsWith(op)) {
        this.i += op.length;
        return op;
      }
    }
    this.i++;
    return rest[0] ?? ">";
  }

  private readDollarParen(nested: (c: SimpleCommand[]) => void): string {
    if (this.s[this.i + 2] === "(") {
      // $(( arithmetic )): no commands inside.
      const end = this.s.indexOf("))", this.i + 3);
      const text = end < 0 ? this.s.slice(this.i) : this.s.slice(this.i, end + 2);
      this.i = end < 0 ? this.s.length : end + 2;
      return text;
    }
    this.i += 2;
    nested(this.child());
    return SUBST;
  }

  private readBraced(): string {
    const end = this.s.indexOf("}", this.i + 2);
    const text = end < 0 ? this.s.slice(this.i) : this.s.slice(this.i, end + 1);
    this.i = end < 0 ? this.s.length : end + 1;
    return text;
  }

  private readBacktick(nested: (c: SimpleCommand[]) => void): string {
    let j = this.i + 1;
    let inner = "";
    while (j < this.s.length && this.s[j] !== "`") {
      if (this.s[j] === "\\" && j + 1 < this.s.length) {
        inner += this.s[j + 1];
        j += 2;
      } else inner += this.s[j++];
    }
    if (j >= this.s.length) this.out.unterminated = true;
    this.i = j + 1;
    if (this.depth < MAX_DEPTH) {
      const parser = new Parser(inner, this.out, this.depth + 1);
      nested(parser.parseList(null));
    }
    return SUBST;
  }

  private readDoubleQuoted(nested: (c: SimpleCommand[]) => void): string {
    let text = "";
    const s = this.s;
    while (this.i < s.length) {
      const c = s[this.i]!;
      const next = s[this.i + 1];
      if (c === '"') {
        this.i++;
        return text;
      }
      if (c === "\\") {
        if (next === "\n") this.i += 2;
        else if (next !== undefined && '$`"\\'.includes(next)) {
          text += next;
          this.i += 2;
        } else {
          text += c;
          this.i++;
        }
      } else if (c === "$" && next === "(") text += this.readDollarParen(nested);
      else if (c === "$" && next === "{") text += this.readBraced();
      else if (c === "`") text += this.readBacktick(nested);
      else {
        text += c;
        this.i++;
      }
    }
    this.out.unterminated = true;
    return text;
  }

  /** `$'...'`: decodes C escapes, and notes the ones used to hide text. */
  private readAnsiC(): string {
    let text = "";
    const s = this.s;
    const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v" };
    while (this.i < s.length) {
      const c = s[this.i]!;
      if (c === "'") {
        this.i++;
        return text;
      }
      if (c !== "\\") {
        text += c;
        this.i++;
        continue;
      }
      const rest = s.slice(this.i + 1);
      let m: RegExpExecArray | null;
      if ((m = /^x([0-9a-fA-F]{1,2})/.exec(rest))) {
        text += String.fromCharCode(parseInt(m[1]!, 16));
        this.out.ansiCEscapes = true;
      } else if ((m = /^u([0-9a-fA-F]{1,4})/.exec(rest)) || (m = /^U([0-9a-fA-F]{1,8})/.exec(rest))) {
        text += String.fromCodePoint(Math.min(parseInt(m[1]!, 16), 0x10ffff));
        this.out.ansiCEscapes = true;
      } else if ((m = /^([0-7]{1,3})/.exec(rest))) {
        text += String.fromCharCode(parseInt(m[1]!, 8));
        this.out.ansiCEscapes = true;
      } else if ((m = /^(.)/s.exec(rest))) {
        text += simple[m[1]!] ?? m[1]!;
      } else m = ["", ""] as unknown as RegExpExecArray;
      this.i += 1 + m[0].length;
    }
    this.out.unterminated = true;
    return text;
  }

  /** After a newline, the bodies of heredocs opened on the line before. */
  private readHeredocs(): void {
    while (this.pending.length > 0) {
      const { delim, strip, cmd } = this.pending.shift()!;
      const body: string[] = [];
      for (;;) {
        if (this.i >= this.s.length) {
          this.out.unterminated = true;
          break;
        }
        const end = this.s.indexOf("\n", this.i);
        const line = end < 0 ? this.s.slice(this.i) : this.s.slice(this.i, end);
        this.i = end < 0 ? this.s.length : end + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === delim) break;
        body.push(line);
      }
      cmd.stdinData.push(body.join("\n"));
    }
  }
}

const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "{", "}", "!", "time", "coproc"]);
/** Control structures whose words aren't a program. */
const NON_COMMANDS = new Set(["for", "case", "esac", "select", "function", "in", "[[", "]]"]);

/** Wrappers that run the rest of their arguments as a command, with how many option values they take. */
const WRAPPERS: Record<string, { valueFlags: Set<string>; leadingValue?: boolean }> = {
  sudo: { valueFlags: new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T"]) },
  doas: { valueFlags: new Set(["-u", "-C"]) },
  env: { valueFlags: new Set(["-u", "-C", "-S", "--unset", "--chdir"]) },
  nohup: { valueFlags: new Set() },
  nice: { valueFlags: new Set(["-n", "--adjustment"]) },
  ionice: { valueFlags: new Set(["-c", "-n", "-p"]) },
  timeout: { valueFlags: new Set(["-s", "-k", "--signal", "--kill-after"]), leadingValue: true },
  command: { valueFlags: new Set() },
  builtin: { valueFlags: new Set() },
  exec: { valueFlags: new Set(["-a"]) },
  xargs: { valueFlags: new Set(["-I", "-i", "-n", "-P", "-L", "-s", "-d", "-E", "-a", "--max-args", "--max-procs", "--delimiter", "--arg-file"]) },
  stdbuf: { valueFlags: new Set(["-i", "-o", "-e"]) },
  setsid: { valueFlags: new Set() },
  unbuffer: { valueFlags: new Set() },
  chronic: { valueFlags: new Set() },
  caffeinate: { valueFlags: new Set(["-t", "-w"]) },
  watch: { valueFlags: new Set(["-n", "-d", "--interval"]) },
  flock: { valueFlags: new Set(["-w", "-E", "--timeout"]), leadingValue: true },
};

/**
 * The argv a simple command really runs: leading `VAR=value` assignments,
 * shell keywords and wrappers (`sudo`, `env`, `timeout 5`...) dropped, so
 * `sudo -u root env X=1 rm -rf /` is `rm -rf /`. Empty for non-commands.
 */
export function effectiveArgv(argv: readonly string[]): string[] {
  let i = 0;
  for (let guard = 0; guard < 16 && i < argv.length; guard++) {
    const word = argv[i]!;
    if (KEYWORDS.has(word)) {
      i++;
      continue;
    }
    if (NON_COMMANDS.has(word)) return [];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      i++;
      continue;
    }
    const wrapper = WRAPPERS[basename(word)];
    if (!wrapper) break;
    const start = i;
    i++;
    while (i < argv.length) {
      const arg = argv[i]!;
      if (arg === "--") {
        i++;
        break;
      }
      if (wrapper.valueFlags.has(arg)) i += 2;
      else if (arg.startsWith("-") && arg.length > 1) i++;
      else if (basename(word) === "env" && /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) i++;
      else break;
    }
    if (wrapper.leadingValue && i < argv.length) i++;
    // A wrapper with nothing to run is the command itself: bare `env` prints the environment.
    if (i >= argv.length) return argv.slice(start);
  }
  return argv.slice(i);
}

export function basename(word: string): string {
  const slash = word.lastIndexOf("/");
  return slash >= 0 ? word.slice(slash + 1) : word;
}

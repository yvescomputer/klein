// Recognizes a project's own checks (tests, lint, type checks) in the shell
// commands agents run: for a finished turn's "tests passed", and for which
// approvals can be remembered for a project. It only ever adds an offer or a
// label. Nothing is blocked or escalated because of a command's words.

export type CheckKind = "test" | "lint" | "typecheck";

const SCRIPTS: readonly [RegExp, CheckKind][] = [
  [/^(?:test|tests)(?::[\w:.-]+)?$/, "test"],
  [/^lint(?::(?!fix)[\w:.-]+)?$/, "lint"],
  [/^(?:typecheck|type-check|check-types|check:types|tsc)$/, "typecheck"],
];

/** Tools that check, by the words that start their command. */
const TOOLS: readonly [string, CheckKind][] = [
  ["vitest", "test"],
  ["jest", "test"],
  ["pytest", "test"],
  ["python -m pytest", "test"],
  ["python3 -m pytest", "test"],
  ["uv run pytest", "test"],
  ["node --test", "test"],
  ["deno test", "test"],
  ["go test", "test"],
  ["go vet", "lint"],
  ["cargo test", "test"],
  ["cargo nextest run", "test"],
  ["cargo clippy", "lint"],
  ["cargo check", "typecheck"],
  ["swift test", "test"],
  ["dotnet test", "test"],
  ["mvn test", "test"],
  ["gradle test", "test"],
  ["./gradlew test", "test"],
  ["make test", "test"],
  ["make lint", "lint"],
  ["rspec", "test"],
  ["bundle exec rspec", "test"],
  ["eslint", "lint"],
  ["oxlint", "lint"],
  ["ruff check", "lint"],
  ["mypy", "typecheck"],
  ["tsc --noEmit", "typecheck"],
];

/** Codex hands over `/usr/bin/zsh -lc 'pnpm test'`; the command is what's inside. */
export function unwrapShell(command: string): string {
  const inner = /^(?:\/\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+([\s\S]+)$/.exec(command.trim())?.[1]?.trim();
  if (inner === undefined) return command.trim();
  if (/^'[^']*'$/.test(inner)) return inner.slice(1, -1).trim();
  if (/^"[^"\\$`]*"$/.test(inner)) return inner.slice(1, -1).trim();
  // One bare word is a whole script; more would be its arguments.
  return /^[\w./:-]+$/.test(inner) ? inner : command.trim();
}

/** The check one plain command runs, its flags and all; undefined for anything else. */
function checkOf(command: string): CheckKind | undefined {
  const words = command.trim().split(/\s+/);
  if (words.some((word) => /^--(?:fix|write|update|updateSnapshot)(?:=|$)/.test(word))) return undefined;
  const runner = words[0];
  if (runner === "npm" || runner === "pnpm" || runner === "yarn" || runner === "bun") {
    let at = 1;
    while (at < words.length) {
      if (/^(?:--filter|-F)$/.test(words[at]!)) at += 2;
      else if (/^(?:--filter=\S+|-r|--recursive|-s|--silent|-w)$/.test(words[at]!)) at += 1;
      else break;
    }
    if (words[at] === "run") at += 1;
    else if (words[at] === "exec" || words[at] === "x") return toolOf(words.slice(at + 1).join(" "));
    const script = words[at] ?? "";
    return SCRIPTS.find(([pattern]) => pattern.test(script))?.[1];
  }
  if (runner === "npx" || runner === "bunx") return toolOf(words.slice(1).join(" "));
  return toolOf(words.join(" "));
}

function toolOf(command: string): CheckKind | undefined {
  return TOOLS.find(([name]) => command === name || command.startsWith(`${name} `))?.[1];
}

/** Anything a shell does beyond running one program with these arguments. */
const SHELL_SYNTAX = /[;&|<>`$(){}\\\n\r]/;

/**
 * The command an approval can remember for its project: a single check with no
 * other shell work around it. Matching later is on the whole command, so what
 * the card showed is exactly what runs without asking.
 */
export function rememberableCheck(request: {
  kind: string;
  command?: string | undefined;
  requiresUserInteraction?: boolean | undefined;
}): string | undefined {
  if (request.kind !== "shell" || request.command === undefined || request.requiresUserInteraction === true) return undefined;
  const command = unwrapShell(request.command);
  if (command.length > 300 || SHELL_SYNTAX.test(command)) return undefined;
  return checkOf(command) !== undefined ? command : undefined;
}

/** A command cut at the shell operators outside its quotes, with the operator after each part. */
function parts(command: string): { text: string; next: string }[] {
  const out: { text: string; next: string }[] = [];
  let text = "";
  let quote = "";
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at]!;
    if (quote !== "") {
      if (char === quote) quote = "";
      text += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      text += char;
    } else if (char === "\\") {
      text += char + (command[(at += 1)] ?? "");
    } else if (";|&\n".includes(char)) {
      const next = (char === "|" || char === "&") && command[at + 1] === char ? char + char : char;
      at += next.length - 1;
      out.push({ text: text.trim(), next });
      text = "";
    } else {
      text += char;
    }
  }
  out.push({ text: text.trim(), next: "" });
  return out.filter((part) => part.text !== "");
}

/**
 * How a finished shell command's tests went, or undefined when it ran none.
 * Only claims what the exit status proves: behind a pipe, `;` or `||` another
 * command's status is what came back, and after `&&` a failure may be another
 * step's. Those say "run".
 */
export function testOutcome(command: string, succeeded: boolean): "passed" | "failed" | "run" | undefined {
  const plain = unwrapShell(command).replace(/\d?>&\d|&>>?\s*\S+|\d?>>?\s*[^\s&|;]+/g, " ");
  const steps = parts(plain);
  const tests = steps.filter((step) => checkOf(step.text) === "test");
  if (tests.length === 0) return undefined;
  if (steps.some((step) => step.next !== "" && step.next !== "&&")) return "run";
  if (succeeded) return "passed";
  return steps.every((step) => checkOf(step.text) === "test" || /^cd\s/.test(step.text)) ? "failed" : "run";
}

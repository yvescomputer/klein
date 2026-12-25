import type { McpServerConfig } from "@klein-kit/core";
import type { McpServerSetting } from "./ipc.js";

// ---- command lines ----------------------------------------------------------------------------

/**
 * Split a command line into words the way a POSIX shell quotes them: '…' is
 * literal, "…" takes \" for a quote, and outside quotes a backslash escapes a
 * space or quote. Other backslashes stay, so Windows paths type as they are.
 * An unterminated quote runs to the end of the line.
 */
export function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | undefined;
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!;
    const next = line[at + 1];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
    } else if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "\\" && next === '"') word += line[++at];
      else word += char;
    } else if (/\s/.test(char)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      inWord = true;
      if (char === "'" || char === '"') quote = char;
      else if (char === "\\" && next !== undefined && /[\s'"]/.test(next)) word += line[++at];
      else word += char;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/** One word for a command line that splitCommandLine reads back unchanged. */
export function quoteWord(word: string): string {
  if (word !== "" && !/[\s'"]|\\$/.test(word)) return word;
  return `'${word.replaceAll("'", "'\\''")}'`;
}

export function joinCommandLine(command: string | undefined, args: readonly string[] | undefined): string {
  const words = [...(command ? [command] : []), ...(args ?? [])];
  return words.map(quoteWord).join(" ");
}

// ---- validation -------------------------------------------------------------------------------

export interface McpProblem {
  /** The server's position in the list. */
  index: number;
  field: "name" | "command" | "url";
  message: string;
}

function validUrl(text: string): boolean {
  try {
    const url = new URL(text.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * What stops each enabled server from starting, at most one per server.
 * Disabled ones may be left half done; they are checked when switched on.
 */
export function mcpProblems(servers: readonly McpServerSetting[]): McpProblem[] {
  const problems: McpProblem[] = [];
  const names = new Set<string>();
  servers.forEach((server, index) => {
    if (!server.enabled) return;
    const name = server.name.trim();
    if (name === "") {
      problems.push({ index, field: "name", message: "Give this server a name." });
    } else if (names.has(name)) {
      problems.push({ index, field: "name", message: `Another server is already called “${name}”.` });
    } else if (server.url !== undefined && !validUrl(server.url)) {
      problems.push({ index, field: "url", message: "Enter the server’s http:// or https:// address." });
    } else if (server.url === undefined && !server.command?.trim()) {
      problems.push({ index, field: "command", message: "Enter the command that starts this server." });
    }
    names.add(name);
  });
  return problems;
}

/**
 * The servers a new chat gets: enabled, named, and with a command or URL to
 * start from. Agents key servers by name, so the first of a name wins.
 */
export function mcpServersToStart(servers: readonly McpServerSetting[]): McpServerConfig[] {
  const names = new Set<string>();
  const result: McpServerConfig[] = [];
  for (const { enabled, ...server } of servers) {
    const name = server.name.trim();
    if (!enabled || name === "" || names.has(name)) continue;
    if (!server.url?.trim() && !server.command?.trim()) continue;
    names.add(name);
    result.push({ ...server, name });
  }
  return result;
}

// The menu under the input box: Klein's commands and the user's own after
// `/`, values after `/model ` and friends, files after `@`.
import type { CustomCommand, FileMatch } from "../shared/ipc.js";
import { activeToken, mentionFor } from "../shared/composer-tokens.js";
import type { EditorState } from "./editor.js";

export interface Builtin {
  name: string;
  /** What it takes, for the menu: "[id]". */
  args?: string;
  description: string;
}

/** `klein chat`'s own commands, in the order /help lists them. */
export const BUILTINS: readonly Builtin[] = [
  { name: "model", args: "[id]", description: "Pick the model" },
  { name: "effort", args: "[level]", description: "Set reasoning effort" },
  { name: "mode", args: "[mode]", description: "Set what the agent may do without asking" },
  { name: "agent", args: "[id]", description: "Start over with another agent" },
  { name: "new", description: "Start over with a new session" },
  { name: "steer", description: "Send the queued message into the running turn now" },
  { name: "stop", description: "Stop the running turn" },
  { name: "status", description: "Agent, model, folder, context and limits" },
  { name: "help", description: "Commands and shortcuts" },
  { name: "clear", description: "Clear the screen" },
  { name: "exit", description: "Quit" },
];

/** Commands whose argument has a menu of its own. */
export type ValueCommand = "model" | "effort" | "mode" | "agent";

export interface ValueOption {
  value: string;
  label?: string;
  detail?: string;
  current?: boolean;
}

export interface Suggestion {
  key: string;
  label: string;
  detail?: string;
  /** Goes in place of `text[start, end)`. */
  replacement: string;
  start: number;
  end: number;
  /** Enter sends it at once rather than only filling it in. */
  submit: boolean;
  /** Filling it in leaves the menu open, to go on (a folder). */
  keepOpen?: boolean;
  current?: boolean;
  kind: "builtin" | "custom" | "file" | "folder" | "value";
}

export type Token =
  | { kind: "command"; query: string; start: number; end: number }
  | { kind: "file"; query: string; start: number; end: number }
  | { kind: "value"; command: ValueCommand; query: string; start: number; end: number };

/** What the caret is in, if it's something with a menu. */
export function tokenAt(state: EditorState): Token | undefined {
  const before = state.text.slice(0, state.cursor);
  const value = /^\/(model|effort|mode|agent)\s+(\S*)$/.exec(before);
  if (value !== null) {
    return { kind: "value", command: value[1] as ValueCommand, query: value[2]!, start: state.cursor - value[2]!.length, end: state.cursor };
  }
  const token = activeToken(state.text, state.cursor);
  if (token === undefined) return undefined;
  if (token.kind === "command") return { kind: "command", query: token.query, start: 0, end: state.cursor };
  return { kind: "file", query: token.query, start: token.start, end: state.cursor };
}

/** How well `query` matches `text`: lower is better, undefined is no match. */
export function matchScore(query: string, text: string): number | undefined {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (q === "") return 3;
  if (t === q) return 0;
  if (t.startsWith(q)) return 1;
  if (t.split(/[\s:_/-]/).some((word) => word.startsWith(q))) return 2;
  if (t.includes(q)) return 3;
  // Letters in order: "nse" finds "new-session".
  let index = 0;
  for (const char of t) if (char === q[index]) index += 1;
  return index === q.length ? 4 : undefined;
}

/** A custom command's name after `/`; one named like a built-in goes by its source. */
export function customName(command: CustomCommand): string {
  return BUILTINS.some((builtin) => builtin.name === command.name) ? `${command.source}:${command.name}` : command.name;
}

const KIND_HINT: Record<CustomCommand["kind"], string> = { command: "command", skill: "skill", prompt: "prompt" };

export function commandSuggestions(token: Extract<Token, { kind: "command" }>, custom: readonly CustomCommand[]): Suggestion[] {
  const rows: { suggestion: Suggestion; score: number; order: number }[] = [];
  BUILTINS.forEach((builtin, order) => {
    const score = matchScore(token.query, builtin.name);
    if (score === undefined) return;
    rows.push({
      score,
      order,
      suggestion: {
        key: `builtin:${builtin.name}`,
        label: `/${builtin.name}${builtin.args ? ` ${builtin.args}` : ""}`,
        detail: builtin.description,
        replacement: `/${builtin.name}${builtin.args ? " " : ""}`,
        start: token.start,
        end: token.end,
        submit: true,
        kind: "builtin",
      },
    });
  });
  custom.forEach((command, index) => {
    const name = customName(command);
    const score = matchScore(token.query, name) ?? (token.query.length > 2 && command.description?.toLowerCase().includes(token.query.toLowerCase()) ? 5 : undefined);
    if (score === undefined) return;
    // One that reads its arguments wants them typed before it goes.
    const takesArgs = /\$ARGUMENTS|\$\d/.test(command.body) || command.kind === "skill";
    rows.push({
      score,
      order: BUILTINS.length + index,
      suggestion: {
        key: `custom:${name}`,
        label: `/${name}`,
        detail: `${command.description ?? ""}${command.description ? " · " : ""}${command.source} ${KIND_HINT[command.kind]}`,
        replacement: `/${name}${takesArgs ? " " : ""}`,
        start: token.start,
        end: token.end,
        submit: !takesArgs,
        kind: "custom",
      },
    });
  });
  return rows.sort((a, b) => a.score - b.score || a.order - b.order).map((row) => row.suggestion);
}

export function valueSuggestions(token: Extract<Token, { kind: "value" }>, options: readonly ValueOption[]): Suggestion[] {
  return options
    .map((option, order) => ({ option, order, score: matchScore(token.query, `${option.value} ${option.label ?? ""}`) }))
    .filter((row) => row.score !== undefined)
    .sort((a, b) => a.score! - b.score! || a.order - b.order)
    .map(({ option }) => ({
      key: `value:${option.value}`,
      label: option.label ?? option.value,
      ...(option.detail !== undefined ? { detail: option.detail } : {}),
      replacement: option.value,
      start: token.start,
      end: token.end,
      submit: true,
      ...(option.current ? { current: true } : {}),
      kind: "value" as const,
    }));
}

export function fileSuggestions(token: Extract<Token, { kind: "file" }>, matches: readonly FileMatch[]): Suggestion[] {
  return matches.map((match) => ({
    key: `file:${match.path}`,
    label: match.directory ? `${match.path}/` : match.path,
    replacement: mentionFor(match),
    start: token.start,
    end: token.end,
    submit: false,
    ...(match.directory ? { keepOpen: true } : {}),
    kind: match.directory ? ("folder" as const) : ("file" as const),
  }));
}

// The transcript's entries as terminal text. Each is drawn once, when it's
// added, at the terminal's width then.
import type { ChecklistItem, FileChange, ToolInvocation, Usage } from "@klein-kit/core";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import { editDiffs, entryAction, shortPath, toolDetail } from "../renderer/workgroups.js";
import type { PathBase, ToolItem } from "../renderer/workgroups.js";
import type { RunStatus } from "../renderer/timeline.js";
import { BUILTINS } from "./completions.js";
import { modeLabel } from "../shared/chat-modes.js";
import type { Entry } from "./controller.js";
import { renderMarkdown } from "./markdown.js";
import { hang, pad, truncate, visibleWidth } from "./style.js";
import type { Style } from "./style.js";

/** Keys and what they do, for /help and `?`. */
export const SHORTCUTS: readonly [string, string][] = [
  ["enter", "send (queued while a turn runs)"],
  ["alt+enter, ctrl+j, \\ enter", "new line"],
  ["esc", "stop the turn · twice: clear the box"],
  ["shift+tab", "switch mode"],
  ["↑ ↓", "earlier messages"],
  ["tab", "complete"],
  ["/ · @", "commands · files"],
  ["ctrl+c", "clear, stop, or quit"],
  ["ctrl+d", "quit"],
  ["ctrl+l", "clear the screen"],
];

/** `/usr/bin/zsh -lc 'npm test'` (how Codex runs everything) as just `npm test`. */
export function unwrapShell(command: string): string {
  const single = /^(?:\S*\/)?(?:ba|z)?sh -l?c '((?:[^']|'\\'')*)'$/.exec(command.trim());
  if (single) return single[1]!.replace(/'\\''/g, "'");
  const double = /^(?:\S*\/)?(?:ba|z)?sh -l?c "((?:[^"\\]|\\.)*)"$/.exec(command.trim());
  return double ? double[1]!.replace(/\\(["\\$`])/g, "$1") : command;
}

function toolItem(tool: ToolInvocation, status: RunStatus): ToolItem {
  return {
    kind: "tool",
    id: tool.id,
    toolId: tool.id,
    name: tool.name,
    toolKind: tool.kind,
    ...(tool.title !== undefined ? { title: tool.title } : {}),
    input: tool.input,
    output: "",
    status,
  };
}

/** A tool's verb and detail as the desktop words them: "Ran" "npm test", "Edited" "src/app.ts". */
export function toolWords(tool: ToolInvocation, status: RunStatus, base: PathBase): { action: string; detail: string } {
  const item = toolItem(tool, status);
  return { action: entryAction(item), detail: unwrapShell(toolDetail(item, base)).replace(/\s*\n\s*/g, " ⏎ ") };
}

/** "+3 −1" for an edit whose diff the call carries. */
export function editCounts(tool: ToolInvocation, style: Style): string {
  if (tool.kind !== "file_edit") return "";
  const diffs = editDiffs(tool.input);
  if (diffs === undefined) return "";
  let added = 0;
  let removed = 0;
  for (const diff of diffs) {
    for (const line of diff.patch.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
    }
  }
  return [added > 0 ? style.green(`+${added}`) : "", removed > 0 ? style.red(`−${removed}`) : ""].filter(Boolean).join(" ");
}

/** "● Ran npm test", cut to the width. */
export function toolHeadline(tool: ToolInvocation, status: RunStatus, base: PathBase, style: Style, width: number, mark?: string): string {
  const { action, detail } = toolWords(tool, status, base);
  const dot =
    mark ??
    (status === "success" ? style.green("●") : status === "error" ? style.red("●") : status === "canceled" ? style.gray("●") : style.gray("○"));
  const head = `${dot} ${style.bold(action)}`;
  const room = width - visibleWidth(head) - 1;
  return detail ? `${head} ${style.gray(truncate(detail, Math.max(8, room)))}` : head;
}

/** The end of an output, where the result or error is. */
export function outputTail(output: string, lines: number): string[] {
  return output
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .trimEnd()
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(-lines);
}

/** A patch's lines, colored and numbered, at most `limit` of them. */
export function diffLines(patch: string, numbered: boolean, width: number, style: Style, limit: number): { lines: string[]; added: number; removed: number } {
  const out: string[] = [];
  let added = 0;
  let removed = 0;
  let oldLine = 0;
  let newLine = 0;
  let shown = 0;
  let hidden = 0;
  const gutter = numbered ? 4 : 0;
  for (const raw of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw);
    if (hunk !== null) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      if (out.length > 0 && shown < limit) out.push(style.gray(`${" ".repeat(gutter)}${numbered ? " " : ""}⋯`));
      continue;
    }
    if (raw.startsWith("+++") || raw.startsWith("---") || raw.startsWith("diff ") || raw.startsWith("index ")) continue;
    const sign = raw[0];
    if (sign !== "+" && sign !== "-" && sign !== " ") continue;
    let number: number;
    if (sign === "+") {
      added += 1;
      number = newLine++;
    } else if (sign === "-") {
      removed += 1;
      number = oldLine++;
    } else {
      number = newLine++;
      oldLine += 1;
    }
    if (shown >= limit) {
      hidden += 1;
      continue;
    }
    shown += 1;
    const label = !numbered ? "" : `${style.gray(number > 0 ? String(number).padStart(gutter) : " ".repeat(gutter))} `;
    const text = truncate(raw.slice(1), Math.max(10, width - gutter - 3));
    const body = sign === "+" ? style.green(`+ ${text}`) : sign === "-" ? style.red(`- ${text}`) : style.gray(`  ${text}`);
    out.push(label + body);
  }
  if (hidden > 0) out.push(style.gray(`${" ".repeat(gutter)}${numbered ? " " : ""}… ${hidden} more line${hidden === 1 ? "" : "s"}`));
  return { lines: out, added, removed };
}

/** What shows under a finished tool's headline: its result in brief, a diff for an edit, the error for a failure. */
export function toolResult(tool: ToolInvocation, status: RunStatus, output: string, style: Style, width: number): string[] {
  const inner = width - 5;
  if (tool.kind === "file_edit" && status === "success") {
    const diffs = editDiffs(tool.input);
    if (diffs !== undefined) {
      const lines: string[] = [];
      let added = 0;
      let removed = 0;
      for (const diff of diffs) {
        const drawn = diffLines(diff.patch, diff.numbered, inner, style, diffs.length > 1 ? 6 : 12);
        added += drawn.added;
        removed += drawn.removed;
        if (diff.path !== undefined && diffs.length > 1) lines.push(style.bold(diff.path));
        lines.push(...drawn.lines);
      }
      return lines;
    }
  }
  if (status === "error") return outputTail(output, 4).map((line) => style.red(truncate(line, inner)));
  if (status === "canceled") return [style.gray("stopped")];
  const tail = outputTail(output, 200);
  switch (tool.kind) {
    case "shell": {
      if (tail.length === 0) return [];
      const last = truncate(tail[tail.length - 1]!, inner);
      return [style.gray(tail.length > 1 ? `${last}  (${tail.length} lines)` : last)];
    }
    case "search":
      return tail.length > 0 ? [style.gray(`${tail.length} result${tail.length === 1 ? "" : "s"}`)] : [];
    case "mcp":
    case "task":
    case "other":
      return tail.length > 0 ? [style.gray(truncate(tail[0]!, inner))] : [];
    default:
      return [];
  }
}

const CHECK: Record<ChecklistItem["status"], string> = { pending: "☐", in_progress: "◐", completed: "☑" };

/** A checklist, whole the first time (or when items come or go), else only the items that moved. */
export function checklistLines(items: readonly ChecklistItem[], previous: readonly ChecklistItem[] | undefined, style: Style): string[] {
  const before = new Map((previous ?? []).map((item) => [item.id ?? item.text, item.status]));
  const whole = previous === undefined || previous.length !== items.length;
  const shown = whole ? items : items.filter((item) => before.get(item.id ?? item.text) !== item.status);
  return shown.map((item) => {
    const mark = CHECK[item.status];
    if (item.status === "completed") return `${style.green(mark)} ${style.gray(style.strike(item.text))}`;
    if (item.status === "in_progress") return `${style.yellow(mark)} ${style.bold(item.text)}`;
    return `${style.gray(mark)} ${item.text}`;
  });
}

const CHANGE_MARK: Record<FileChange["kind"], string> = { create: "A", modify: "M", delete: "D", rename: "R" };

export function changeLines(changes: readonly FileChange[], base: PathBase, style: Style): string[] {
  const seen = new Map<string, FileChange>();
  for (const change of changes) seen.set(change.path, change);
  return [...seen.values()].map((change) => {
    const mark = CHANGE_MARK[change.kind];
    const colored = change.kind === "create" ? style.green(mark) : change.kind === "delete" ? style.red(mark) : style.yellow(mark);
    const path = change.kind === "rename" && change.fromPath ? `${shortPath(change.fromPath, base)} → ${shortPath(change.path, base)}` : shortPath(change.path, base);
    return `${colored} ${path}`;
  });
}

function compact(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

export function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** "23%" of the context window, or what's known of it. */
export function contextText(usage: Usage): string | undefined {
  if (usage.contextUsed === undefined) return undefined;
  if (!usage.contextWindow) return `${compact(usage.contextUsed)} context`;
  return `${Math.round((usage.contextUsed / usage.contextWindow) * 100)}% context`;
}

export function shortHome(path: string, home: string | undefined): string {
  if (home === undefined) return path;
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** Whether a blank line goes between two entries: work (tools, thoughts) runs together, the rest breathes. */
function gap(previous: Entry | undefined, entry: Entry): boolean {
  if (previous === undefined) return false;
  const work = (kind: Entry["kind"]): boolean => kind === "tool" || kind === "thought" || kind === "checklist" || kind === "answer" || kind === "notice";
  return !(work(previous.kind) && work(entry.kind));
}

/** Two-space gutter under a headline: "⎿" on the first line. */
function under(lines: string[], style: Style): string[] {
  return lines.map((line, index) => `${index === 0 ? style.gray("  ⎿ ") : "    "}${line}`);
}

export interface DrawContext {
  width: number;
  style: Style;
  base: PathBase;
}

/** An entry as the lines it prints (a leading blank line when it needs one). */
export function drawEntry(entry: Entry, previous: Entry | undefined, context: DrawContext): string {
  const lines = entryLines(entry, context);
  return (gap(previous, entry) ? "\n" : "") + lines.join("\n");
}

export function entryLines(entry: Entry, { width, style, base }: DrawContext): string[] {
  switch (entry.kind) {
    case "banner": {
      const { settings } = entry;
      const agent = `${PROVIDER_LABELS[settings.provider]}${style.gray(" · ")}${settings.model ?? style.gray("default model")}`;
      const details = [modeLabel(settings.mode, settings.provider, entry.remote), ...(settings.effort !== undefined ? [`${settings.effort} effort`] : [])].join(" · ");
      if (entry.restarted) {
        return [style.gray(`── New session · `) + agent + style.gray(` · ${details} ──`)];
      }
      const inner = [`${style.accent(style.bold("✦ Klein"))}`, "", `  ${agent}`, `  ${style.gray(details)}`, `  ${style.gray(entry.where)}`];
      const boxWidth = width;
      const top = style.gray(`╭${"─".repeat(boxWidth - 2)}╮`);
      const bottom = style.gray(`╰${"─".repeat(boxWidth - 2)}╯`);
      const body = inner.map((line) => `${style.gray("│")} ${pad(truncate(line, boxWidth - 4), boxWidth - 4)} ${style.gray("│")}`);
      const tips = style.gray(truncate("  / commands · @ files · shift+tab mode · ? shortcuts", width));
      return [top, ...body, bottom, tips];
    }
    case "user": {
      const lines = entry.text.split("\n");
      return lines.flatMap((line, index) => hang(style.bold(line), width, index === 0 ? `${style.accent("›")} ` : "  "));
    }
    case "markdown":
      return renderMarkdown(entry.text, width, style);
    case "tool": {
      const indent = entry.nested ? "  " : "";
      const counts = entry.status === "success" ? editCounts(entry.tool, style) : "";
      const headline = toolHeadline(entry.tool, entry.status, base, style, width - indent.length - (counts ? visibleWidth(counts) + 1 : 0));
      const head = indent + headline + (counts ? ` ${counts}` : "");
      const result = toolResult(entry.tool, entry.status, entry.output, style, width - indent.length);
      return [head, ...under(result, style).map((line) => indent + line)];
    }
    case "thought":
      return hang(style.gray(style.italic(entry.text)), width, `${entry.nested ? "  " : ""}${style.gray("∴")} `);
    case "notice": {
      const mark = entry.level === "error" ? style.red("✗") : entry.level === "warning" ? style.yellow("!") : style.gray("·");
      const text = entry.level === "error" ? style.red(entry.text) : entry.level === "warning" ? style.yellow(entry.text) : style.gray(entry.text);
      return hang(text, width, `${mark} `);
    }
    case "checklist": {
      const lines = checklistLines(entry.items, entry.previous, style);
      if (lines.length === 0) return [];
      const done = entry.items.filter((item) => item.status === "completed").length;
      return [`${style.accent("●")} ${style.bold("Plan")} ${style.gray(`${done}/${entry.items.length}`)}`, ...under(lines, style)];
    }
    case "answer": {
      const mark = entry.tone === "allow" ? style.green("✓") : entry.tone === "deny" ? style.red("✗") : style.gray("·");
      // A bare tool name ("AskUserQuestion") says nothing the answer doesn't.
      const title = /\s/.test(entry.title.trim()) ? style.gray(` · ${entry.title}`) : "";
      return [truncate(`${mark} ${entry.answer}${title}`, width)];
    }
    case "summary": {
      const parts: string[] = [];
      if (entry.stop === "interrupted") parts.push(style.yellow(`Stopped after ${formatElapsed(entry.elapsedMs)}`));
      else if (entry.stop === "error") parts.push(style.red(`Ended with an error after ${formatElapsed(entry.elapsedMs)}`));
      else parts.push(`Worked for ${formatElapsed(entry.elapsedMs)}`);
      const changes = new Set(entry.changes.map((change) => change.path)).size;
      if (changes > 0) parts.push(`${changes} file${changes === 1 ? "" : "s"} changed`);
      const context = contextText(entry.usage);
      if (context !== undefined) parts.push(context);
      if (entry.cost !== undefined && entry.cost > 0) parts.push(`$${entry.cost < 0.01 ? entry.cost.toFixed(4) : entry.cost.toFixed(2)}`);
      const lines = [style.gray(`✦ ${parts.join(" · ")}`)];
      if (entry.stop === "limit") lines.unshift(style.yellow(`! ${entry.detail ?? "The agent hit a limit."}`));
      if (changes > 0) lines.push(...changeLines(entry.changes, base, style).map((line) => `  ${line}`));
      return lines;
    }
    case "status": {
      const labelWidth = Math.max(...entry.rows.map(([label]) => label.length));
      return entry.rows.flatMap(([label, value]) => hang(value, width, `  ${style.gray(label.padEnd(labelWidth))}  `));
    }
    case "help": {
      const commands = BUILTINS.map((builtin) => [`/${builtin.name}${builtin.args ? ` ${builtin.args}` : ""}`, builtin.description] as const);
      const left = Math.max(...[...commands, ...SHORTCUTS].map(([key]) => key.length));
      const row = ([key, text]: readonly [string, string]) => hang(style.gray(text), width, `  ${style.accent(key.padEnd(left))}  `);
      return [
        style.bold("Commands"),
        ...commands.flatMap(row),
        style.gray("  Your Claude Code commands and skills and Codex prompts are in the / menu too."),
        "",
        style.bold("Keys"),
        ...SHORTCUTS.flatMap(row),
      ];
    }
  }
}

/** Plain text for an entry, for stderr when piped. */
export function plainEntry(entry: Entry, context: DrawContext): string {
  return entryLines(entry, context).join("\n");
}


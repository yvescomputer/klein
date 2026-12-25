// A reply's markdown, drawn for a terminal: wrapped to its width with
// hanging indents, tables boxed, code highlighted. marked reads it (as the
// desktop's renderer does); this only draws.
import { lexer } from "marked";
import type { Token, Tokens } from "marked";
import { highlight, highlighterVersion } from "./highlight.js";
import { pad, visibleWidth, wrap } from "./style.js";
import type { Style } from "./style.js";

type InlineToken = Tokens.Generic;

/** Inline tokens as one styled string (it may hold "\n" for hard breaks). */
function inline(tokens: readonly InlineToken[] | undefined, style: Style): string {
  if (tokens === undefined) return "";
  let out = "";
  for (const token of tokens) {
    switch (token.type) {
      case "strong":
        out += style.bold(inline(token.tokens, style));
        break;
      case "em":
        out += style.italic(inline(token.tokens, style));
        break;
      case "del":
        out += style.strike(inline(token.tokens, style));
        break;
      case "codespan":
        out += style.cyan(String(token.text));
        break;
      case "br":
        out += "\n";
        break;
      case "link": {
        const label = inline(token.tokens, style);
        const href = String(token.href);
        out += label === href || href.startsWith("mailto:") ? style.underline(style.blue(label)) : `${style.underline(style.blue(label))}${style.gray(` (${href})`)}`;
        break;
      }
      case "image":
        out += style.gray(`[image${token.text ? `: ${String(token.text)}` : ""}]`);
        break;
      case "html":
        out += style.gray(String(token.raw));
        break;
      case "text":
        out += token.tokens !== undefined ? inline(token.tokens, style) : String(token.text);
        break;
      default:
        out += String(token.raw ?? "");
    }
  }
  return out;
}

/** A styled paragraph wrapped to the width, keeping its hard breaks. */
function paragraph(text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => wrap(line, width));
}

const BULLETS = ["•", "◦", "▪"];

function list(token: Tokens.List, width: number, style: Style, depth: number): string[] {
  const lines: string[] = [];
  const start = typeof token.start === "number" ? token.start : 1;
  const numberWidth = token.ordered ? String(start + token.items.length - 1).length + 2 : 0;
  token.items.forEach((item, index) => {
    const marker = token.ordered
      ? style.gray(`${start + index}.`.padStart(numberWidth - 1)) + " "
      : item.task
        ? (item.checked ? style.green("☑") : style.gray("☐")) + " "
        : style.gray(BULLETS[depth % BULLETS.length]!) + " ";
    const indent = " ".repeat(visibleWidth(marker));
    const body = blocks(item.tokens.filter((child) => child.type !== "checkbox"), width - indent.length, style, depth + 1, item.loose || token.loose);
    body.forEach((line, lineIndex) => lines.push((lineIndex === 0 ? marker : indent) + line));
    if (body.length === 0) lines.push(marker);
    if (token.loose && index < token.items.length - 1) lines.push("");
  });
  return lines;
}

function table(token: Tokens.Table, width: number, style: Style): string[] {
  const header = token.header.map((cell) => inline(cell.tokens, style));
  const rows = token.rows.map((row) => row.map((cell) => inline(cell.tokens, style)));
  const columns = header.length;
  const natural = header.map((cell, column) => Math.max(visibleWidth(cell), ...rows.map((row) => visibleWidth(row[column] ?? ""))));
  // Borders and padding: "│ " before each column, " │" after the last.
  const room = width - (columns * 3 + 1);
  const widths = [...natural];
  // Too wide: take columns down from the widest until it fits, none below 6.
  while (widths.reduce((sum, value) => sum + value, 0) > room) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest]! <= 6) break;
    widths[widest] = widths[widest]! - 1;
  }
  const line = (left: string, middle: string, right: string): string =>
    style.gray(left + widths.map((value) => "─".repeat(value + 2)).join(middle) + right);
  const row = (cells: string[], bold: boolean): string[] => {
    const wrapped = cells.map((cell, column) => wrap(bold ? style.bold(cell) : cell, widths[column]!));
    const height = Math.max(...wrapped.map((cell) => cell.length));
    const out: string[] = [];
    for (let index = 0; index < height; index += 1) {
      const parts = wrapped.map((cell, column) => {
        const text = cell[index] ?? "";
        const align = token.align[column];
        const gap = widths[column]! - visibleWidth(text);
        if (align === "right") return " ".repeat(gap) + text;
        if (align === "center") return " ".repeat(Math.floor(gap / 2)) + text + " ".repeat(Math.ceil(gap / 2));
        return pad(text, widths[column]!);
      });
      out.push(style.gray("│ ") + parts.join(style.gray(" │ ")) + style.gray(" │"));
    }
    return out;
  };
  return [
    line("┌", "┬", "┐"),
    ...row(header, true),
    line("├", "┼", "┤"),
    ...rows.flatMap((cells) => row(cells, false)),
    line("└", "┴", "┘"),
  ];
}

function code(token: Tokens.Code, width: number, style: Style): string[] {
  const language = token.lang?.split(/\s/)[0] || undefined;
  const lines = highlight(token.text.replace(/\n$/, ""), language, style);
  const body = lines.flatMap((line) => wrap(line, width - 2, true).map((part) => `  ${part}`));
  return language !== undefined ? [style.gray(`  ${language}`), ...body] : body;
}

function block(token: Token, width: number, style: Style, depth: number): string[] {
  switch (token.type) {
    case "heading": {
      const text = inline(token.tokens, style);
      const styled = token.depth === 1 ? style.bold(style.underline(text)) : token.depth === 2 ? style.bold(style.accent(text)) : style.bold(text);
      return paragraph(styled, width);
    }
    case "paragraph":
      return paragraph(inline(token.tokens, style), width);
    case "text":
      return paragraph(token.tokens !== undefined ? inline(token.tokens, style) : String(token.text), width);
    case "list":
      return list(token as Tokens.List, width, style, depth);
    case "code":
      return code(token as Tokens.Code, width, style);
    case "blockquote": {
      const inner = blocks((token as Tokens.Blockquote).tokens, width - 2, style, depth);
      return inner.map((line) => style.gray("│ ") + style.italic(line));
    }
    case "table":
      return table(token as Tokens.Table, width, style);
    case "hr":
      return [style.gray("─".repeat(Math.min(width, 48)))];
    case "html":
      return paragraph(style.gray(String(token.raw).trimEnd()), width);
    case "space":
    case "def":
      return [];
    default:
      return paragraph(String(token.raw ?? "").trimEnd(), width);
  }
}

/** Blocks with a blank line between them (none inside a tight list item). */
function blocks(tokens: readonly Token[], width: number, style: Style, depth: number, loose = true): string[] {
  const out: string[] = [];
  for (const token of tokens) {
    const lines = block(token, width, style, depth);
    if (lines.length === 0) continue;
    // A tight item's text and its nested list sit together.
    if (out.length > 0 && (loose || token.type !== "list")) out.push("");
    out.push(...lines);
  }
  return out;
}

const MARKDOWN_CACHE_MAX = 256;
const markdownCache = new Map<string, string[]>();
let cachedHighlighterVersion = -1;

/** Markdown as terminal lines, `width` columns wide. Unstyled, it's the markdown as written. */
export function renderMarkdown(markdown: string, width: number, style: Style): string[] {
  if (!style.enabled) return markdown.replace(/\n+$/, "").split("\n");
  const ver = highlighterVersion();
  if (ver !== cachedHighlighterVersion) {
    markdownCache.clear();
    cachedHighlighterVersion = ver;
  }
  const cols = Math.max(20, width);
  const key = `${cols}\0${markdown}`;
  const cached = markdownCache.get(key);
  if (cached !== undefined) {
    markdownCache.delete(key);
    markdownCache.set(key, cached);
    return cached;
  }
  const lines = blocks(lexer(markdown), cols, style, 0);
  if (markdown.length <= 64 * 1024) {
    markdownCache.set(key, lines);
    if (markdownCache.size > MARKDOWN_CACHE_MAX) {
      const oldest = markdownCache.keys().next().value;
      if (oldest !== undefined) markdownCache.delete(oldest);
    }
  }
  return lines;
}

/**
 * Split a streaming reply where it is safe to: everything before its last
 * block is finished (a block only ends once the next has begun) and can be
 * printed for good; the last one may still change.
 */
export function splitSettled(markdown: string): { settled: string; rest: string } {
  // Fast path: a single line without any newline can never contain a finished preceding block.
  if (!markdown.includes("\n")) return { settled: "", rest: markdown };
  const tokens = lexer(markdown);
  let last = tokens.length - 1;
  while (last >= 0 && tokens[last]!.type === "space") last -= 1;
  if (last <= 0) return { settled: "", rest: markdown };
  let settled = "";
  for (let i = 0; i < last; i += 1) settled += tokens[i]!.raw;
  // Reference definitions and the like drop out of `raw`; then don't guess.
  if (!markdown.startsWith(settled)) return { settled: "", rest: markdown };
  return { settled, rest: markdown.slice(settled.length) };
}

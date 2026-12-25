import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";

/**
 * Terminal styling. Colors are the terminal's own sixteen, so `klein chat`
 * takes on whatever theme the terminal has, as the desktop takes on Klein's.
 */
export interface Style {
  readonly enabled: boolean;
  bold(text: string): string;
  dim(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
  inverse(text: string): string;
  strike(text: string): string;
  /** Quieter than the text around it: hints, paths, numbers. */
  gray(text: string): string;
  red(text: string): string;
  green(text: string): string;
  yellow(text: string): string;
  blue(text: string): string;
  magenta(text: string): string;
  cyan(text: string): string;
  /** Klein's own color, for what is Klein's rather than the agent's. */
  accent(text: string): string;
}

function sgr(open: number, close: number): (text: string) => string {
  return (text) => (text === "" ? text : `\x1b[${open}m${text}\x1b[${close}m`);
}

const plain = (text: string): string => text;

/** ANSI styling, or none (piped output, NO_COLOR). */
export function createStyle(enabled: boolean): Style {
  if (!enabled) {
    return {
      enabled,
      bold: plain,
      dim: plain,
      italic: plain,
      underline: plain,
      inverse: plain,
      strike: plain,
      gray: plain,
      red: plain,
      green: plain,
      yellow: plain,
      blue: plain,
      magenta: plain,
      cyan: plain,
      accent: plain,
    };
  }
  return {
    enabled,
    bold: sgr(1, 22),
    dim: sgr(2, 22),
    italic: sgr(3, 23),
    underline: sgr(4, 24),
    inverse: sgr(7, 27),
    strike: sgr(9, 29),
    gray: sgr(90, 39),
    red: sgr(31, 39),
    green: sgr(32, 39),
    yellow: sgr(33, 39),
    blue: sgr(34, 39),
    magenta: sgr(35, 39),
    cyan: sgr(36, 39),
    accent: sgr(34, 39),
  };
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

/** Columns the text takes on a terminal, styling left out. */
export function visibleWidth(text: string): number {
  return stringWidth(text);
}

/**
 * Wrap styled text at `width` columns; words that don't fit are broken.
 * Prose drops the space a line breaks at; code (`keepSpace`) keeps every one.
 */
export function wrap(text: string, width: number, keepSpace = false): string[] {
  if (keepSpace) return wrapAnsi(text, Math.max(1, width), { hard: true, trim: false }).split("\n");
  // Leading indentation is the text's own; only spaces at the breaks go.
  const indent = /^\s*/.exec(text)![0];
  return wrapAnsi(text.slice(indent.length), Math.max(1, width - indent.length), { hard: true, trim: true })
    .split("\n")
    .map((line) => indent + line);
}

/** Wrap with a first-line prefix and the rest indented under it ("• ", "1. ", "│ "). */
export function hang(text: string, width: number, first: string, rest = " ".repeat(visibleWidth(first))): string[] {
  const lines = wrap(text, width - visibleWidth(first));
  return lines.map((line, index) => (index === 0 ? first : rest) + line);
}

/** Cut text to `width` columns, with an ellipsis when something was cut. Styling is dropped only then. */
export function truncate(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  let out = "";
  for (const char of stripAnsi(text)) {
    if (visibleWidth(out + char) > width - 1) break;
    out += char;
  }
  return `${out}…`;
}

/** Pad styled text with spaces to `width` columns. */
export function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

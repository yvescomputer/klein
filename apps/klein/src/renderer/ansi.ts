/** Terminal output as styled runs of text: the run panel's colors, without the escape codes. */

export type AnsiColor = "black" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white";

export interface AnsiStyle {
  color?: AnsiColor;
  bold?: boolean;
  dim?: boolean;
}

export interface AnsiSegment extends AnsiStyle {
  text: string;
}

const COLORS: AnsiColor[] = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

/** Basic color `index` (0-7; bright ones wrap onto the same eight). */
function colorAt(index: number): AnsiColor {
  return COLORS[index % 8] ?? "white";
}

/** Sticky matcher for non-CSI escapes (OSC, truncated sequences, charset switches, short escapes). */
const NON_CSI_ESCAPE =
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*)?$|\x1b[ -/]+[0-~]|\x1b[@-Z\\-_]/y;

/** Control characters a terminal acts on rather than prints, and stray escapes (tabs and newlines stay). */
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
/** Any control character other than ESC (0x1b), used to skip per-chunk regex cleanup on clean text. */
const NON_ESC_CONTROL_TEST = /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/;

const SGR = /\x1b\[[0-9;:]*m/g;

/**
 * A progress line redrawn with "\r" shows only its last state, keeping the
 * color codes the overwritten text set.
 */
function collapseReturns(text: string): string {
  if (!text.includes("\r")) return text;
  const normalized = text.replace(/\r+\n/g, "\n");
  if (!normalized.includes("\r")) return normalized;
  return normalized
    .split("\n")
    .map((line) => {
      if (!line.includes("\r")) return line;
      const parts = line.split("\r");
      let last = parts.length - 1;
      while (last > 0 && parts[last] === "") last--;
      const styles = parts.slice(0, last).join("").match(SGR)?.join("") ?? "";
      return styles + (parts[last] ?? "");
    })
    .join("\n");
}

/**
 * Split terminal output into styled segments, dropping every escape sequence
 * it can't show. Output parsed a piece at a time passes each piece's closing
 * `style` on as the next one's `start`, so a color set earlier carries over.
 */
export function parseAnsi(raw: string, start: AnsiStyle = {}): { segments: AnsiSegment[]; style: AnsiStyle } {
  const hasEsc = raw.includes("\x1b");
  const hasCr = raw.includes("\r");

  // Fast path: plain text with no escapes or carriage returns.
  if (!hasEsc && !hasCr) {
    const clean = NON_ESC_CONTROL_TEST.test(raw) ? raw.replace(CONTROL, "") : raw;
    if (!clean) return { segments: [], style: start };
    const seg: AnsiSegment = { text: clean };
    if (start.color !== undefined) seg.color = start.color;
    if (start.bold) seg.bold = true;
    if (start.dim) seg.dim = true;
    return { segments: [seg], style: start };
  }

  const text = hasCr ? collapseReturns(raw) : raw;
  const hasControl = NON_ESC_CONTROL_TEST.test(text);
  const segments: AnsiSegment[] = [];
  let color = start.color;
  let bold = start.bold;
  let dim = start.dim;
  let from = 0;
  const len = text.length;

  const push = (startIdx: number, endIdx: number) => {
    if (endIdx <= startIdx) return;
    let chunk = text.slice(startIdx, endIdx);
    if (hasControl) chunk = chunk.replace(CONTROL, "");
    if (!chunk) return;
    const last = segments[segments.length - 1];
    if (last && last.color === color && last.bold === bold && last.dim === dim) {
      last.text += chunk;
    } else {
      const seg: AnsiSegment = { text: chunk };
      if (color !== undefined) seg.color = color;
      if (bold) seg.bold = true;
      if (dim) seg.dim = true;
      segments.push(seg);
    }
  };

  while (from < len) {
    const esc = text.indexOf("\x1b", from);
    if (esc < 0) {
      push(from, len);
      break;
    }
    if (esc > from) push(from, esc);

    // Fast inline CSI parser (`ESC [`): handles 99%+ of terminal output with zero regex/array allocations.
    if (esc + 1 < len && text.charCodeAt(esc + 1) === 91 /* '[' */) {
      let i = esc + 2;
      const paramStart = i;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c >= 0x30 && c <= 0x3f) i += 1;
        else break;
      }
      const paramEnd = i;
      const interStart = i;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c >= 0x20 && c <= 0x2f) i += 1;
        else break;
      }
      if (i < len) {
        const final = text.charCodeAt(i);
        if (final >= 0x40 && final <= 0x7e) {
          from = i + 1;
          // SGR (`m`, no intermediate bytes)
          if (final === 109 /* 'm' */ && interStart === i) {
            if (paramStart === paramEnd) {
              color = undefined;
              bold = undefined;
              dim = undefined;
            } else {
              // Parse semicolon/colon-separated numeric SGR codes inline.
              let p = paramStart;
              let extState = 0; // 0 = normal, 1 = saw 38, 2 = saw 48, 3 = 38;5, 4 = 48;5, 5..7 = skipping rgb
              while (p <= paramEnd) {
                let num = 0;
                let any = false;
                while (p < paramEnd) {
                  const d = text.charCodeAt(p);
                  if (d >= 48 && d <= 57) {
                    num = num * 10 + (d - 48);
                    any = true;
                    p += 1;
                  } else if (d === 59 /* ';' */ || d === 58 /* ':' */) {
                    p += 1;
                    break;
                  } else {
                    // Non-numeric parameter byte (e.g. `?` or `>`): fall back to NaN semantics (ignored).
                    num = -1;
                    any = true;
                    p += 1;
                  }
                }
                const code = any ? num : 0;
                if (extState === 1 || extState === 2) {
                  if (code === 5) extState = extState === 1 ? 3 : 4;
                  else if (code === 2) extState = 5;
                  else extState = 0;
                } else if (extState === 3) {
                  if (code >= 0 && code < 16) color = colorAt(code);
                  extState = 0;
                } else if (extState === 4) {
                  extState = 0;
                } else if (extState >= 5) {
                  extState = extState === 7 ? 0 : extState + 1;
                } else if (code === 0) {
                  color = undefined;
                  bold = undefined;
                  dim = undefined;
                } else if (code === 1) {
                  bold = true;
                } else if (code === 2) {
                  dim = true;
                } else if (code === 22) {
                  bold = undefined;
                  dim = undefined;
                } else if (code >= 30 && code <= 37) {
                  color = colorAt(code - 30);
                } else if (code >= 90 && code <= 97) {
                  color = colorAt(code - 90);
                } else if (code === 39) {
                  color = undefined;
                } else if (code === 38) {
                  extState = 1;
                } else if (code === 48) {
                  extState = 2;
                }
                if (p >= paramEnd && (p > paramEnd || text.charCodeAt(p - 1) !== 59 && text.charCodeAt(p - 1) !== 58)) {
                  break;
                }
              }
            }
          }
          continue;
        }
      } else {
        // Truncated CSI sequence at EOF: hide it until the rest arrives.
        break;
      }
    }

    // Non-CSI escape or lone ESC: match with sticky regex.
    NON_CSI_ESCAPE.lastIndex = esc;
    const match = NON_CSI_ESCAPE.exec(text);
    if (match !== null) {
      from = esc + match[0].length;
    } else {
      // Stray ESC character (dropped by CONTROL cleanup).
      from = esc + 1;
    }
  }

  const style: AnsiStyle = {};
  if (color !== undefined) style.color = color;
  if (bold) style.bold = true;
  if (dim) style.dim = true;
  return { segments, style };
}

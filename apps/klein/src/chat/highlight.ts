import type { HLJSApi } from "highlight.js";
import type { Style } from "./style.js";

// highlight.js takes a moment to load, so it loads in the background at
// start; code that arrives before it is ready shows plain.
let hljs: HLJSApi | undefined;
let loading: Promise<void> | undefined;
let version = 0;

const HIGHLIGHT_CACHE_MAX = 128;
const highlightCache = new Map<string, string[]>();

/** Bumped whenever the active highlighter instance changes so caches stay valid. */
export function highlighterVersion(): number {
  return version;
}

export function loadHighlighter(): Promise<void> {
  loading ??= import("highlight.js/lib/common")
    .then((module) => {
      hljs = module.default;
      version += 1;
      highlightCache.clear();
    })
    .catch(() => undefined);
  return loading;
}

/** For tests: highlight with this instance. */
export function useHighlighter(instance: HLJSApi | undefined): void {
  hljs = instance;
  version += 1;
  highlightCache.clear();
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'", "#39": "'" };

function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, name: string) => ENTITIES[name]!);
}

/** The color for a highlight.js scope (`hljs-keyword`, `hljs-title function_`…). */
function colorFor(scope: string, style: Style): ((text: string) => string) | undefined {
  const name = scope.replace(/^hljs-/, "").split(/[\s.]/)[0]!;
  switch (name) {
    case "keyword":
    case "selector-tag":
    case "doctag":
      return style.magenta;
    case "string":
    case "regexp":
    case "addition":
    case "symbol":
      return style.green;
    case "number":
    case "literal":
    case "variable":
    case "template-variable":
      return style.yellow;
    case "comment":
    case "quote":
    case "meta":
      return (text) => style.gray(style.italic(text));
    case "title":
    case "section":
    case "name":
    case "selector-id":
      return style.blue;
    case "built_in":
    case "type":
    case "attr":
    case "attribute":
    case "property":
    case "selector-class":
    case "params":
      return style.cyan;
    case "deletion":
      return style.red;
    default:
      return undefined;
  }
}

/** highlight.js's HTML as terminal colors, one string per source line. */
function toAnsi(html: string, style: Style): string[] {
  const lines: string[] = [];
  let line = "";
  const stack: (((text: string) => string) | undefined)[] = [];
  const paint = (text: string): string => {
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const color = stack[index];
      if (color !== undefined) return color(text);
    }
    return text;
  };
  for (const part of html.split(/(<span class="[^"]*">|<\/span>)/)) {
    if (part.startsWith("<span")) stack.push(colorFor(/class="([^"]*)"/.exec(part)![1]!, style));
    else if (part === "</span>") stack.pop();
    else {
      // A scope can run over lines (a block comment); each line gets its color on its own.
      const pieces = decode(part).split("\n");
      pieces.forEach((piece, index) => {
        if (index > 0) {
          lines.push(line);
          line = "";
        }
        line += paint(piece);
      });
    }
  }
  lines.push(line);
  return lines;
}

/** Code in color, a string per line; plain when the language isn't known or highlighting isn't loaded. */
export function highlight(code: string, language: string | undefined, style: Style): string[] {
  if (!style.enabled || hljs === undefined || !language) return code.split("\n");
  const known = hljs.getLanguage(language);
  if (known === undefined) return code.split("\n");
  const key = `${language}\0${code}`;
  const cached = highlightCache.get(key);
  if (cached !== undefined) {
    highlightCache.delete(key);
    highlightCache.set(key, cached);
    return cached;
  }
  try {
    const result = toAnsi(hljs.highlight(code, { language, ignoreIllegals: true }).value, style);
    if (code.length <= 64 * 1024) {
      highlightCache.set(key, result);
      if (highlightCache.size > HIGHLIGHT_CACHE_MAX) {
        const oldest = highlightCache.keys().next().value;
        if (oldest !== undefined) highlightCache.delete(oldest);
      }
    }
    return result;
  } catch {
    return code.split("\n");
  }
}

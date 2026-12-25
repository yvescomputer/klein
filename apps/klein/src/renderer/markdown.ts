import { Check, Copy, iconMarkup, WrapText } from "./icons/index.js";
import { Marked, type TokenizerAndRendererExtension, type Tokens } from "marked";
import hljs from "highlight.js/lib/common";
import { renderTexNow } from "./math-engine.js";
import { CODEX_VIZ_REFERENCE, codexViz, vizCodexUrl } from "../shared/visualizations.js";

const HTML_SPECIAL = /[&<>"']/g;
const HTML_SPECIAL_TEST = /[&<>"']/;

export function escapeHtml(text: string): string {
  if (!HTML_SPECIAL_TEST.test(text)) return text;
  return text.replace(HTML_SPECIAL, (char) =>
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === '"' ? "&quot;" : "&#39;",
  );
}

/** Simple bounded LRU cache backed by Map insertion order. */
class LruCache<K, V> {
  readonly #map = new Map<K, V>();
  readonly #max: number;

  constructor(max: number) {
    this.#max = max;
  }

  get(key: K): V | undefined {
    const value = this.#map.get(key);
    if (value !== undefined) {
      this.#map.delete(key);
      this.#map.set(key, value);
    }
    return value;
  }

  set(key: K, value: V): void {
    if (this.#map.has(key)) this.#map.delete(key);
    else if (this.#map.size >= this.#max) {
      const oldest = this.#map.keys().next().value;
      if (oldest !== undefined) this.#map.delete(oldest);
    }
    this.#map.set(key, value);
  }
}

/** Past this, guessing a fence's language costs more than it's worth. */
const AUTO_DETECT_LIMIT = 4_000;
/** Cap on cached code/math entry sizes so huge blobs don't bloat memory. */
const MAX_CACHED_CODE_CHARS = 64_000;
const MAX_CACHED_DOC_CHARS = 128_000;
/** Streaming code blocks longer than this highlight incrementally per stable line boundary. */
const STREAM_CODE_INCREMENTAL_MIN = 400;

const HIGHLIGHT_CACHE = new LruCache<string, string>(512);
const AUTO_HIGHLIGHT_CACHE = new LruCache<string, { value: string; label: string }>(256);
const MATH_CACHE = new LruCache<string, string>(512);
const SETTLED_BLOCKS_CACHE = new LruCache<string, readonly string[]>(256);

/**
 * Raw HTML an agent writes is about HTML, not for us to run: only these
 * formatting tags come through (attributes dropped), and anything else,
 * <style> and form controls included, shows as the text it is.
 */
const KEPT_TAGS = new Set([
  "b", "blockquote", "br", "code", "del", "details", "em", "hr", "i", "ins", "kbd",
  "mark", "p", "s", "small", "strike", "strong", "sub", "summary", "sup", "u", "wbr",
]);

const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const HTML_TAG = /<(\/?)([a-zA-Z][\w-]*)(?:[\s/][^<>]*)?>|</g;

export function tameHtml(html: string): string {
  if (!html.includes("<")) return html;
  const withoutComments = html.includes("<!--") ? html.replace(HTML_COMMENT, "") : html;
  if (!withoutComments.includes("<")) return withoutComments;
  return withoutComments.replace(HTML_TAG, (match, slash: string | undefined, name: string | undefined) =>
    name !== undefined && KEPT_TAGS.has(name.toLowerCase()) ? `<${slash ?? ""}${name.toLowerCase()}>` : escapeHtml(match),
  );
}

/** Schemes the browser opens itself (externally); everything else is a path in the project. */
const WEB_LINK = /^(?:https?|mailto):/i;
/** `file.ts:42` is a file and a line, not a `file.ts:` scheme. */
const SCHEME = /^[a-z][a-z\d+.-]*:(?!\d)/i;

/**
 * The file a link in a reply points at, as `path` or `path:line`, or null
 * when it is a web link. Agents link files as `/abs/file.ts#L42`,
 * `src/file.ts`, `file:///abs/file.ts` or `file.ts:42`.
 */
export function linkTarget(href: string): string | null {
  if (WEB_LINK.test(href)) return null;
  let path = href;
  if (/^file:/i.test(path)) path = path.replace(/^file:(?:\/\/(?:localhost)?)?/i, "");
  // A Windows drive ("C:/x") reads like a scheme; anything else that does isn't a file.
  else if (SCHEME.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
  let line = "";
  const hash = path.indexOf("#");
  if (hash >= 0) {
    const anchor = /^L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i.exec(path.slice(hash + 1));
    if (anchor) line = `:${anchor[1]}${anchor[2] !== undefined ? `:${anchor[2]}` : ""}`;
    // A PDF's page (`slides.pdf#page=14`) is for the document pane, which opens there.
    const page = /^page=(\d+)$/i.exec(path.slice(hash + 1));
    if (page && /\.pdf$/i.test(path.slice(0, hash))) line = `#page=${page[1]}`;
    path = path.slice(0, hash);
  }
  path = path.replace(/\?.*$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // A stray % in a path: keep it as written.
  }
  // `file:///C:/x` leaves a slash before the drive.
  if (/^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
  return path ? path + line : null;
}

/** Inline code that is just a document's path, maybe with a page: no spaces, no command around it. */
const DOCUMENT_CODE = /^(?:~\/|\/|\.{1,2}\/|file:\/\/)?[^\s`'"<>|;&$]+\.(?:pdf(?:#page=\d+)?|html?)$/i;

/** Images that can load inside the app; the CSP blocks the web, and a relative path is a project file. */
const INLINE_IMAGE = /^data:image\//i;

/** The code header is built outside React, so its icons are markup. */
const WRAP_ICON = iconMarkup(WrapText, 13);
const COPY_ICON = iconMarkup(Copy, 13, "code-copy-icon");
const CHECK_ICON = iconMarkup(Check, 13, "code-check-icon");

/** TeX between `$$ $$` or `\[ \]` on lines of its own, without a blank line inside. */
const DISPLAY_MATH = /^ {0,3}(?:\$\$((?:(?!\n[ \t]*\n)[\s\S])+?)\$\$|\\\[((?:(?!\n[ \t]*\n)[\s\S])+?)\\\])[ \t]*(?:\n+|$)/;
/**
 * TeX in a line: `\( \)`, `\[ \]`, `$$ $$`, or `$ $` hugging what it holds
 * and not followed by a digit, so "between $5 and $10" stays money.
 */
const INLINE_MATH =
  /^(?:\\\(((?:(?!\n[ \t]*\n)[\s\S])+?)\\\)|\\\[((?:(?!\n[ \t]*\n)[\s\S])+?)\\\]|\$\$((?:(?!\n[ \t]*\n)[^$])+?)\$\$|\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d))/;

interface MathToken extends Tokens.Generic {
  tex: string;
  display: boolean;
}

/**
 * Formulas set by KaTeX. The source goes along in data-tex, for copying; one
 * KaTeX can't read shows as that source, in red.
 */
export function mathHtml(tex: string, display: boolean): string {
  const key = (display ? "D:" : "I:") + tex;
  const cached = MATH_CACHE.get(key);
  if (cached !== undefined) return cached;
  const html = renderTexNow(tex, display);
  // KaTeX still loading (packaged renderer): the source for now; <Markdown> renders again once it's here.
  if (html === undefined) {
    return `<span class="math math-pending${display ? " math-display" : ""}" data-tex="${escapeHtml(tex)}">${escapeHtml(tex)}</span>`;
  }
  const out = `<span class="math${display ? " math-display" : ""}" data-tex="${escapeHtml(tex)}">${html}</span>`;
  if (tex.length <= MAX_CACHED_CODE_CHARS) MATH_CACHE.set(key, out);
  return out;
}

interface VizToken extends Tokens.Generic {
  path: string;
  title?: string;
  wide: boolean;
}

/** Where a Codex visualization goes: its frame is mounted in its place (items.tsx). */
function vizSlot({ path, title, wide }: VizToken): string {
  return (
    `<span class="viz-slot" data-viz-src="${escapeHtml(vizCodexUrl(path))}" data-viz-title="${escapeHtml(title ?? "Visualization")}"` +
    `${wide ? ' data-viz-wide="true"' : ""}></span>`
  );
}

/**
 * Codex's `\ue200visualize\ue202{"path":…}\ue201`, from its own visualize
 * plugin (off in Klein's sessions, but in chats from before): on a line of
 * its own a block, else in the line.
 */
const CODEX_VIZ_BLOCK = new RegExp(`^ {0,3}${CODEX_VIZ_REFERENCE.source}[ \\t]*(?:\\n+|$)`);
const CODEX_VIZ_INLINE = new RegExp(`^${CODEX_VIZ_REFERENCE.source}`);

const CODEX_VIZ: TokenizerAndRendererExtension[] = [
  {
    name: "codexVizBlock",
    level: "block",
    start: (src) => {
      if (!src.includes("\ue200visualize\ue202")) return undefined;
      return src.match(/^ {0,3}\ue200visualize\ue202/m)?.index;
    },
    tokenizer(src) {
      const match = CODEX_VIZ_BLOCK.exec(src);
      const viz = match ? codexViz(match[1]!) : undefined;
      if (!match || viz === undefined) return undefined;
      return { type: "codexVizBlock", raw: match[0], ...viz } satisfies VizToken;
    },
    renderer: (token) => `<div class="viz-block">${vizSlot(token as VizToken)}</div>\n`,
  },
  {
    name: "codexViz",
    level: "inline",
    start: (src) => {
      const at = src.indexOf("\ue200visualize\ue202");
      return at >= 0 ? at : undefined;
    },
    tokenizer(src) {
      const match = CODEX_VIZ_INLINE.exec(src);
      const viz = match ? codexViz(match[1]!) : undefined;
      if (!match || viz === undefined) return undefined;
      return { type: "codexViz", raw: match[0], ...viz } satisfies VizToken;
    },
    renderer: (token) => vizSlot(token as VizToken),
  },
];

const MATH: TokenizerAndRendererExtension[] = [
  {
    name: "displayMath",
    level: "block",
    start: (src) => {
      if (!src.includes("$$") && !src.includes("\\[")) return undefined;
      return src.match(/^ {0,3}(?:\$\$|\\\[)/m)?.index;
    },
    tokenizer(src) {
      const match = DISPLAY_MATH.exec(src);
      const tex = match?.[1] ?? match?.[2];
      if (!match || tex === undefined || !tex.trim()) return undefined;
      return { type: "displayMath", raw: match[0], tex: tex.trim(), display: true } satisfies MathToken;
    },
    renderer: (token) => `<p class="math-block">${mathHtml((token as MathToken).tex, true)}</p>\n`,
  },
  {
    name: "inlineMath",
    level: "inline",
    // Before a backslash too, so `\$` is the escape it is.
    start: (src) => {
      if (!src.includes("$") && !src.includes("\\")) return undefined;
      return src.match(/\\?\$|\\[([]/)?.index;
    },
    tokenizer(src) {
      const match = INLINE_MATH.exec(src);
      if (!match) return undefined;
      const display = match[2] !== undefined || match[3] !== undefined;
      const tex = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "").trim();
      if (!tex) return undefined;
      return { type: "inlineMath", raw: match[0], tex, display } satisfies MathToken;
    },
    renderer: (token) => mathHtml((token as MathToken).tex, (token as MathToken).display),
  },
];

/**
 * Codex's desktop app cites a file as `:codex-file-citation{path="…"}` and
 * marks footnotes with `:codex-annotation{…}`, for its own UI to draw. Here
 * a citation is a link to the file and a marker is dropped.
 */
export function withoutCodexDirectives(text: string): string {
  if (!text.includes(":codex-")) return text;
  return text
    .replace(/[ \t]*:codex-annotation\{[^}\n]*\}/g, "")
    .replace(/:codex-file-citation\{([^}\n]*)\}/g, (match, attributes: string) => {
      const path = /\bpath=(?:"((?:[^"\\]|\\.)*)"|([^\s"}]+))/.exec(attributes);
      if (!path) return match;
      const file = path[1] !== undefined ? path[1].replace(/\\(.)/g, "$1") : path[2]!;
      const name = file.split(/[\\/]/).filter(Boolean).pop() ?? file;
      return `[${name.replace(/[[\]\\]/g, "\\$&")}](<${file}>)`;
    });
}

interface HljsModeNode {
  parent?: unknown;
}

interface HljsResultWithTop {
  value: string;
  _top?: HljsModeNode;
}

interface StreamCodeState {
  language: string;
  frozenText: string;
  frozenHtml: string;
  /** Last trailing partial line (no newline) when it highlighted cleanly back to root mode. */
  lastRemText?: string | undefined;
  lastRemHtml?: string | undefined;
}

interface ActiveStreamHighlight {
  code?: StreamCodeState | undefined;
  usedIncremental: boolean;
}

/** Per-call streaming code highlight state, bound during `markdownBlocks` execution. */
let activeStreamHighlight: ActiveStreamHighlight | undefined;

function highlightTailRem(rem: string, language: string, state: StreamCodeState): string {
  if (rem.length === 0) {
    state.lastRemText = undefined;
    state.lastRemHtml = undefined;
    return state.frozenHtml;
  }
  const res = hljs.highlight(rem, { language, ignoreIllegals: true }) as HljsResultWithTop;
  if (res._top !== undefined && res._top.parent === undefined && !rem.includes("//")) {
    // Only reuse across a newline when not a single-line comment (which closes at `\n`).
    state.lastRemText = rem;
    state.lastRemHtml = res.value;
  } else {
    state.lastRemText = undefined;
    state.lastRemHtml = undefined;
  }
  return state.frozenHtml + res.value;
}

function highlightCode(text: string, language: string, streaming: boolean): string {
  const cacheKey = `${language}\0${text}`;
  const cached = HIGHLIGHT_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;

  if (streaming && activeStreamHighlight !== undefined && text.length >= STREAM_CODE_INCREMENTAL_MIN) {
    const prev = activeStreamHighlight.code;
    if (prev !== undefined && prev.language === language && text.startsWith(prev.frozenText)) {
      const tail = text.slice(prev.frozenText.length);
      if (tail.length === 0) {
        activeStreamHighlight.usedIncremental = true;
        return prev.frozenHtml;
      }
      const nl = tail.lastIndexOf("\n");
      if (nl >= 0) {
        const stable = tail.slice(0, nl + 1);
        // Fast path: the newly completed line matches the trailing line we just highlighted in root mode.
        if (
          prev.lastRemText !== undefined &&
          prev.lastRemHtml !== undefined &&
          stable.length === prev.lastRemText.length + 1 &&
          stable.charCodeAt(stable.length - 1) === 10 &&
          stable.startsWith(prev.lastRemText)
        ) {
          prev.frozenText += stable;
          prev.frozenHtml += `${prev.lastRemHtml}\n`;
          activeStreamHighlight.usedIncremental = true;
          return highlightTailRem(tail.slice(nl + 1), language, prev);
        }
        const res = hljs.highlight(stable, { language, ignoreIllegals: true }) as HljsResultWithTop;
        if (res._top !== undefined && res._top.parent === undefined) {
          prev.frozenText += stable;
          prev.frozenHtml += res.value;
          activeStreamHighlight.usedIncremental = true;
          return highlightTailRem(tail.slice(nl + 1), language, prev);
        }
      }
      activeStreamHighlight.usedIncremental = true;
      prev.lastRemText = undefined;
      prev.lastRemHtml = undefined;
      return prev.frozenHtml + hljs.highlight(tail, { language, ignoreIllegals: true }).value;
    }

    const nl = text.lastIndexOf("\n");
    if (nl >= 0) {
      const stable = text.slice(0, nl + 1);
      const res = hljs.highlight(stable, { language, ignoreIllegals: true }) as HljsResultWithTop;
      if (res._top !== undefined && res._top.parent === undefined) {
        const state: StreamCodeState = { language, frozenText: stable, frozenHtml: res.value };
        activeStreamHighlight.code = state;
        activeStreamHighlight.usedIncremental = true;
        return highlightTailRem(text.slice(nl + 1), language, state);
      }
    }
  }

  const value = hljs.highlight(text, { language, ignoreIllegals: true }).value;
  if (text.length <= MAX_CACHED_CODE_CHARS) HIGHLIGHT_CACHE.set(cacheKey, value);
  return value;
}

export function toggleCodeWrap(target: Element): boolean {
  const button = target.closest(".code-wrap");
  if (!button) return false;
  button.ariaPressed = button.ariaPressed === "true" ? "false" : "true";
  return true;
}

function renderCodeBlock(text: string, lang: string | undefined, guessLanguages: boolean): string {
  const language = (lang ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  let body: string;
  let label = language;
  try {
    if (language && hljs.getLanguage(language)) {
      body = highlightCode(text, language, !guessLanguages);
    } else if (!language && guessLanguages && text.length < AUTO_DETECT_LIMIT) {
      const cachedAuto = AUTO_HIGHLIGHT_CACHE.get(text);
      if (cachedAuto !== undefined) {
        body = cachedAuto.value;
        label = cachedAuto.label;
      } else {
        const guess = hljs.highlightAuto(text);
        if (guess.relevance >= 5) {
          body = guess.value;
          label = guess.language ?? "";
        } else {
          body = escapeHtml(text);
        }
        AUTO_HIGHLIGHT_CACHE.set(text, { value: body, label });
      }
    } else {
      body = escapeHtml(text);
    }
  } catch {
    body = escapeHtml(text);
  }
  if (!label) label = "text";
  return (
    `<div class="code-block"><div class="code-head"><span class="code-lang">${escapeHtml(label)}</span>` +
    `<button aria-label="Wrap lines" aria-pressed="false" class="btn sm ghost code-wrap" type="button">${WRAP_ICON}<span>Wrap</span></button>` +
    `<button aria-label="Copy code" class="btn sm ghost code-copy" type="button">${COPY_ICON}${CHECK_ICON}<span>Copy</span></button></div>` +
    `<pre><code class="hljs">${body}</code></pre></div>`
  );
}

function createMarked(guessLanguages: boolean): Marked {
  return new Marked({
    gfm: true,
    breaks: false,
    extensions: [...CODEX_VIZ, ...MATH],
    renderer: {
      // Fenced code gets highlight.js colouring and a header with its language and controls.
      code({ text, lang }: Tokens.Code) {
        return renderCodeBlock(text, lang, guessLanguages);
      },
      html({ text, block }: Tokens.HTML | Tokens.Tag) {
        const tamed = tameHtml(text);
        // A comment, say, leaves nothing to show and no gap either.
        if (!tamed.trim()) return "";
        // A raw block that came out as plain text still reads as a paragraph,
        // line breaks and all.
        return block && !/^\s*<\/?[a-z]/.test(tamed)
          ? `<p class="markdown-raw">${tamed.trim()}</p>\n`
          : tamed;
      },
      // Electron has no status bar, so a link shows where it goes on hover. A
      // file goes in data-file: the sanitizer drops an href like `C:/x` or
      // `file:///x` that it can't place.
      link({ href, title, tokens }: Tokens.Link) {
        const file = linkTarget(href);
        const tip = escapeHtml(title || file || href);
        // A document's code span inside a link's text is the link's text, not a link of its own.
        const label = this.parser.parseInline(tokens).replace(/<a href="#" class="code-link"[^>]*>(<code>[\s\S]*?<\/code>)<\/a>/g, "$1");
        return file !== null
          ? `<a href="#" data-file="${escapeHtml(file)}" title="${tip}">${label}</a>`
          : `<a href="${escapeHtml(href)}" title="${tip}">${label}</a>`;
      },
      // A document named in inline code (`slides.pdf`, `slides.pdf#page=3`) opens like a link to
      // it; any other code span renders as marked's own (false falls through to it).
      codespan({ text }: Tokens.Codespan) {
        const file = DOCUMENT_CODE.test(text.trim()) ? linkTarget(text.trim()) : null;
        if (file === null) return false;
        return `<a href="#" class="code-link" data-file="${escapeHtml(file)}" title="${escapeHtml(file)}"><code>${escapeHtml(text)}</code></a>`;
      },
      image({ href, title, text }: Tokens.Image) {
        const tip = escapeHtml(title || href);
        if (INLINE_IMAGE.test(href)) {
          return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}" title="${tip}">`;
        }
        return `<a class="markdown-image-link" href="${escapeHtml(href)}" title="${tip}">${escapeHtml(text || href)}</a>`;
      },
    },
  });
}

const settled = createMarked(true);
/** Streaming text re-renders every frame: guessing an unlabelled fence's language waits for the end. */
const live = createMarked(false);

interface StreamPrefixState {
  /** Exact source prefix already lexed into `frozenBlocks`; `open` container depth is 0 at the end of `prefix`. */
  prefix: string;
  /** Emitted block raw keys corresponding to `prefix`: a bare string for single-token blocks, or string[] for containers. */
  frozenBlocks: (string | string[])[];
  /** Token raws currently owned by `prefix` (kept in `cache.html`). */
  frozenRaws: Set<string>;
  /** Token raws from the previous active tail (deleted from `cache.html` when replaced). */
  tailRaws: string[];
  /** Incremental streaming code highlight state for the active trailing code block. */
  code?: StreamCodeState | undefined;
  /** Token raws whose HTML used incremental streaming code highlighting (re-highlighted whole on settle). */
  incrementalRaws: Set<string>;
}

function collectFrozenHtml(frozenBlocks: readonly (string | string[])[], cacheHtml: Map<string, string>): string[] {
  const len = frozenBlocks.length;
  const blocks = new Array<string>(len);
  for (let i = 0; i < len; i += 1) {
    const entry = frozenBlocks[i]!;
    if (typeof entry === "string") {
      blocks[i] = cacheHtml.get(entry) ?? "";
    } else {
      let combined = "";
      for (let j = 0; j < entry.length; j += 1) combined += cacheHtml.get(entry[j]!) ?? "";
      blocks[i] = combined;
    }
  }
  return blocks;
}

/**
 * Block HTML by source across calls, with the reference links (`[1]: url`)
 * it was parsed against: a definition arriving later changes earlier blocks.
 */
export interface BlockCache {
  html: Map<string, string>;
  links?: string | undefined;
  /** Whether the cache last rendered in streaming mode (unlabelled fences wait for settle). */
  streaming?: boolean | undefined;
  /** Internal incremental prefix state for O(1)-tail streaming updates. */
  stream?: StreamPrefixState | undefined;
}

/** Raw HTML wrappers a block can open and a later one close. */
const CONTAINER = /<(\/?)(?:details|blockquote)>/g;

/** Marker for an unlabelled code block that skips language guessing while streaming. */
const UNLABELLED_CODE_MARKER = '<span class="code-lang">text</span>';

function containerDelta(open: number, html: string): number {
  if (!html.includes("details>") && !html.includes("blockquote>")) return open;
  let next = open;
  CONTAINER.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CONTAINER.exec(html)) !== null) {
    next = Math.max(0, next + (match[1] ? -1 : 1));
  }
  return next;
}

function hasAnyLink(links: Record<string, unknown>): boolean {
  for (const _ in links) return true;
  return false;
}

function isMergeableBlock(token: Tokens.Generic): boolean {
  if (token.type === "list") return true;
  if (token.type === "code") {
    // Indented code blocks can merge with a following indented code block across blank lines;
    // fenced code blocks (``` or ~~~) cannot once another block has started after them.
    const trimmed = token.raw.trimStart();
    return !trimmed.startsWith("```") && !trimmed.startsWith("~~~");
  }
  return false;
}

/**
 * Last token index `<= lastNonSpace - 1` that is guaranteed final even if arbitrary
 * text is appended to `tokens[lastNonSpace]`. Returns -1 when nothing can freeze yet.
 */
function findFreezeEnd(tokens: readonly Tokens.Generic[], openAfter: readonly number[]): number {
  let lastNonSpace = -1;
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    if (tokens[i]!.type !== "space") {
      lastNonSpace = i;
      break;
    }
  }
  if (lastNonSpace <= 0) return -1;

  // Walk back past any immediately preceding list / indented code block that could
  // still merge with a continuation starting at `lastNonSpace`.
  let limit = lastNonSpace - 1;
  while (limit >= 0) {
    let prevNonSpace = limit;
    while (prevNonSpace >= 0 && tokens[prevNonSpace]!.type === "space") prevNonSpace -= 1;
    if (prevNonSpace < 0) return -1;
    if (isMergeableBlock(tokens[prevNonSpace]!)) {
      limit = prevNonSpace - 1;
      continue;
    }
    break;
  }
  if (limit < 0) return -1;

  // Only freeze at a boundary where no raw HTML container (<details>/<blockquote>) is open.
  for (let i = limit; i >= 0; i -= 1) {
    if (openAfter[i] === 0) return i;
  }
  return -1;
}

function renderToken(marked: Marked, token: Tokens.Generic, streamHighlight?: ActiveStreamHighlight): { html: string; usedIncremental: boolean } {
  const prev = activeStreamHighlight;
  if (streamHighlight !== undefined) {
    streamHighlight.usedIncremental = false;
    activeStreamHighlight = streamHighlight;
  } else {
    activeStreamHighlight = undefined;
  }
  try {
    let html = marked.parser([token]);
    // A frame for the table to scroll inside: a table can't round its own corners.
    if (token.type === "table") html = `<div class="table-wrap">${html}</div>`;
    return { html, usedIncremental: streamHighlight?.usedIncremental === true };
  } finally {
    activeStreamHighlight = prev;
  }
}

/**
 * A reply as one HTML string per top-level block, so a renderer can keep the
 * blocks that didn't change while the text streams. A raw `<details>` and
 * the markdown up to its `</details>` make one block, so it is sanitized
 * whole. The cache keeps only what the text still has.
 */
export function markdownBlocks(text: string, streaming: boolean, cache?: BlockCache): string[] {
  // Fresh settled call (remounting a virtualized/settled message or stateless helper): serve from LRU.
  if (!streaming && (cache === undefined || cache.html.size === 0) && text.length <= MAX_CACHED_DOC_CHARS) {
    const cached = SETTLED_BLOCKS_CACHE.get(text);
    if (cached !== undefined) return cached.slice();
  }

  // Handle streaming -> settled transition selectively: only unlabelled fences and
  // incrementally highlighted streaming code blocks need re-rendering.
  if (cache !== undefined && cache.streaming !== undefined && cache.streaming !== streaming) {
    const incremental = cache.stream?.incrementalRaws;
    let invalidatedFrozen = false;
    if (!streaming) {
      for (const [raw, html] of cache.html) {
        if (html.includes(UNLABELLED_CODE_MARKER) || incremental?.has(raw) === true) {
          cache.html.delete(raw);
          if (cache.stream?.frozenRaws.has(raw) === true) invalidatedFrozen = true;
        }
      }
      if (invalidatedFrozen) cache.stream = undefined;
      else if (cache.stream !== undefined) {
        cache.stream.code = undefined;
        cache.stream.incrementalRaws.clear();
      }
    } else {
      cache.stream = undefined;
    }
  }
  if (cache !== undefined) cache.streaming = streaming;

  const marked = streaming ? live : settled;

  // Incremental prefix fast path: when `text` extends our frozen prefix and neither
  // has reference link definitions or Codex directives in the new tail, lex ONLY the tail.
  const stream = cache?.stream;
  if (
    cache !== undefined &&
    stream !== undefined &&
    cache.links === "{}" &&
    text.length >= stream.prefix.length &&
    text.startsWith(stream.prefix) &&
    text.indexOf(":codex-", stream.prefix.length) === -1
  ) {
    const tailText = text.slice(stream.prefix.length);

    // Fast path for a streaming unclosed 3-backtick fenced code block: avoids running
    // marked's full lexer over a growing multi-KB code block on every token frame.
    if (streaming && tailText.startsWith("```") && tailText.charCodeAt(3) !== 96) {
      const firstNl = tailText.indexOf("\n");
      if (firstNl >= 3) {
        const info = tailText.slice(3, firstNl);
        if (!info.includes("`") && tailText.indexOf("```", firstNl + 1) === -1) {
          const blocks = collectFrozenHtml(stream.frozenBlocks, cache.html);
          const tailHighlight: ActiveStreamHighlight = {
            ...(stream.code !== undefined ? { code: stream.code } : {}),
            usedIncremental: false,
          };
          const prevActive = activeStreamHighlight;
          activeStreamHighlight = tailHighlight;
          let html: string;
          try {
            html = renderCodeBlock(tailText.slice(firstNl + 1), info, false);
          } finally {
            activeStreamHighlight = prevActive;
          }
          stream.code = tailHighlight.code;
          for (const oldRaw of stream.tailRaws) {
            if (oldRaw !== tailText && !stream.frozenRaws.has(oldRaw)) {
              cache.html.delete(oldRaw);
              stream.incrementalRaws.delete(oldRaw);
            }
          }
          cache.html.set(tailText, html);
          if (tailHighlight.usedIncremental) stream.incrementalRaws.add(tailText);
          stream.tailRaws = [tailText];
          blocks.push(html);
          return blocks;
        }
      }
    }

    const tailTokens = marked.lexer(tailText);
    if (!hasAnyLink(tailTokens.links)) {
      const blocks = collectFrozenHtml(stream.frozenBlocks, cache.html);

      const tailHighlight: ActiveStreamHighlight | undefined = streaming
        ? { ...(stream.code !== undefined ? { code: stream.code } : {}), usedIncremental: false }
        : undefined;
      const openAfter: number[] = new Array(tailTokens.length);
      const tokenHtml: (string | undefined)[] = new Array(tailTokens.length);
      const newTailRaws = new Set<string>();
      let open = 0;

      for (let i = 0; i < tailTokens.length; i += 1) {
        const token = tailTokens[i]!;
        if (token.type === "space") {
          openAfter[i] = open;
          continue;
        }
        let html = cache.html.get(token.raw);
        if (html === undefined) {
          const rendered = renderToken(marked, token, tailHighlight);
          html = rendered.html;
          if (rendered.usedIncremental) stream.incrementalRaws.add(token.raw);
          cache.html.set(token.raw, html);
        }
        newTailRaws.add(token.raw);
        tokenHtml[i] = html;
        if (html.trim()) {
          if (open > 0) blocks[blocks.length - 1] += html;
          else blocks.push(html);
          open = containerDelta(open, html);
        }
        openAfter[i] = open;
      }

      if (tailHighlight !== undefined) stream.code = tailHighlight.code;

      // Remove stale tail entries from `cache.html` so it keeps only active raws.
      for (const oldRaw of stream.tailRaws) {
        if (!newTailRaws.has(oldRaw) && !stream.frozenRaws.has(oldRaw)) {
          cache.html.delete(oldRaw);
          stream.incrementalRaws.delete(oldRaw);
        }
      }

      // Advance the frozen prefix across newly finalized leading tail tokens.
      const freezeEnd = findFreezeEnd(tailTokens, openAfter);
      if (freezeEnd >= 0) {
        let frozenChars = 0;
        let freezeOpen = 0;
        for (let i = 0; i <= freezeEnd; i += 1) {
          const token = tailTokens[i]!;
          frozenChars += token.raw.length;
          if (token.type === "space") continue;
          stream.frozenRaws.add(token.raw);
          const html = tokenHtml[i] ?? "";
          if (!html.trim()) continue;
          if (freezeOpen > 0) {
            const lastIdx = stream.frozenBlocks.length - 1;
            const prev = stream.frozenBlocks[lastIdx]!;
            if (typeof prev === "string") stream.frozenBlocks[lastIdx] = [prev, token.raw];
            else prev.push(token.raw);
          } else {
            stream.frozenBlocks.push(token.raw);
          }
          freezeOpen = containerDelta(freezeOpen, html);
        }
        if (frozenChars > 0) {
          stream.prefix += tailText.slice(0, frozenChars);
          // A new block has started after the frozen prefix; reset active streaming code state.
          stream.code = undefined;
        }
        const remainingTail: string[] = [];
        for (let i = freezeEnd + 1; i < tailTokens.length; i += 1) {
          const token = tailTokens[i]!;
          if (token.type !== "space") remainingTail.push(token.raw);
        }
        stream.tailRaws = remainingTail;
      } else {
        stream.tailRaws = [...newTailRaws];
      }

      if (!streaming && text.length <= MAX_CACHED_DOC_CHARS && !blocks.some((b) => b.includes("math-pending"))) {
        SETTLED_BLOCKS_CACHE.set(text, blocks.slice());
      }
      return blocks;
    }
    // A reference link definition arrived in the tail: fall through to full document lex.
    cache.stream = undefined;
  }

  // Full document lex (first call, non-append edit, Codex directive, or reference link definition).
  const hasCodex = text.includes(":codex-");
  const source = hasCodex ? withoutCodexDirectives(text) : text;
  const tokens = marked.lexer(source);
  const links = hasAnyLink(tokens.links) ? JSON.stringify(tokens.links) : "{}";
  if (cache && cache.links !== links) {
    cache.html.clear();
    cache.links = links;
    cache.stream = undefined;
  }

  const fullHighlight: ActiveStreamHighlight | undefined = streaming ? { usedIncremental: false } : undefined;
  const incrementalRaws = new Set<string>();
  const used = new Map<string, string>();
  const blocks: string[] = [];
  const openAfter: number[] = new Array(tokens.length);
  const tokenHtml: (string | undefined)[] = new Array(tokens.length);
  let open = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.type === "space") {
      openAfter[i] = open;
      continue;
    }
    let html = cache?.html.get(token.raw) ?? used.get(token.raw);
    if (html === undefined) {
      const rendered = renderToken(marked, token, fullHighlight);
      html = rendered.html;
      if (rendered.usedIncremental) incrementalRaws.add(token.raw);
    }
    used.set(token.raw, html);
    tokenHtml[i] = html;
    if (html.trim()) {
      if (open > 0) blocks[blocks.length - 1] += html;
      else blocks.push(html);
      open = containerDelta(open, html);
    }
    openAfter[i] = open;
  }

  if (cache) {
    cache.html = used;
    if (!hasCodex && links === "{}") {
      const freezeEnd = findFreezeEnd(tokens, openAfter);
      const frozenBlocks: (string | string[])[] = [];
      const frozenRaws = new Set<string>();
      const tailRaws: string[] = [];
      let frozenChars = 0;
      if (freezeEnd >= 0) {
        let freezeOpen = 0;
        for (let i = 0; i <= freezeEnd; i += 1) {
          const token = tokens[i]!;
          frozenChars += token.raw.length;
          if (token.type === "space") continue;
          frozenRaws.add(token.raw);
          const html = tokenHtml[i] ?? "";
          if (!html.trim()) continue;
          if (freezeOpen > 0) {
            const lastIdx = frozenBlocks.length - 1;
            const prev = frozenBlocks[lastIdx]!;
            if (typeof prev === "string") frozenBlocks[lastIdx] = [prev, token.raw];
            else prev.push(token.raw);
          } else {
            frozenBlocks.push(token.raw);
          }
          freezeOpen = containerDelta(freezeOpen, html);
        }
        for (let i = freezeEnd + 1; i < tokens.length; i += 1) {
          const token = tokens[i]!;
          if (token.type !== "space") tailRaws.push(token.raw);
        }
      } else {
        for (let i = 0; i < tokens.length; i += 1) {
          const token = tokens[i]!;
          if (token.type !== "space") tailRaws.push(token.raw);
        }
      }
      cache.stream = {
        prefix: source.slice(0, frozenChars),
        frozenBlocks,
        frozenRaws,
        tailRaws,
        ...(fullHighlight?.code !== undefined ? { code: fullHighlight.code } : {}),
        incrementalRaws,
      };
    } else {
      cache.stream = undefined;
    }
  }
  if (!streaming && text.length <= MAX_CACHED_DOC_CHARS && !blocks.some((b) => b.includes("math-pending"))) {
    SETTLED_BLOCKS_CACHE.set(text, blocks.slice());
  }

  return blocks;
}

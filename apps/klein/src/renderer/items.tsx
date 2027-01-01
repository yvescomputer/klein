import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import { useWhole } from "./bodies.js";
import {
  ArrowRight,
  Blocks,
  BookOpen,
  Bot,
  Brain,
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CornerDownLeft,
  CornerDownRight,
  CircleAlert,
  CircleDot,
  FileMinus,
  FilePen,
  FilePlus,
  FileSymlink,
  FileText,
  FlaskConical,
  FolderCog,
  GitBranch,
  GitFork,
  Globe,
  ImageOff,
  Loader2,
  Map as MapIcon,
  MessagesSquare,
  Pencil,
  Reply,
  RotateCcw,
  ScanEye,
  Search,
  MessageCircleQuestion,
  ShieldQuestion,
  Square,
  SquareCheck,
  Telescope,
  Terminal,
  TriangleAlert,
  Undo2,
  Workflow,
  Wrench,
  X,
} from "./icons/index.js";
import type { FileChange, PermissionQuestion, ToolKind } from "@klein-kit/core";
import { Button, IconButton, ItemButton, TextArea, TextField } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import type { Attachment, FileLinkAction, MessageOrigin, PromptAnswer, ReplySummary } from "../shared/ipc.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import type { Attention } from "./attention.js";
import { isBrief, problemOf } from "./problems.js";
import { Recovery, RecoveryContext } from "./recovery.js";
import { ImageViewer } from "./image-viewer.js";
import { ContextMenu, MENU_SEPARATOR, MenuButton, type MenuEntry } from "./menu.js";
import type { ShownViz } from "../shared/visualizations.js";
import { RemoteChatContext, VizBoard } from "./visualizations.js";
import { Subagent } from "./ui/thread/subagent.js";
import { AccountSwitchNote, ContextHandoff, Permission } from "./ui/thread/work.js";
import { vizFrameElement } from "./viz-frames.js";
import { threadSource } from "./thread-mentions.js";
import { isPdfPath, openDocument, pdfMentions } from "./document-links.js";
import { AskLine } from "./ask-line.js";
import { Collapse } from "./collapse.js";
import { ComputerCard } from "./computer.js";
import { rememberableCheck } from "../shared/checks.js";
import { splitMiddle } from "../shared/clip.js";
import { isInlineReference, isMention, isThreadReference, referenceNote, referenceText, type Reference } from "../shared/references.js";
import { findMentions, mentionsIn } from "../shared/mentions.js";
import { isPassage, plainPrompt, shortPassage } from "../shared/passages.js";
import { MentionChip, mentionTitle } from "./mention-chip.js";
import { showMachines } from "./machine-status.js";
import { DiffStat, DiffView, parsePatch, patchHasPositions, type DiffLine } from "./diff.js";
import type { TimelineItem } from "./timeline.js";
import { markdownBlocks, toggleCodeWrap, type BlockCache } from "./markdown.js";
import { isMathReady, onMathReady } from "./math-engine.js";
import { inHiddenPane } from "./parked-pane.js";
import { SUMMARY_MIN_CHARS, SummaryCard, useReplySummary } from "./summary.js";
import { revealId } from "./find.js";
import { useReveal } from "./find-reveal.js";
import {
  imageReadPath,
  loadToolImage,
  type BoardImage,
  type ToolImageLoader,
  type ToolImageView,
} from "./tool-images.js";
import { MonoKleinMark, SadKleinMark } from "./klein-mark.js";
import { kleinTool } from "../shared/klein-tools.js";
import {
  changePaths,
  entryAction,
  groupTimeline,
  keepGroups,
  shortPath,
  summarizeGroup,
  pluralize,
  thoughtHeadline,
  toolCommand,
  toolDetail,
  toolPlan,
  editDiffs,
  extraInput,
  hasEditDiffs,
  hasExtraInput,
  isPatch,
  wholeHunk,
  type NoticeRow,
  type PathBase,
  type TimelineRow,
  type ToolItem,
  type WorkEntryItem,
  type WorkGroupRow,
} from "./workgroups.js";

/** The chat's folder and the home directory, so tool rows can show short paths. */
export const PathBaseContext = createContext<PathBase>({});

/** Rows that have been on screen, so one that moves (narration folding into the work) doesn't ease in again. */
const shownRows = new Set<string>();

function useShown(id: string | undefined): boolean {
  const [shown] = useState(() => id !== undefined && shownRows.has(id));
  useEffect(() => {
    if (id !== undefined) shownRows.add(id);
  }, [id]);
  return shown;
}

/** What a started thread's card needs from the window: to open the thread, and whether it waits on the user. */
export interface ThreadChats {
  open(chatId: string): void;
  attention(chatId: string): Attention | undefined;
}

export const ThreadChatsContext = createContext<ThreadChats | undefined>(undefined);

/** The chat's file-link actions, for file links in replies; absent where files can't be opened. */
export const OpenFileContext = createContext<((path: string, action?: FileLinkAction) => void) | undefined>(undefined);

/** Where the system's file manager is called what it is. */
const SHOW_IN_FOLDER = navigator.platform.startsWith("Mac")
  ? "Show in Finder"
  : navigator.platform.startsWith("Win")
    ? "Show in File Explorer"
    : "Show in folder";

/** A file link's right-click menu. Programs here can't open a file on another computer. */
function fileLinkMenu(open: (path: string, action?: FileLinkAction) => void, path: string, remote: boolean): MenuEntry[] {
  if (remote) {
    return [
      { label: "Open", onSelect: () => open(path, "open") },
      { label: "Copy path", onSelect: () => open(path, "copy") },
    ];
  }
  return [
    { label: "Open", onSelect: () => open(path, "open") },
    { label: "Open in editor", onSelect: () => open(path, "editor") },
    { label: "Open with default app", onSelect: () => open(path, "app") },
    { label: SHOW_IN_FOLDER, onSelect: () => open(path, "folder") },
    MENU_SEPARATOR,
    { label: "Copy path", onSelect: () => open(path, "copy") },
  ];
}

/** Reads an image a tool looked at, for its row's thumbnail, from the computer the chat runs on. */
export const ToolImageContext = createContext<ToolImageLoader | undefined>(undefined);

/**
 * Raw HTML is tamed while parsing (see markdown.ts); this is the second fence,
 * for anything that slips through: no stylesheet or form may reach the app.
 */
const FORBID_TAGS = ["style", "form", "textarea", "select", "option"];
const MAX_SANITIZED_CACHE = 2_000;
const MAX_SANITIZED_ENTRY_CHARS = 64_000;
const sanitizedBlockCache = new Map<string, string>();

/**
 * Sanitize one markdown block's HTML, caching the sanitized string in a bounded
 * LRU so remounted / virtualized blocks skip re-running DOMPurify's full tree walk.
 * Streaming intermediate snapshots pass `cacheable = false` and use DOMPurify's
 * `RETURN_DOM_FRAGMENT` directly, skipping both DOM-to-HTML serialization and
 * the second HTML-to-DOM `<template>` parse while keeping identical sanitization.
 */
function sanitizeToNodes(html: string, cacheable = true): ChildNode[] {
  const cached = sanitizedBlockCache.get(html);
  if (cached !== undefined) {
    sanitizedBlockCache.delete(html);
    sanitizedBlockCache.set(html, cached);
    const tpl = document.createElement("template");
    tpl.innerHTML = cached;
    return [...tpl.content.childNodes];
  }
  if (!cacheable) {
    const fragment = DOMPurify.sanitize(html, { FORBID_TAGS, RETURN_DOM_FRAGMENT: true });
    return fragment === null ? [] : [...fragment.childNodes];
  }
  const clean = DOMPurify.sanitize(html, { FORBID_TAGS });
  if (html.length <= MAX_SANITIZED_ENTRY_CHARS) {
    if (sanitizedBlockCache.size >= MAX_SANITIZED_CACHE) {
      const oldest = sanitizedBlockCache.keys().next().value;
      if (oldest !== undefined) sanitizedBlockCache.delete(oldest);
    }
    sanitizedBlockCache.set(html, clean);
  }
  const tpl = document.createElement("template");
  tpl.innerHTML = clean;
  return [...tpl.content.childNodes];
}

/**
 * If `html` is a single `<p>...</p>` block, return its inner HTML so streaming
 * tokens can update the existing `<p>` element in place (preserving `<p>` identity
 * so `.markdown > :last-child::after` never restarts and `.markdown` doesn't
 * invalidate its subtree on every token).
 */
function paragraphInnerHtml(html: string): string | undefined {
  if (!html.startsWith("<p>")) return undefined;
  let end = -1;
  if (html.endsWith("</p>\n")) end = html.length - 5;
  else if (html.endsWith("</p>")) end = html.length - 4;
  else return undefined;
  if (end < 3) return undefined;
  const inner = html.slice(3, end);
  if (inner.includes("</p>") || inner.includes("<p>") || inner.includes("<p ")) return undefined;
  return inner;
}

const VOID_INLINE_TAGS = new Set(["br", "wbr", "hr", "img", "input", "col", "area", "base", "embed", "link", "meta", "param", "source", "track"]);

/** True when `inner` has balanced inline tags ending at nesting depth 0. */
function endsAtRootInlineDepth(inner: string): boolean {
  let depth = 0;
  let pos = 0;
  const len = inner.length;
  while (pos < len) {
    const lt = inner.indexOf("<", pos);
    if (lt < 0) break;
    const gt = inner.indexOf(">", lt + 1);
    if (gt < 0) return false;
    const tag = inner.slice(lt + 1, gt).trim();
    if (tag.startsWith("!")) {
      pos = gt + 1;
      continue;
    }
    if (tag.startsWith("/")) {
      depth -= 1;
      if (depth < 0) return false;
    } else if (!tag.endsWith("/")) {
      const space = tag.search(/[\s/]/);
      const name = (space < 0 ? tag : tag.slice(0, space)).toLowerCase();
      if (!VOID_INLINE_TAGS.has(name)) depth += 1;
    }
    pos = gt + 1;
  }
  return depth === 0;
}

/** A `<p>` with nothing set on it: raw HTML shows in a `<p class="markdown-raw">`, whose look must not pass to words. */
function isParagraphElement(node: ChildNode | undefined): node is HTMLParagraphElement {
  return node !== undefined && node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === "P" && (node as Element).attributes.length === 0;
}

/**
 * Extract the single `<p>` element from sanitized block nodes (ignoring any
 * trailing whitespace text node emitted by `marked`'s `<p>...</p>\n`).
 */
function singleParagraphNode(nodes: readonly ChildNode[]): HTMLParagraphElement | undefined {
  let found: HTMLParagraphElement | undefined;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (node.nodeType === Node.TEXT_NODE && (node as Text).data.trim() === "") continue;
    if (found !== undefined || !isParagraphElement(node)) return undefined;
    found = node;
  }
  return found;
}

/**
 * Reconcile `target`'s children against `next`'s children in place, keeping any
 * identical leading elements and mutating leading Text nodes without replacing
 * `target` itself.
 */
function reconcileParagraphChildren(target: HTMLParagraphElement, next: HTMLParagraphElement): void {
  const doc = target.ownerDocument;
  const nextChildren = [...next.childNodes];
  let i = 0;
  while (i < target.childNodes.length && i < nextChildren.length) {
    const oldChild = target.childNodes[i]!;
    const newChild = nextChildren[i]!;
    if (oldChild.nodeType === Node.TEXT_NODE && newChild.nodeType === Node.TEXT_NODE) {
      if ((oldChild as Text).data !== (newChild as Text).data) {
        (oldChild as Text).data = (newChild as Text).data;
      }
      i += 1;
      continue;
    }
    if (oldChild.isEqualNode(newChild)) {
      i += 1;
      continue;
    }
    break;
  }
  while (target.childNodes.length > i) {
    target.lastChild!.remove();
  }
  for (let j = i; j < nextChildren.length; j += 1) {
    const child = nextChildren[j]!;
    target.append(child.ownerDocument === doc ? child : doc.adoptNode(child));
  }
}

/** Whether two elements are the same tag with the same attributes, whatever is in them. */
function sameShell(a: Element, b: Element): boolean {
  return a.cloneNode(false).isEqualNode(b.cloneNode(false));
}

/**
 * Turn `target` into `next` by changing only what comes after their common start: a list or table
 * that grows by a word keeps every row above it, so the browser doesn't lay all of them out again.
 */
function growInto(target: Element, next: Element): void {
  let old = target.firstChild;
  let fresh = next.firstChild;
  while (old !== null && fresh !== null) {
    if (!old.isEqualNode(fresh)) {
      if (old instanceof Text && fresh instanceof Text) old.data = fresh.data;
      else if (old instanceof Element && fresh instanceof Element && sameShell(old, fresh)) growInto(old, fresh);
      else break;
    }
    old = old.nextSibling;
    fresh = fresh.nextSibling;
  }
  while (old !== null) {
    const gone: ChildNode = old;
    old = old.nextSibling;
    gone.remove();
  }
  while (fresh !== null) {
    const added: ChildNode = fresh;
    fresh = fresh.nextSibling;
    target.append(added);
  }
}

/** Grow the nodes of a block already on screen into `next`. False, with nothing changed, when they aren't alike. */
function growBlock(shown: readonly ChildNode[], next: readonly ChildNode[]): boolean {
  if (shown.length !== next.length) return false;
  const alike = shown.every((node, i) => {
    const other = next[i]!;
    return node instanceof Element && other instanceof Element ? sameShell(node, other) : node.isEqualNode(other);
  });
  if (!alike) return false;
  shown.forEach((node, i) => {
    if (node instanceof Element) growInto(node, next[i] as Element);
  });
  return true;
}

/**
 * If `html` is a plain `<p>...</p>` with zero nested tags or HTML entities,
 * return its pure text content so we can create or mutate a single `Text` node
 * in place without invoking an HTML parser or DOMPurify (mathematically XSS-safe
 * because `Text.data` cannot create elements or attributes).
 */
function plainParagraphText(html: string): string | undefined {
  const inner = paragraphInnerHtml(html);
  if (inner === undefined) return undefined;
  if (inner.includes("<") || inner.includes(">") || inner.includes("&")) return undefined;
  return inner;
}

const CODE_BLOCK_OPEN = '<div class="code-block">';
const CODE_BODY_MARKER = '<pre><code class="hljs">';
const CODE_BLOCK_CLOSE = "</code></pre></div>";
const SAFE_HLJS_SPAN = /^<(?:\/span|span class="hljs-[a-zA-Z0-9 _-]+")>$/;

function isSafeHljsFragment(html: string): boolean {
  let pos = 0;
  const len = html.length;
  while (pos < len) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) return true;
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) return false;
    if (!SAFE_HLJS_SPAN.test(html.slice(lt, gt + 1))) return false;
    pos = gt + 1;
  }
  return true;
}

/**
 * Convert a highlight.js code fragment into DOM nodes. When every `<` in the
 * fragment strictly matches `<span class="hljs-...">` or `</span>` (pure
 * syntax-highlighted code with no other tags or attributes), parse directly
 * via `<template>` instead of running DOMPurify's full document sanitizer;
 * anything unexpected falls back to DOMPurify.
 */
function hljsToNodes(html: string): ChildNode[] {
  if (html === "") return [];
  if (!isSafeHljsFragment(html)) return sanitizeToNodes(html, false);
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return [...tpl.content.childNodes];
}

function parseCodeBlockHtml(html: string): { prefix: string; body: string } | undefined {
  if (!html.startsWith(CODE_BLOCK_OPEN) || !html.endsWith(CODE_BLOCK_CLOSE)) return undefined;
  const markerAt = html.indexOf(CODE_BODY_MARKER);
  if (markerAt < 0) return undefined;
  const bodyStart = markerAt + CODE_BODY_MARKER.length;
  const bodyEnd = html.length - CODE_BLOCK_CLOSE.length;
  if (bodyEnd < bodyStart) return undefined;
  return { prefix: html.slice(0, bodyStart), body: html.slice(bodyStart, bodyEnd) };
}

/**
 * Find the byte offset right after the last `\n` where `<span>` nesting depth
 * is 0, so frozen lines of a streaming code block can be appended to the DOM
 * incrementally without ever splitting an open syntax-highlight `<span>`.
 */
function findBalancedNewlineSplit(html: string): number {
  let depth = 0;
  let lastSafe = 0;
  let pos = 0;
  const len = html.length;
  while (pos < len) {
    const lt = html.indexOf("<", pos);
    const segEnd = lt < 0 ? len : lt;
    if (depth === 0) {
      const nl = html.lastIndexOf("\n", segEnd - 1);
      if (nl >= pos) lastSafe = nl + 1;
    }
    if (lt < 0) break;
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break;
    if (html.startsWith("<span", lt)) depth += 1;
    else if (html.startsWith("</span", lt) && depth > 0) depth -= 1;
    pos = gt + 1;
  }
  return lastSafe;
}

interface StreamingCodeDom {
  prefix: string;
  codeEl: HTMLElement;
  frozenHtml: string;
  tailNodes: ChildNode[];
}

/** How much finished code goes into one box, in characters of HTML: a dozen lines or two. */
const CODE_BOX = 2_000;

/**
 * Add finished lines to a streaming code block, each run of them in a box of its own. Left as one long
 * run of text, the browser goes through all of it again for every word that arrives at its end.
 * The line breaks stay in the text, so what is read, found or copied from the block is the code itself.
 */
function appendCodeLines(codeEl: HTMLElement, html: string): void {
  for (let rest = html; rest !== ""; ) {
    const near = rest.length > CODE_BOX ? findBalancedNewlineSplit(rest.slice(0, CODE_BOX)) : 0;
    const lines = near > 0 ? rest.slice(0, near) : rest;
    rest = rest.slice(lines.length);
    let box = codeEl.querySelector<HTMLElement>(":scope > .code-lines:last-child");
    const held = Number(box?.dataset["size"] ?? 0);
    const fits = box !== null && held + lines.length <= CODE_BOX;
    if (box === null || !fits) {
      box = document.createElement("span");
      box.className = "code-lines";
      codeEl.append(box);
    }
    box.dataset["size"] = String((fits ? held : 0) + lines.length);
    box.append(...hljsToNodes(lines));
  }
}

interface RenderedBlock {
  html: string;
  nodes: ChildNode[];
  codeStream?: StreamingCodeDom | undefined;
  /** Single `Text` node inside a plain `<p>`, updated in-place on streaming tokens. */
  plainTextNode?: Text | undefined;
  /** Raw inner HTML of a single `<p>` block when eligible for in-place tail updates. */
  paragraphInner?: string | undefined;
  /** True when `paragraphInner` ends at inline tag depth 0 (safe to append plain text directly). */
  paragraphRootDepth?: boolean | undefined;
}

function codeBlockShell(prefix: string, old: RenderedBlock | undefined) {
  const shellNodes = sanitizeToNodes(prefix + CODE_BLOCK_CLOSE, true);
  const wrapper = shellNodes[0];
  if (!(wrapper instanceof Element)) return { shellNodes, codeEl: null };
  // Language detection can rebuild the header when a streamed fence settles.
  const previous = old?.nodes[0];
  if (previous instanceof Element && previous.querySelector(".code-wrap")?.ariaPressed === "true") {
    wrapper.querySelector(".code-wrap")?.setAttribute("aria-pressed", "true");
  }
  return { shellNodes, codeEl: wrapper.querySelector<HTMLElement>("code.hljs") };
}

/**
 * Rendered block by block: while a reply streams only the block that changed
 * is rebuilt, so a selection or a "Copied" mark in the settled text above it
 * survives the next token.
 */
export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const cache = useRef<BlockCache>({ html: new Map(), streaming });
  const rendered = useRef<RenderedBlock[]>([]);
  const openFile = useContext(OpenFileContext);
  const remote = useContext(RemoteChatContext) !== undefined;
  const [linkMenu, setLinkMenu] = useState<{ path: string; x: number; y: number; keyboard: boolean } | null>(null);
  const [viewing, setViewing] = useState<{ name: string; src: string } | null>(null);
  // A formula drawn as its source while KaTeX loaded: parse again once it's here.
  const [mathEpoch, setMathEpoch] = useState(0);
  const blocks = useMemo(() => markdownBlocks(text, streaming, cache.current), [text, streaming, mathEpoch]);
  const mathPending = !isMathReady() && blocks.some((html) => html.includes("math-pending"));
  useEffect(() => {
    if (!mathPending) return undefined;
    return onMathReady(() => {
      cache.current = { streaming: cache.current.streaming, html: new Map() };
      setMathEpoch((epoch) => epoch + 1);
    });
  }, [mathPending]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const previous = rendered.current;
    const count = blocks.length;
    for (let index = 0; index < count; index += 1) {
      const html = blocks[index]!;
      const old = previous[index];
      if (old !== undefined && old.html === html) continue;

      const isStreamingTail = streaming && index === count - 1;

      // Fast path for a plain text paragraph (no nested markup/entities): mutates
      // the single Text node in place on streaming tokens or creates `<p>` directly
      // without HTML parsing or DOMPurify.
      const plain = plainParagraphText(html);
      if (plain !== undefined) {
        if (old?.plainTextNode !== undefined) {
          old.plainTextNode.data = plain;
          old.html = html;
          old.paragraphInner = plain;
          old.paragraphRootDepth = true;
          continue;
        }
        const existingP = old !== undefined ? singleParagraphNode(old.nodes) : undefined;
        if (existingP !== undefined) {
          const textNode = document.createTextNode(plain);
          existingP.replaceChildren(textNode);
          old!.html = html;
          old!.plainTextNode = textNode;
          old!.paragraphInner = plain;
          old!.paragraphRootDepth = true;
          continue;
        }
        const p = document.createElement("p");
        const textNode = document.createTextNode(plain);
        p.append(textNode);
        const anchor = old?.nodes[0];
        if (anchor) anchor.before(p);
        else root.append(p);
        for (const node of old?.nodes ?? []) node.remove();
        previous[index] = {
          html,
          nodes: [p],
          plainTextNode: textNode,
          paragraphInner: plain,
          paragraphRootDepth: true,
        };
        continue;
      }

      // Fast path for a paragraph with inline markup (`<code>`, `<strong>`, etc.):
      // keeps the existing `<p>` element mounted so `.markdown > :last-child::after`
      // never restarts and `.markdown` doesn't restyle its subtree on every token.
      // When only plain text was appended at root depth, skips DOMPurify entirely.
      const existingParagraph = old !== undefined && old.paragraphInner !== undefined && !html.includes("viz-slot")
        ? singleParagraphNode(old.nodes)
        : undefined;
      if (existingParagraph !== undefined) {
        const nextInner = paragraphInnerHtml(html);
        if (nextInner !== undefined) {
          if (old!.paragraphRootDepth && nextInner.startsWith(old!.paragraphInner!)) {
            const tail = nextInner.slice(old!.paragraphInner!.length);
            if (!tail.includes("<") && !tail.includes(">") && !tail.includes("&")) {
              if (tail.length > 0) {
                const last = existingParagraph.lastChild;
                if (last !== null && last.nodeType === Node.TEXT_NODE) {
                  (last as Text).data += tail;
                } else {
                  existingParagraph.append(document.createTextNode(tail));
                }
              }
              old!.html = html;
              old!.paragraphInner = nextInner;
              old!.plainTextNode = undefined;
              continue;
            }
          }
          const nodes = sanitizeToNodes(html, !isStreamingTail);
          const nextParagraph = singleParagraphNode(nodes);
          if (nextParagraph !== undefined) {
            reconcileParagraphChildren(existingParagraph, nextParagraph);
            old!.html = html;
            old!.plainTextNode = undefined;
            old!.paragraphInner = nextInner;
            old!.paragraphRootDepth = endsAtRootInlineDepth(nextInner);
            continue;
          }
        }
      }

      // Fast path for a streaming code block (and its final settling frame): append
      // only newly completed balanced lines and replace only the trailing partial line
      // inside `<code class="hljs">`, avoiding O(L^2) DOMPurify and DOM replacement.
      if (old?.codeStream !== undefined) {
        const parts = parseCodeBlockHtml(html);
        const cs = old.codeStream;
        if (parts !== undefined && parts.prefix === cs.prefix && parts.body.startsWith(cs.frozenHtml)) {
          const suffix = parts.body.slice(cs.frozenHtml.length);
          for (const node of cs.tailNodes) node.remove();
          const splitAt = findBalancedNewlineSplit(suffix);
          if (splitAt > 0) {
            const newlyFrozen = suffix.slice(0, splitAt);
            appendCodeLines(cs.codeEl, newlyFrozen);
            cs.frozenHtml += newlyFrozen;
            const rem = suffix.slice(splitAt);
            const remNodes = hljsToNodes(rem);
            if (remNodes.length > 0) cs.codeEl.append(...remNodes);
            cs.tailNodes = remNodes;
          } else {
            const remNodes = hljsToNodes(suffix);
            if (remNodes.length > 0) cs.codeEl.append(...remNodes);
            cs.tailNodes = remNodes;
          }
          old.html = html;
          if (!isStreamingTail) old.codeStream = undefined;
          continue;
        }
      }

      if (isStreamingTail) {
        const parts = parseCodeBlockHtml(html);
        if (parts !== undefined) {
          const { shellNodes, codeEl } = codeBlockShell(parts.prefix, old);
          if (codeEl !== null) {
            const splitAt = findBalancedNewlineSplit(parts.body);
            const frozenHtml = splitAt > 0 ? parts.body.slice(0, splitAt) : "";
            const rem = splitAt > 0 ? parts.body.slice(splitAt) : parts.body;
            appendCodeLines(codeEl, frozenHtml);
            const tailNodes = hljsToNodes(rem);
            if (tailNodes.length > 0) codeEl.append(...tailNodes);
            const anchor = old?.nodes[0];
            if (anchor) anchor.before(...shellNodes);
            else root.append(...shellNodes);
            for (const node of old?.nodes ?? []) node.remove();
            previous[index] = {
              html,
              nodes: shellNodes,
              codeStream: { prefix: parts.prefix, codeEl, frozenHtml, tailNodes },
            };
            continue;
          }
        }
      }

      // Fast path for a settled code block: reuse cached sanitized header shell +
      // strictly-verified hljs body without running DOMPurify over thousands of spans.
      const codeParts = parseCodeBlockHtml(html);
      if (codeParts !== undefined && isSafeHljsFragment(codeParts.body)) {
        const { shellNodes, codeEl } = codeBlockShell(codeParts.prefix, old);
        if (codeEl !== null) {
          if (codeParts.body !== "") {
            const bodyNodes = hljsToNodes(codeParts.body);
            if (bodyNodes.length > 0) codeEl.append(...bodyNodes);
          }
          const anchor = old?.nodes[0];
          if (anchor) anchor.before(...shellNodes);
          else root.append(...shellNodes);
          for (const node of old?.nodes ?? []) node.remove();
          previous[index] = { html, nodes: shellNodes };
          continue;
        }
      }

      const nodes = sanitizeToNodes(html, !isStreamingTail);
      const hasViz = html.includes("viz-slot");
      if (hasViz) {
        for (const node of nodes) if (node instanceof Element) mountVizSlots(node, openFile !== undefined && !remote);
      }
      // The same block a few words on keeps what it already shows.
      const grown = streaming && !hasViz && old !== undefined && !old.html.includes("viz-slot") && growBlock(old.nodes, nodes);
      const shown = grown ? old.nodes : nodes;
      if (!grown) {
        const anchor = old?.nodes[0];
        if (anchor) anchor.before(...nodes);
        else root.append(...nodes);
        for (const node of old?.nodes ?? []) node.remove();
      }
      const paragraphInner = !hasViz && singleParagraphNode(shown) !== undefined
        ? paragraphInnerHtml(html)
        : undefined;
      previous[index] = {
        html,
        nodes: shown,
        ...(paragraphInner !== undefined
          ? { paragraphInner, paragraphRootDepth: endsAtRootInlineDepth(paragraphInner) }
          : {}),
      };
    }
    if (previous.length > count) {
      for (let i = count; i < previous.length; i += 1) {
        for (const node of previous[i]!.nodes) node.remove();
      }
      previous.length = count;
    }
  }, [blocks, streaming]);

  const click = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const link = target.closest("a");
    if (link) {
      // Web links leave through the main process, which opens them in the browser.
      const file = link.dataset["file"];
      if (file === undefined && !link.getAttribute("href")?.startsWith("#")) return;
      event.preventDefault();
      if (file !== undefined) openFile?.(file);
      return;
    }
    if (toggleCodeWrap(target)) return;
    if (target instanceof HTMLImageElement && target.closest("a") === null) {
      setViewing({ name: target.alt || "Image", src: target.currentSrc || target.src });
      return;
    }
    const button = target.closest<HTMLButtonElement>(".code-copy");
    const code = button?.closest(".code-block")?.querySelector("pre")?.textContent;
    if (!button || code === undefined || code === null) return;
    const label = button.querySelector("span");
    void copyToClipboard(code).then((copied) => {
      if (!copied) return;
      if (label) label.textContent = "Copied";
      button.dataset["copied"] = "true";
      setTimeout(() => {
        if (label) label.textContent = "Copy";
        delete button.dataset["copied"];
      }, 1400);
    });
  };
  const contextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[data-file]");
    const path = link?.dataset["file"];
    if (!openFile || !link || path === undefined) return;
    event.preventDefault();
    // From the keyboard there's no pointer: open at the link instead.
    const box = link.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    setLinkMenu({ path, x: keyboard ? box.left : event.clientX, y: keyboard ? box.bottom : event.clientY, keyboard });
  };
  // Where files can't be opened, a file link is just its text.
  return (
    <>
      <div
        className="markdown"
        data-files={openFile ? undefined : "off"}
        ref={ref}
        onClick={click}
        onContextMenu={contextMenu}
        onCopy={copyMath}
      />
      {viewing !== null && <ImageViewer {...viewing} onClose={() => setViewing(null)} />}
      {linkMenu !== null &&
        openFile &&
        createPortal(
          <ContextMenu
            items={fileLinkMenu(openFile, linkMenu.path, remote)}
            keyboard={linkMenu.keyboard}
            x={linkMenu.x}
            y={linkMenu.y}
            onClose={() => setLinkMenu(null)}
          />,
          document.body,
        )}
    </>
  );
});

/**
 * Codex's visualization references (see markdown.ts) become their frames;
 * where the chat's files aren't on this machine, a note that there was one.
 */
function mountVizSlots(root: Element, local: boolean): void {
  for (const slot of root.querySelectorAll<HTMLElement>(".viz-slot")) {
    const src = slot.dataset["vizSrc"];
    if (src === undefined) continue;
    const title = slot.dataset["vizTitle"] ?? "Visualization";
    if (local) {
      slot.replaceWith(vizFrameElement(src, title, slot.dataset["vizWide"] === "true"));
    } else {
      slot.textContent = `[${title}: shown on the computer the chat runs on]`;
      slot.className = "viz-elsewhere";
    }
  }
}

/** The formula an end of a selection sits in, if any. */
function mathAround(node: Node): Element | null | undefined {
  return (node instanceof Element ? node : node.parentElement)?.closest(".math");
}

/**
 * A selection with formulas in it copies their TeX, whole and between
 * dollars, rather than the pieces KaTeX sets them from.
 */
function copyMath(event: ClipboardEvent<HTMLDivElement>) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0).cloneRange();
  const start = mathAround(range.startContainer);
  const end = mathAround(range.endContainer);
  if (start) range.setStartBefore(start);
  if (end) range.setEndAfter(end);
  const fragment = range.cloneContents();
  const formulas = fragment.querySelectorAll<HTMLElement>(".math");
  if (formulas.length === 0) return;
  for (const formula of formulas) {
    const tex = formula.dataset["tex"] ?? "";
    formula.replaceWith(formula.classList.contains("math-display") ? `$$${tex}$$` : `$${tex}$`);
  }
  // Laid out off screen, so innerText keeps the paragraph breaks.
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;left:-99999px;top:0;white-space:pre-wrap";
  holder.append(fragment);
  document.body.append(holder);
  const text = holder.innerText.replace(/\n{3,}/g, "\n\n");
  holder.remove();
  event.preventDefault();
  event.clipboardData.setData("text/plain", text);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    return copied;
  }
}

const NO_IMAGES: readonly BoardImage[] = [];
const NO_VISUALIZATIONS: readonly ShownViz[] = [];

export const Message = memo(function Message({
  id,
  role,
  text,
  attachments = [],
  references = [],
  streaming = false,
  showActions = true,
  onReference,
  onRetry,
  onEdit,
  editRunning,
  onRewind,
  onFork,
  summary,
  onSummary,
  findId,
  steered = false,
  from,
  images = NO_IMAGES,
  visualizations = NO_VISUALIZATIONS,
}: {
  /** The timeline row's id: a row moving between parents mounts again without replaying its entrance. */
  id?: string;
  /** The row's id for find in chat, which marks the text it searches. */
  findId?: string;
  role: "user" | "assistant";
  text: string;
  attachments?: readonly Attachment[];
  /** User messages: replies the prompt quoted, and chats it referred to. */
  references?: readonly Reference[];
  streaming?: boolean;
  /** False for mid-turn narration between tool batches — only a turn's final reply gets the bar. */
  showActions?: boolean;
  onReference: (text: string, from?: Element) => void;
  onRetry?: () => void;
  onEdit?: (text: string) => void | Promise<void>;
  editRunning?: boolean;
  /** User messages: put the files back as they were before this message ran. */
  onRewind?: () => void;
  /** Assistant replies: branch a new chat from here. */
  onFork?: () => void;
  /** Assistant replies: the TL;DR asked for, kept on the timeline. */
  summary?: ReplySummary;
  /** Assistant replies: keep a new summary (or drop it, with undefined). Without it there's no TL;DR. */
  onSummary?: (summary: ReplySummary | undefined) => void;
  /** User messages: sent into the running turn rather than after it. */
  steered?: boolean;
  /** User messages: sent by another thread or by Klein, not typed by the user. */
  from?: MessageOrigin;
  /** A turn's final reply: the images its work looked at, on a board under the text. */
  images?: readonly BoardImage[];
  /** A turn's final reply: the visualizations its work showed, under the text. */
  visualizations?: readonly ShownViz[];
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const editHint = useId();
  const restoreEditFocus = useRef(false);
  const cancelEdit = () => {
    restoreEditFocus.current = true;
    setEdit(null);
  };
  useLayoutEffect(() => {
    if (!restoreEditFocus.current) return;
    restoreEditFocus.current = false;
    editTrigger.current?.focus();
  }, [edit]);
  const [sendingEdit, setSendingEdit] = useState(false);
  const { request: summaryRequest, summarize, dismiss: dismissSummary } = useReplySummary(text, onSummary);
  const summarizable = role === "assistant" && onSummary !== undefined && text.length >= SUMMARY_MIN_CHARS;
  const summaryShown = !streaming && (summary !== undefined || summaryRequest.state !== "idle");
  const shown = useShown(id);
  // Mentions show in the text itself; a chat whose name was edited out of it still shows above.
  const plain = useMemo(() => plainPrompt(text, references), [text, references]);
  const quoted = useMemo(() => {
    const inText = new Set<Reference>(mentionsIn(text, references.filter(isInlineReference)));
    return references.filter((reference) => !isMention(reference) && !inText.has(reference));
  }, [references, text]);

  return (
    <div
      className="message-row"
      role="article"
      aria-label={role === "assistant" ? "Assistant reply" : from !== undefined ? "Thread message" : "Your message"}
      aria-busy={streaming || sendingEdit}
      data-role={role}
      data-actions={showActions ? "true" : "false"}
      {...(shown ? { "data-shown": "true" } : {})}
      {...(role === "user" && from !== undefined ? { "data-from": from.report === true ? "report" : "thread" } : {})}
    >
      {role === "user" && from?.report === true ? (
        // Klein saying how threads went: a quiet line (one per thread) on the
        // left, which opens the thread when there is one.
        <MessageReport chatId={from.chatId} findId={findId} text={text} />
      ) : role === "user" && from !== undefined ? (
        // Another agent's words, not the user's: said who from, on the left,
        // as the note it is.
        <>
          <MessageOriginLabel from={from} steered={steered} />
          {text && (
            <Folded className="msg-from" findId={findId} lines={12}>
              <Markdown text={text} />
            </Folded>
          )}
        </>
      ) : role === "user" ? (
        <>
          {steered && (
            <div className="message-steered">
              <CornerDownRight size={12} />
              <span>Steered while working</span>
            </div>
          )}
          {quoted.length > 0 && (
            <div className="message-quotes">
              {quoted.map((reference, index) => {
                if (isThreadReference(reference)) {
                  return (
                    <ItemButton
                      kind="inline"
                      className="message-quote message-thread"
                      key={index}
                      onClick={() => threadSource()?.open(reference.thread)}
                      title={`Open “${reference.title}”`}
                    >
                      <MessagesSquare size={12} />
                      <span>{reference.title}</span>
                    </ItemButton>
                  );
                }
                const quoted = referenceText(reference);
                const note = referenceNote(reference);
                return (
                  <div className="message-quote" key={index} title={quoted}>
                    <Reply size={12} />
                    <span>{quoted.replace(/\s+/g, " ")}</span>
                    {note !== undefined && <span className="message-quote-note" title={note}>{note}</span>}
                  </div>
                );
              })}
            </div>
          )}
          {attachments.length > 0 && <MessageAttachments attachments={attachments} />}
          {edit !== null && onEdit ? (
            <form className="message-editor" onSubmit={(event) => {
              event.preventDefault();
              if (!edit.trim() || sendingEdit) return;
              setSendingEdit(true);
              void Promise.resolve(onEdit(edit.trim())).finally(() => setSendingEdit(false));
            }}>
              <TextArea
                inline
                autoFocus
                aria-label="Edit message"
                aria-describedby={editHint}
                value={edit}
                disabled={sendingEdit}
                onChange={(event) => setEdit(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  event.stopPropagation();
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancelEdit();
                  }
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div>
                <small id={editHint}>{editRunning && "Sending stops the current run. "}Original chat stays in history.</small>
                <Button disabled={sendingEdit} onClick={cancelEdit}>Cancel</Button>
                <Button variant="primary" type="submit" disabled={sendingEdit || !edit.trim()}>Send</Button>
              </div>
            </form>
          ) : text && (
            <Folded className="msg-user" findId={findId} lines={12}>
              <MentionedText references={references} text={text} />
            </Folded>
          )}
        </>
      ) : (
        <div className={`msg-assistant${streaming ? " streaming" : ""}`} data-find={findId}>
          <Markdown streaming={streaming} text={text} />
        </div>
      )}
      {role === "assistant" && !streaming && visualizations.length > 0 && <VizBoard visualizations={visualizations} />}
      {role === "assistant" && !streaming && images.length > 0 && <ImageBoard images={images} />}
      {summaryShown && (
        <SummaryCard request={summaryRequest} summary={summary} onDismiss={dismissSummary} onRegenerate={summarize} />
      )}
      {edit === null && !streaming && showActions && (text || onEdit !== undefined || onRetry !== undefined || onRewind !== undefined) && (
        <div className="message-actions" role="group" aria-label="Message actions">
          {text && (
            <CopyButton size="sm" label="Copy message" text={plain} write={copyToClipboard} />
          )}
          {text && (
            <IconButton
              size="sm"
              aria-label="Reply to message"
              onClick={(event) => onReference(plain, event.currentTarget)}
              title="Reply"
            >
              <Reply size={12} />
            </IconButton>
          )}
          {onRetry !== undefined && (
            <IconButton
              size="sm"
              aria-label="Retry message"
              onClick={() => onRetry()}
              title="Retry"
            >
              <RotateCcw size={12} />
            </IconButton>
          )}
          {onEdit !== undefined && (
            <IconButton
              size="sm"
              aria-label="Edit message"
              ref={editTrigger}
              onClick={() => setEdit(text)}
              title="Edit message"
            >
              <Pencil size={12} />
            </IconButton>
          )}
          {onRewind !== undefined && (
            <IconButton
              size="sm"
              aria-label="Restore files to before this message"
              onClick={onRewind}
              title="Restore files to before this message"
            >
              <Undo2 size={12} />
            </IconButton>
          )}
          {onFork !== undefined && (
            <IconButton
              size="sm"
              aria-label="Fork from here"
              onClick={onFork}
              title="Fork — a new chat that continues from here"
            >
              <GitBranch size={12} />
            </IconButton>
          )}
          {/* Words, not an icon: no glyph says "summarize" as plainly. Gone
              while its card is showing, which has its own redo. */}
          {summarizable && !summaryShown && (
            <Button
              size="sm"
              variant="ghost"
              aria-label="Summarize this reply"
              onClick={summarize}
              title="TL;DR — the text model sums the reply up"
            >
              TL;DR
            </Button>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Text that folds to its first few lines once it runs long (a pasted log),
 * with a toggle to read the rest.
 */
export function Folded({
  className,
  lines,
  findId,
  children,
}: {
  className: string;
  lines: number;
  /** The text's segment for find in chat; a match in the folded part unfolds it. */
  findId?: string | undefined;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useReveal(findId !== undefined ? revealId.fold(findId) : undefined, () => setExpanded(true));

  // Only a folded box can tell whether it hides anything.
  useLayoutEffect(() => {
    const body = ref.current;
    if (!body || expanded) return;
    const measure = () => {
      if (!inHiddenPane(body)) setOverflows(body.scrollHeight > body.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [children, expanded]);

  return (
    <div className={className}>
      <div
        className="folded"
        data-find={findId}
        data-folded={expanded ? "false" : overflows ? "true" : "measuring"}
        ref={ref}
        onFocusCapture={() => {
          // Links and document buttons can be reached even below a line clamp.
          if (overflows && !expanded) setExpanded(true);
        }}
        style={{ "--folded-lines": lines } as CSSProperties}
      >
        {children}
      </div>
      {(overflows || expanded) && (
        <Button size="sm" variant="link" aria-expanded={expanded} className="fold-toggle" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : "Show more"}
        </Button>
      )}
    </div>
  );
}

/** Klein's word that threads finished, a line each; the thread opens from it when there's one. */
function MessageReport({ chatId, findId, text }: { chatId: string | undefined; findId: string | undefined; text: string }) {
  const body = (
    <>
      <CornerDownLeft size={12} />
      <span className="message-report-text" data-find={findId}>
        {text}
      </span>
    </>
  );
  return chatId !== undefined ? (
    <ItemButton kind="inline" className="message-report" onClick={() => threadSource()?.open(chatId)} title="Open the thread">
      {body}
    </ItemButton>
  ) : (
    <div className="message-report">{body}</div>
  );
}

/** Who sent a message the user didn't type; the thread opens from it. */
function MessageOriginLabel({ from, steered = false }: { from: MessageOrigin; steered?: boolean }) {
  const chatId = from.chatId;
  return (
    <div className="message-origin">
      {steered ? <CornerDownRight size={12} /> : <MessagesSquare size={12} />}
      <span>{steered ? "Steered from" : "From"}</span>
      {chatId !== undefined ? (
        <ItemButton kind="inline" className="message-origin-thread" onClick={() => threadSource()?.open(chatId)} title={`Open “${from.title}”`}>
          {from.title}
        </ItemButton>
      ) : (
        <span className="message-origin-thread">{from.title}</span>
      )}
    </div>
  );
}

function MessageAttachments({ attachments }: { attachments: readonly Attachment[] }) {
  // An image whose file is gone (its chat was deleted, say) shows as a file chip.
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  const unavailable = (attachment: Attachment) =>
    attachment.kind === "image" && (missing.has(attachment.id) || !attachment.previewUrl);
  const images = attachments.filter((attachment) => attachment.kind === "image" && !unavailable(attachment));
  const files = attachments.filter((attachment) => attachment.kind === "file" || unavailable(attachment));
  const [viewing, setViewing] = useState<{ attachment: Attachment; from: HTMLElement } | null>(null);
  return (
    <div className="message-attachments">
      {images.length > 0 && (
        <div className="message-image-grid" data-count={Math.min(images.length, 4)}>
          {images.map((attachment) => (
            <ItemButton
              kind="tile"
              aria-label={`Open ${attachment.name}`}
              className="message-image-button"
              key={attachment.id}
              onClick={(event) => setViewing({ attachment, from: event.currentTarget })}
              title={attachment.name}
            >
              <img
                alt={attachment.name}
                className="message-image"
                loading="lazy"
                onError={() => setMissing((current) => new Set(current).add(attachment.id))}
                src={attachment.previewUrl}
              />
            </ItemButton>
          ))}
        </div>
      )}
      {viewing !== null && (
        <ImageViewer
          name={viewing.attachment.name}
          src={viewing.attachment.previewUrl}
          onClose={() => {
            viewing.from.focus();
            setViewing(null);
          }}
        />
      )}
      {files.map((attachment) =>
        isPdfPath(attachment.name) && attachment.path ? (
          // A PDF opens in the document pane, beside the chat.
          <ItemButton
            kind="inline"
            className="message-file"
            data-document="true"
            key={attachment.id}
            onClick={() => openDocument({ path: attachment.path })}
            title={`Open ${attachment.name} beside the chat`}
          >
            <FileText size={16} />
            <span>{attachment.name}</span>
            <small>{formatAttachmentBytes(attachment.size)}</small>
          </ItemButton>
        ) : (
        <div className="message-file" key={attachment.id} title={attachment.name}>
          {unavailable(attachment)
            ? <ImageOff size={16} />
            : <FileText size={16} />}
          <span>{attachment.name}</span>
          <small>{unavailable(attachment) ? "Unavailable" : formatAttachmentBytes(attachment.size)}</small>
        </div>
        ),
      )}
    </div>
  );
}

/**
 * A sent prompt's text, with what it mentions as chips. A chat, a computer
 * and a file open from theirs; the `@path` of a PDF is a link that opens it
 * beside the chat, picked from the menu or not.
 */
function MentionedText({ text, references }: { text: string; references: readonly Reference[] }) {
  const openFile = useContext(OpenFileContext);
  const remote = useContext(RemoteChatContext) !== undefined;
  const local = openFile !== undefined && !remote;
  const chips = useMemo(() => findMentions(text, references.filter(isInlineReference)), [text, references]);
  const mentions = useMemo(
    () => [
      ...(local ? pdfMentions(text).filter((pdf) => !chips.some((chip) => pdf.start >= chip.start && pdf.start < chip.end)) : []),
      ...chips,
    ].sort((a, b) => a.start - b.start),
    [text, local, chips],
  );
  if (mentions.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const mention of mentions) {
    parts.push(text.slice(at, mention.start));
    if ("reference" in mention) {
      const { reference } = mention;
      if (isPassage(reference)) {
        // The passage is cut short, with all of it on hover; what the user said about it is part of the message.
        parts.push(
          <span className="mention mention-passage" key={mention.start} title={reference.text}>
            <span className="mention-at">“</span>{shortPassage(reference.text)}<span className="mention-at">”</span>
          </span>,
          reference.note !== undefined ? ` ${reference.note}` : "",
        );
        at = mention.end;
        continue;
      }
      const chip = <MentionChip reference={reference} text={text.slice(mention.start, mention.end)} />;
      const open = !("mention" in reference)
        ? () => threadSource()?.open(reference.thread)
        : reference.mention === "machine"
          ? () => showMachines()
          : reference.mention === "file" && openFile !== undefined
            ? local && isPdfPath(reference.path) ? () => openDocument({ path: reference.path }) : () => openFile(reference.path)
            : undefined;
      parts.push(open === undefined ? (
        <span key={mention.start} title={mentionTitle(reference)}>{chip}</span>
      ) : (
        <ItemButton kind="inline" className="mention-open" key={mention.start} onClick={open} title={mentionTitle(reference)}>
          {chip}
        </ItemButton>
      ));
      at = mention.end;
      continue;
    }
    parts.push(
      <ItemButton
        kind="inline"
        className="message-mention"
        key={mention.start}
        onClick={() => openDocument({ path: mention.path })}
        title={`Open ${mention.path} beside the chat`}
      >
        {text.slice(mention.start, mention.end)}
      </ItemButton>,
    );
    at = mention.end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = Math.round(bytes / 1024);
  if (kb < 1024) return `${kb} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

/**
 * Live while the model thinks. Inside a turn's work (`kept`) it then settles
 * into a quiet "Thought" row that still opens onto the text; anywhere else
 * it fades and collapses out once the stream settles, unless the user has
 * it open. Reasoning with no text never stays.
 */
export const Reasoning = memo(function Reasoning({
  item,
  kept = false,
}: {
  item: Extract<TimelineItem, { kind: "reasoning" }>;
  kept?: boolean;
}) {
  const stays = kept && item.text !== "";
  const shown = useShown(item.id);
  const [exited, setExited] = useState(!item.streaming && !stays);
  const [open, setOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  useReveal(stays ? revealId.thought(item.id) : undefined, () => setOpen(true));

  useEffect(() => {
    if (item.streaming || stays || open) {
      setExited(false);
      return;
    }
    const timer = setTimeout(() => setExited(true), 420);
    return () => clearTimeout(timer);
  }, [item.streaming, stays, open]);

  // Follow the newest thought while peeking, unless the user scrolled up.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !open || !item.streaming) return;
    if (body.scrollHeight - body.scrollTop - body.clientHeight < 24) {
      body.scrollTop = body.scrollHeight;
    }
  }, [item.text, open, item.streaming]);

  if (exited) return null;

  const settled = !item.streaming && (stays || open);
  // Open, the body says it all; the gist would only repeat its first line.
  const headline = settled && !open ? thoughtHeadline(item.text) : "";
  return (
    <div
      className="thinking"
      data-live={item.streaming ? "true" : settled ? "settled" : "false"}
      {...(shown ? { "data-shown": "true" } : {})}
    >
      <div className="thinking-clip">
        <ItemButton
          kind="disclosure"
          aria-expanded={open}
          className="thinking-head"
          onClick={() => setOpen((value) => !value)}
        >
          <Brain className="thinking-icon" size={14} />
          <span className={settled ? undefined : "shimmer-text"}>{settled ? "Thought" : "Thinking…"}</span>
          {headline !== "" && (
            <span className="thinking-detail" title={headline}>
              {headline}
            </span>
          )}
          {settled && (
            <ChevronRight className="work-entry-caret" data-open={open ? "true" : "false"} size={12} />
          )}
        </ItemButton>
        <Collapse open={open && item.text !== ""}>
          <div className="thinking-body" data-find={item.id} ref={bodyRef}>
            {/* Summaries are Markdown: each section opens with a bold heading. */}
            <Markdown text={item.text} />
          </div>
        </Collapse>
      </div>
    </div>
  );
});

/**
 * "42s", "7m 6s", "1h 5m". Rounds down like the live counter does, so a
 * finished turn reads the second it stopped on rather than one past it.
 */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes > 0 ? `${hours}h ${restMinutes}m` : `${hours}h`;
}

const TOOL_ICONS: Record<ToolKind, typeof Terminal> = {
  shell: Terminal,
  file_read: FileText,
  file_edit: FilePen,
  search: Search,
  web: Globe,
  mcp: Blocks,
  task: Bot,
  other: Wrench,
};

/** Long output shows its start and its end; the middle opens on request. */
const OUTPUT_HEAD = 1_500;
const OUTPUT_TAIL = 2_500;

/** Expanded body of a tool row: only computed and mounted once the row opens. */
const WorkEntryBody = memo(function WorkEntryBody({
  item,
  base,
  command,
  plan,
  said,
  full,
  onShowAll,
}: {
  item: ToolItem;
  base: PathBase;
  command: string;
  plan: string | undefined;
  said: string;
  full: boolean;
  onShowAll: () => void;
}) {
  const failed = item.status === "error";
  const diffs = useMemo(
    () => (item.toolKind === "file_edit" ? editDiffs(item.input) : undefined),
    [item.toolKind, item.input],
  );
  const body = useMemo(
    () => said || (command !== "" || plan !== undefined || diffs !== undefined ? "" : extraInput(item)),
    [said, command, plan, diffs, item],
  );
  // An applied edit's diff says it all; a failed one's error says why it isn't.
  const output = diffs === undefined || (failed && body !== "");
  const clipped = useMemo(
    () => (full ? undefined : splitMiddle(body, OUTPUT_HEAD, OUTPUT_TAIL)),
    [full, body],
  );

  // What matters in long or failed output is at the end: open there.
  const endFirst = useRef(false);
  endFirst.current = clipped !== undefined || failed;
  const outputRef = useCallback((element: HTMLDivElement | null) => {
    if (element !== null && endFirst.current) element.scrollTop = element.scrollHeight;
  }, []);

  if (plan !== undefined) {
    return (
      <div className="tool-detail tool-plan" data-find={`${item.id}:plan`}>
        <Markdown text={plan} />
      </div>
    );
  }
  return (
    <>
      {output && (
        <div className="tool-detail" data-status={item.status} ref={outputRef}>
          {command !== "" && (
            <div className="tool-command" data-find={`${item.id}:command`}>
              {command}
            </div>
          )}
          {body !== "" && (
            <div className="tool-output" data-find={`${item.id}:output`}>
              {clipped === undefined ? (
                body
              ) : (
                <>
                  {clipped.head}
                  <Button size="sm" variant="link" className="tool-output-more" onClick={onShowAll}>
                    {clipped.hiddenLines === 1 ? "1 line" : `${clipped.hiddenLines} lines`} hidden · Show all
                  </Button>
                  <span data-find-at={body.length - clipped.tail.length}>{clipped.tail}</span>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {diffs !== undefined && (
        <div className="tool-diff" data-status={item.status}>
          {diffs.map((diff, index) => (
            <div className="tool-diff-part" key={index}>
              {diffs.length > 1 && diff.path !== undefined && (
                <div className="tool-diff-file" data-find={`${item.id}:diff:${index}:path`} title={diff.path}>
                  {shortPath(diff.path, base)}
                </div>
              )}
              <DiffView findId={`${item.id}:diff:${index}`} numbered={diff.numbered} patch={diff.patch} />
            </div>
          ))}
        </div>
      )}
    </>
  );
});

/**
 * One tool call inside a workgroup: verb + detail, expandable to its output.
 * A shell call shows its whole command above the output, a file edit its
 * diff (under the error, when it failed); input shows only when it says more
 * than the row already does. A call with nothing more to show doesn't open.
 * `live` keeps a lone row that heads its group in motion between steps.
 * A saved call comes without its long texts; pointing at the row reads them.
 */
export const WorkEntry = memo(function WorkEntry({ item: row, live = false }: { item: ToolItem; live?: boolean }) {
  const [open, setOpen] = useState(false);
  const [near, setNear] = useState(false);
  const { item, ready } = useWhole(row, open || near);
  const [full, setFull] = useState(false);
  const running = item.status === "running";
  const moving = running || live;
  const failed = item.status === "error";
  const klein = kleinTool(item.name, item.title);
  const Icon = klein !== undefined ? MonoKleinMark : (TOOL_ICONS[item.toolKind] ?? Wrench);
  const base = useContext(PathBaseContext);
  // A patch over several files reads as a count, like a group of edits; the paths wait for hover.
  const files = changePaths(item);
  const detail = files.length > 1 ? pluralize(files.length, "file") : toolDetail(item, base);
  const hasDiffs = item.toolKind === "file_edit" && hasEditDiffs(item.input);
  const command = item.toolKind === "shell" ? toolCommand(item) : "";
  const plan = toolPlan(item);
  const image = useToolImage(item);
  const [viewing, setViewing] = useState<HTMLElement | null>(null);
  // The thumbnail is the output: Claude's "[image]" placeholder says less.
  const said = image !== null && item.output.trim() === "[image]" ? "" : item.output;
  const hasBody = plan !== undefined || hasDiffs || command !== "" || said !== "" || hasExtraInput(item);
  const expandable = hasBody || image !== null;
  const showAll = useCallback(() => setFull(true), []);

  // A match reaching into the output's hidden middle shows the whole output.
  useReveal(revealId.tool(item.id), (request) => {
    setOpen(true);
    if (request.segment === `${item.id}:output` && !full) {
      const body = said || (command !== "" || plan !== undefined || hasDiffs ? "" : extraInput(item));
      const clipped = splitMiddle(body, OUTPUT_HEAD, OUTPUT_TAIL);
      if (
        clipped !== undefined &&
        request.start < body.length - clipped.tail.length &&
        request.start + request.length > clipped.head.length
      ) {
        setFull(true);
      }
    }
  });

  return (
    <div className="work-entry" data-call={item.id} data-status={item.status}>
      <ItemButton
        kind="row"
        {...(expandable ? { "aria-expanded": open } : {})}
        className="work-entry-row"
        aria-description={failed ? "Failed" : running ? "Running" : item.status === "canceled" ? "Stopped" : undefined}
        disabled={!expandable}
        onClick={() => setOpen((value) => !value)}
        onFocus={() => setNear(true)}
        onPointerEnter={() => setNear(true)}
      >
        <Icon className="work-entry-icon" size={14} />
        <span className={`work-entry-action${moving ? " shimmer-text" : ""}`}>
          {entryAction(item)}
        </span>
        {detail !== "" && (
          <span
            className={`work-entry-detail${files.length > 1 || klein !== undefined ? " plain" : ""}`}
            data-find={`${item.id}:detail`}
            title={klein !== undefined ? `${klein.server} · ${klein.tool}` : files.length > 1 ? files.join("\n") : command || (base.cwd || base.home ? toolDetail(item) : detail)}
          >
            {detail}
          </span>
        )}
        {failed && <X className="work-entry-error" size={12} />}
        {expandable && (
          <ChevronRight className="work-entry-caret" data-open={open ? "true" : "false"} size={12} />
        )}
      </ItemButton>
      {image !== null && viewing !== null && (
        <ImageViewer
          name={detail}
          src={image.full}
          onClose={() => {
            viewing.focus();
            setViewing(null);
          }}
        />
      )}
      <Collapse open={open && expandable && ready}>
        <>
          {image !== null && (
            <ItemButton
              kind="tile"
              aria-label={`Open ${detail}`}
              className="work-entry-image"
              onClick={(event) => setViewing(event.currentTarget)}
              title={detail}
            >
              <img alt="" height={image.height} src={image.thumb} width={image.width} />
            </ItemButton>
          )}
          {hasBody && (
            <WorkEntryBody
              base={base}
              command={command}
              full={full}
              item={item}
              plan={plan}
              said={said}
              onShowAll={showAll}
            />
          )}
        </>
      </Collapse>
    </div>
  );
});

/** The image a finished read looked at, once loaded; null for anything else, or where files aren't reachable. */
function useToolImage(item: ToolItem): ToolImageView | null {
  const snapshot = useSnapshot(item.id, imageReadPath(item));
  return typeof snapshot === "object" ? snapshot : null;
}

/** A tool row's image snapshot: "missing" once it's clear there's none to show. */
function useSnapshot(rowId: string, path: string | undefined): ToolImageView | "loading" | "missing" {
  const load = useContext(ToolImageContext);
  const [snapshot, setSnapshot] = useState<ToolImageView | "loading" | "missing">(() =>
    load === undefined || path === undefined ? "missing" : "loading",
  );
  useEffect(() => {
    if (load === undefined || path === undefined) {
      setSnapshot((current) => (current === "missing" ? current : "missing"));
      return;
    }
    setSnapshot((current) => (current === "loading" ? current : "loading"));
    let current = true;
    void loadToolImage(rowId, path, load).then((view) => {
      if (current) setSnapshot(view ?? "missing");
    });
    return () => {
      current = false;
    };
  }, [rowId, path, load]);
  return snapshot;
}

/** Tiles the board shows before a "+N" opens the rest. */
const BOARD_TILES = 8;

/**
 * The images a turn looked at, under its reply: uniform tiles, a click opens
 * one full size. One that can't be shown any more (deleted, moved) keeps its
 * tile with a glum Klein in it.
 */
export function ImageBoard({ images }: { images: readonly BoardImage[] }) {
  const [all, setAll] = useState(false);
  const [viewing, setViewing] = useState<{ name: string; src: string; from: HTMLElement } | null>(null);
  // A paired computer may not share its files. That doesn't say an image is gone, so it gets no tile.
  const remote = useContext(RemoteChatContext) !== undefined;
  const [withheld, setWithheld] = useState<ReadonlySet<string>>(new Set());
  const withhold = useCallback((id: string) => setWithheld((ids) => new Set(ids).add(id)), []);
  const listed = remote ? images.filter((image) => !withheld.has(image.id)) : images;
  const shown = all || listed.length <= BOARD_TILES ? listed : listed.slice(0, BOARD_TILES - 1);
  const hidden = listed.length - shown.length;
  if (listed.length === 0) return null;
  return (
    <div className="image-board" aria-label="Images in this turn" role="group">
      {shown.map((image) => (
        <BoardTile image={image} key={image.path} onOpen={setViewing} {...(remote ? { onMissing: withhold } : {})} />
      ))}
      {hidden > 0 && (
        <ItemButton kind="tile" className="image-board-tile image-board-more" aria-label={`Show ${hidden} more ${hidden === 1 ? "image" : "images"}`} onClick={() => setAll(true)} title="Show all images">
          +{hidden}
        </ItemButton>
      )}
      {viewing !== null && (
        <ImageViewer
          name={viewing.name}
          src={viewing.src}
          onClose={() => {
            viewing.from.focus();
            setViewing(null);
          }}
        />
      )}
    </div>
  );
}

function BoardTile({
  image,
  onMissing,
  onOpen,
}: {
  image: BoardImage;
  onMissing?: (id: string) => void;
  onOpen: (viewing: { name: string; src: string; from: HTMLElement }) => void;
}) {
  const base = useContext(PathBaseContext);
  const snapshot = useSnapshot(image.id, image.path);
  const [broken, setBroken] = useState(false);
  const name = shortPath(image.path, base);
  const missing = snapshot === "missing";
  useEffect(() => {
    if (missing) onMissing?.(image.id);
  }, [missing, onMissing, image.id]);
  if (snapshot === "missing" || broken) {
    return (
      <div aria-label={`${name}, no longer available`} className="image-board-tile image-board-gone" role="img" title={`${name} is no longer available`}>
        <SadKleinMark size={46} />
      </div>
    );
  }
  if (snapshot === "loading") return <div aria-hidden="true" className="image-board-tile" data-loading="true" />;
  return (
    <ItemButton
      kind="tile"
      aria-label={`Open ${name}`}
      className="image-board-tile"
      onClick={(event) => onOpen({ name, src: snapshot.full, from: event.currentTarget })}
      title={name}
    >
      <img alt="" onError={() => setBroken(true)} src={snapshot.thumb} />
    </ItemButton>
  );
}

const MAX_VISIBLE_GROUP_ITEMS = 5;

/**
 * Shows at most five items, scrolling internally past that. The clamp height
 * comes from the tallest items rather than the first five, so a row whose
 * output is expanded is never cut off. While the group works the viewport
 * follows its newest entry; a fade marks hidden rows above once scrolled.
 */
const ClampedList = memo(function ClampedList({
  children,
  count,
  follow,
}: {
  children: ReactNode;
  count: number;
  follow: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      if (inHiddenPane(list)) return;
      const childrenNodes = list.children;
      const len = childrenNodes.length;
      const visible = Math.min(len, MAX_VISIBLE_GROUP_ITEMS);
      if (visible === 0) {
        setMaxHeight((prev) => (prev === undefined ? prev : undefined));
        return;
      }
      // Track the top `visible` heights in O(N) without sorting or allocating temporary arrays.
      const top = [0, 0, 0, 0, 0];
      let filled = 0;
      for (let i = 0; i < len; i += 1) {
        const h = childrenNodes[i]!.getBoundingClientRect().height;
        if (filled < visible) {
          top[filled] = h;
          filled += 1;
          // Insertion sort the small fixed buffer (<= 5 elements) ascending so top[0] is min.
          for (let j = filled - 1; j > 0 && top[j]! < top[j - 1]!; j -= 1) {
            const tmp = top[j]!;
            top[j] = top[j - 1]!;
            top[j - 1] = tmp;
          }
        } else if (h > top[0]!) {
          top[0] = h;
          for (let j = 0; j + 1 < visible && top[j]! > top[j + 1]!; j += 1) {
            const tmp = top[j]!;
            top[j] = top[j + 1]!;
            top[j + 1] = tmp;
          }
        }
      }
      let tallest = 0;
      for (let i = 0; i < visible; i += 1) tallest += top[i]!;
      // Always a number, so growth (and the moment the clamp engages) eases
      // via the max-height transition instead of snapping.
      const nextHeight = Math.ceil(tallest + 2 * (visible - 1));
      setMaxHeight((prev) => (prev === nextHeight ? prev : nextHeight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [count]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !follow) return;
    const distance = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    if (distance < 48) viewport.scrollTop = viewport.scrollHeight;
  }, [count, maxHeight, follow]);

  return (
    <div className="clamp" data-scrolled={scrolled ? "true" : "false"}>
      <div
        className="clamp-viewport"
        ref={viewportRef}
        style={maxHeight !== undefined ? { maxHeight } : undefined}
        onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 4)}
      >
        <div className="clamp-list" ref={listRef}>
          {children}
        </div>
      </div>
    </div>
  );
});

const GROUP_ICON_PRIORITY: ToolKind[] = [
  "task",
  "file_edit",
  "shell",
  "search",
  "file_read",
  "web",
  "mcp",
  "other",
];

/**
 * The glyph of the group's weightiest tool. Klein's own rank with MCP tools,
 * and the group wears its mark unless another server's tools are in it too.
 */
function groupIcon(tools: ToolItem[]): typeof Terminal | typeof MonoKleinMark {
  const others = tools.filter((tool) => kleinTool(tool.name, tool.title) === undefined);
  for (const kind of GROUP_ICON_PRIORITY) {
    if (kind === "other" && others.length < tools.length) return MonoKleinMark;
    if (others.some((tool) => tool.toolKind === kind)) return TOOL_ICONS[kind];
  }
  return Wrench;
}

/**
 * A run of consecutive tool calls behind one summarizing header. It stays a
 * single line, running or done, until it is clicked. `sticky` keeps the tail
 * group of a working turn in its in-progress state across the gap between one
 * tool completing and the next starting, so the header doesn't flap between
 * "Reading" and "Read" on every step. `listed` starts it open.
 *
 * A lone tool is its own header, since a summary of one would only repeat it;
 * any thought after it shows beneath. It sits in the same list the group's
 * rows do, so when a second tool joins, the header takes the row's place, or
 * stands above it if the row had been opened.
 */
export const WorkGroup = memo(function WorkGroup({ row, sticky = false, listed = false }: { row: WorkGroupRow; sticky?: boolean; listed?: boolean }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(listed ? true : null);
  useReveal(revealId.group(row.id), () => setUserOpen(true));
  const base = useContext(PathBaseContext);
  const tools = row.entries.filter((entry): entry is ToolItem => entry.kind === "tool");
  let runningTool: ToolItem | undefined;
  for (let i = tools.length - 1; i >= 0; i -= 1) {
    if (tools[i]?.status === "running") {
      runningTool = tools[i];
      break;
    }
  }
  const running =
    sticky ||
    runningTool !== undefined ||
    row.entries.some((entry) => entry.kind === "reasoning" && entry.streaming);
  const drawn = row.entries.filter(drawsEntry).length;
  const lone = tools.length === 1;
  const open = lone || userOpen === true;
  // Unmount collapsed workgroup rows after the 240ms CSS fold-shut transition finishes
  // so settled groups in long turns keep zero WorkEntry/ClampedList DOM & observers.
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), 280);
    return () => clearTimeout(timer);
  }, [open]);

  const summary = useMemo(
    () => (lone ? undefined : summarizeGroup(row.entries, running, base)),
    [lone, row.entries, running, base],
  );
  const fullSummary =
    summary === undefined ? "" : summary.mono && tools.length === 1 ? toolDetail(tools[0]!) : summary.rest;
  const hasError = !lone && tools.some((tool) => tool.status === "error");
  const Icon = lone ? Wrench : groupIcon(tools);

  return (
    <div className="workgroup" data-lone={lone ? "true" : "false"} data-running={running ? "true" : "false"}>
      {!lone && summary !== undefined && (
        <ItemButton
          kind="disclosure"
          aria-expanded={open}
          className="workgroup-head"
          aria-description={hasError ? "Includes failed tools" : running ? "Running" : undefined}
          onClick={() => setUserOpen(!open)}
        >
          <Icon className="workgroup-icon" size={14} />
          <span className="workgroup-summary">
            <span className={running ? "shimmer-text" : undefined}>{summary.verb}</span>
            {summary.rest !== "" && (
              <span className={`workgroup-rest${summary.mono ? " mono" : ""}`} title={fullSummary}>
                {" "}
                {summary.rest}
              </span>
            )}
          </span>
          {hasError && <X className="workgroup-error" size={12} />}
          <ChevronDown className="workgroup-caret" data-open={open ? "true" : "false"} size={12} />
        </ItemButton>
      )}
      {(open || (mounted && userOpen !== null)) && (
        <div className="expand" data-open={open ? "true" : "false"} {...(!open ? { inert: "" } : {})}>
          <div className="expand-clip">
            <div
              className="workgroup-body"
              onClickCapture={(event) => {
                // A lone row being read stays when a second step gives it a header.
                if (lone && (event.target as Element).closest("[aria-expanded]") !== null) setUserOpen(true);
              }}
            >
              <ClampedList count={drawn} follow={running}>
                {row.entries.map((entry) =>
                  entry.kind === "tool" ? (
                    <WorkEntry item={entry} key={entry.id} live={lone && running} />
                  ) : (
                    <Reasoning item={entry} key={entry.id} kept />
                  ),
                )}
              </ClampedList>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

/** A group entry that draws something: any tool, and reasoning that has text or is still streaming. */
function drawsEntry(entry: WorkEntryItem): boolean {
  return entry.kind === "tool" || entry.streaming || entry.text !== "";
}

type SubagentItem = Extract<TimelineItem, { kind: "subagent" }>;

export function countTools(items: TimelineItem[]): number {
  return items.reduce(
    (sum, item) =>
      item.kind === "tool"
        ? sum + 1
        : item.kind === "subagent"
          ? sum + countTools(item.items)
          : sum,
    0,
  );
}

export interface Activity {
  label: string;
  detail?: string;
  toolKind?: ToolKind;
}

/**
 * A glyph for the kind of agent, guessed from its name (Claude's subagent_type,
 * OpenCode's @agent). First match wins; anything unrecognised is a plain bot.
 */
const SUBAGENT_ICONS: [RegExp, typeof Bot][] = [
  [/explor|search|find|scout|locat/, Telescope],
  [/plan|architect|design/, MapIcon],
  [/review|audit|verif|check/, ScanEye],
  [/test|qa\b/, FlaskConical],
  [/debug|fix|diagnos/, Bug],
  [/guide|doc|research|explain/, BookOpen],
  [/web|fetch|brows/, Globe],
  [/fork/, GitFork],
];

export function subagentIcon(item: SubagentItem): typeof Bot {
  if (item.agentKind === "shell") return Terminal;
  if (item.agentKind === "workflow") return Workflow;
  const key = item.name?.toLowerCase() ?? "";
  return SUBAGENT_ICONS.find(([pattern]) => pattern.test(key))?.[1] ?? Bot;
}

/** What to call it: its agent's name, or what it is when it has none. */
export function subagentLabel(item: SubagentItem): string {
  return item.name ?? (item.agentKind === "shell" ? "Shell" : item.agentKind === "workflow" ? "Workflow" : "Subagent");
}

/** What the subagent is doing right now, drilling into nested subagents. */
export function currentActivity(item: SubagentItem): Activity | undefined {
  for (let i = item.items.length - 1; i >= 0; i -= 1) {
    const child = item.items[i];
    if (child === undefined) continue;
    if (child.kind === "tool" && child.status === "running") {
      return { label: entryAction(child), detail: toolDetail(child), toolKind: child.toolKind };
    }
    if (child.kind === "subagent" && child.status === "running") {
      return currentActivity(child) ?? { label: subagentLabel(child) };
    }
    if (child.kind === "reasoning" && child.streaming) return { label: "Thinking…" };
    if (child.kind === "assistant" && child.streaming) return { label: "Writing…" };
  }
  return undefined;
}

/**
 * A compact timeline: what a subagent did, rendered
 * inside its card. Approvals are answerable only where a responder is given.
 */
export const StepTimeline = memo(function StepTimeline({
  items,
  running,
  listed = false,
  onRespondPermission,
}: {
  items: TimelineItem[];
  running: boolean;
  /** Groups of steps start open: where the steps are what was asked to see. */
  listed?: boolean;
  onRespondPermission?: PermissionResponder;
}) {
  // Keep unchanged workgroup objects across renders so memo(WorkGroup) skips
  // re-rendering settled tool calls on every streamed token.
  const previousRows = useRef<TimelineRow[]>([]);
  const rows = useMemo(() => {
    const next = keepGroups(previousRows.current, groupTimeline(items));
    previousRows.current = next;
    return next;
  }, [items]);
  return (
    <>
      {rows.map((child, index) => {
        switch (child.kind) {
          case "group":
            return (
              <WorkGroup
                key={child.id}
                listed={listed}
                row={child}
                sticky={running && index === rows.length - 1}
              />
            );
          case "assistant":
            return (
              <div className="subagent-msg" data-find={child.id} key={child.id}>
                <Markdown streaming={child.streaming} text={child.text} />
              </div>
            );
          case "reasoning":
            return <Reasoning item={child} key={child.id} kept />;
          case "subagent":
            return <Subagent item={child} key={child.id} />;
          case "plan":
            return <Plan item={child} key={child.id} />;
          case "notice":
            return <Notice item={child} key={child.id} />;
          case "permission":
            return onRespondPermission !== undefined ? (
              <Permission
                item={child}
                key={child.id}
                onRespond={onRespondPermission}
                sessionScope={false}
              />
            ) : null;
          default:
            return null;
        }
      })}
    </>
  );
});

/** Whether an element's text runs past its box, kept current as it resizes. */
export function useTruncated(ref: { current: HTMLElement | null }, text: string | undefined): boolean {
  const [truncated, setTruncated] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      setTruncated(false);
      return undefined;
    }
    const measure = () => {
      if (!inHiddenPane(element)) setTruncated(element.scrollWidth > element.clientWidth + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, text]);
  return truncated;
}

/** A word for a subagent's state when it isn't simply running or done. */
export function subagentState(
  item: SubagentItem,
  needs: Attention | undefined,
): { text: string; tone: "warning" | "error" | "muted" } | undefined {
  if (item.status === "running" && needs === "question") return { text: "Has a question", tone: "warning" };
  if (item.status === "running" && needs === "approval") return { text: "Needs approval", tone: "warning" };
  if (item.status === "error") return { text: "Failed", tone: "error" };
  if (item.status === "canceled") return { text: "Stopped", tone: "muted" };
  return undefined;
}

export const Plan = memo(function Plan({ item }: { item: Extract<TimelineItem, { kind: "plan" }> }) {
  return (
    <div className="plan">
      {item.steps.map((step, index) => (
        <div className="plan-step" data-status={step.status} key={index}>
          {step.status === "completed" ? (
            <Check size={12} />
          ) : step.status === "in_progress" ? (
            <CircleDot size={12} />
          ) : (
            <Circle size={12} />
          )}
          <span data-find={`${item.id}:${index}`}>{step.text}</span>
        </div>
      ))}
    </div>
  );
});

/** Whether approvals here can be remembered for the chat's project. */
export const ProjectScopeContext = createContext(false);

/** Answer a card: allow or deny, how long an allow lasts, and a question's answers. */
export type PermissionResponder = (
  requestId: string,
  allow: boolean,
  scope: "once" | "session" | "project",
  answers?: Record<string, string[]>,
) => void;

/** The chord that answers the newest card from anywhere in its chat. */
export function approveChord(session: boolean): string {
  const mac = document.body.dataset["platform"] === "darwin";
  return `${mac ? "⌘" : "Ctrl+"}${session ? (mac ? "⇧" : "Shift+") : ""}Enter`;
}

export const PermissionCard = memo(function Permission({
  item,
  onRespond,
  onComputer,
  onComputerTakeOver,
  onComputerPopOut,
  onComputerShowTab,
  sessionScope = true,
  shortcuts = false,
}: {
  item: Extract<TimelineItem, { kind: "permission" }>;
  onRespond: PermissionResponder;
  /** Answers a Klein Computer card (kind "computer"), which has its own choices. */
  onComputer?: (promptId: string, answer: PromptAnswer) => void;
  /** A handoff card's Take over: the user does the step on the agent desktop, in the Computer pane. */
  onComputerTakeOver?: () => void;
  /** A handoff card's Show on my screen: the agent desktop pops out onto the user's workspace. */
  onComputerPopOut?: () => void;
  /** A browser card's Show tab: the agent's tab in front in the user's browser. */
  onComputerShowTab?: (tab: number) => void;
  /** Offer "Allow for this chat"; not where there's no chat to scope it to. */
  sessionScope?: boolean;
  /** This is the card the chat's approve chords answer, so show them. */
  shortcuts?: boolean;
}) {
  const { request } = item;
  const project = useContext(ProjectScopeContext) && item.computer === undefined && item.klein === undefined
    ? rememberableCheck(request) : undefined;
  const proposals = useMemo(() => proposedChanges(request.changes ?? []), [request.changes]);
  const base = useContext(PathBaseContext);
  if (item.computer !== undefined && onComputer !== undefined) {
    return (
      <ComputerCard
        item={{ ...item, computer: item.computer }}
        onAnswer={onComputer}
        onTakeOver={onComputerTakeOver}
        onPopOut={onComputerPopOut}
        onShowTab={onComputerShowTab}
      />
    );
  }
  if (request.kind === "question" && request.questions !== undefined && request.questions.length > 0) {
    return <Question item={item} questions={request.questions} onRespond={onRespond} />;
  }
  const open = item.resolved === undefined;
  // A tool whose card is the interaction can't be waved through for the whole chat.
  const scoped = sessionScope && request.requiresUserInteraction !== true;
  const lasting: MenuEntry[] = [
    ...(scoped ? [{
      label: "Allow for this chat",
      hint: `Don't ask again here for this kind of request${shortcuts ? ` · ${approveChord(true)}` : ""}`,
      onSelect: () => onRespond(request.id, true, "session"),
    }] : []),
    ...(project !== undefined ? [{
      label: "Allow in this project",
      hint: `Always run exactly “${project}”. Undo in project settings.`,
      onSelect: () => onRespond(request.id, true, "project"),
    }] : []),
  ];
  const details = (
    <>
      {request.command && (
        <div className="permission-command" data-find={`${item.id}:command`}>
          {request.command}
        </div>
      )}
      {proposals.length > 0 && (
        <div className="permission-changes">
          {proposals.map((proposal, index) => (
            <ProposedChange cwd={request.cwd} key={index} proposal={proposal} />
          ))}
        </div>
      )}
      {request.detail && !request.command && (
        <div className="permission-command" data-find={`${item.id}:command`}>
          {/^https?:\/\/\S+$/.test(request.detail) ? (
            // Opens in the browser: main sends every http(s) navigation there.
            <a href={request.detail} rel="noreferrer" target="_blank">
              {request.detail}
            </a>
          ) : (
            request.detail
          )}
        </div>
      )}
    </>
  );
  // Answered, the thread has a line of its own for it: only the rest is left to show.
  if (!open) return <div className="permission">{details}</div>;
  const drawn = proposals.flatMap((proposal) => proposal.lines);
  const paths = proposals.map(({ change }) => shortPath(change.path, request.cwd !== undefined ? { ...base, cwd: request.cwd } : base));
  return (
    <AskLine
      actions={
        <>
          <Button size="sm" variant="ghost" disabled={item.responding} onClick={() => onRespond(request.id, false, "once")}>
            Deny
          </Button>
          <span className="split-button">
            <Button
              size="sm"
              variant="primary"
              aria-keyshortcuts={shortcuts ? "Control+Enter Meta+Enter" : undefined}
              disabled={item.responding}
              onClick={() => onRespond(request.id, true, "once")}
              title={shortcuts ? `Allow once  ${approveChord(false)}` : undefined}
            >
              Allow
              {shortcuts && <kbd aria-hidden="true">{approveChord(false)}</kbd>}
            </Button>
            {lasting.length > 0 && (
              <MenuButton
                disabled={item.responding}
                items={lasting}
                label="More ways to allow"
                split
                {...(shortcuts && scoped ? { shortcut: "Control+Shift+Enter Meta+Shift+Enter" } : {})}
              />
            )}
          </span>
        </>
      }
      busy={item.responding}
      code={Boolean(request.command)}
      details={request.command || request.detail || proposals.length > 0 ? details : undefined}
      findId={item.id}
      icon={request.command ? <Terminal size={14} /> : <ShieldQuestion size={14} />}
      label={request.title}
      requestId={request.id}
      stat={drawn.length > 0 && (
        <DiffStat
          additions={drawn.filter((line) => line.kind === "add").length}
          deletions={drawn.filter((line) => line.kind === "del").length}
        />
      )}
      summary={request.command || request.detail || paths.join(", ")}
      title={request.title}
    />
  );
});

const CHANGE_VERBS: Record<FileChange["kind"], [verb: string, icon: typeof FilePen]> = {
  create: ["Create", FilePlus],
  modify: ["Edit", FilePen],
  delete: ["Delete", FileMinus],
  rename: ["Rename", FileSymlink],
};

/**
 * An approval opens its diffs while together they stay this short, so the
 * answer buttons stay in reach; longer ones wait a click.
 */
const OPEN_CHANGE_LINES = 40;

interface Proposal {
  change: FileChange;
  patch: string;
  lines: DiffLine[];
  numbered: boolean;
  defaultOpen: boolean;
}

/**
 * Each change an approval proposes, as a patch: Codex gives an added or
 * deleted file's content rather than a diff of it, which becomes the whole
 * file's hunk. The first diffs open, within the card's line budget.
 */
function proposedChanges(changes: readonly FileChange[]): Proposal[] {
  let budget = OPEN_CHANGE_LINES;
  return changes.map((change) => {
    const diff = change.diff ?? "";
    const content = diff !== "" && !isPatch(diff) && !/^(?:diff --git |--- )/.test(diff);
    const patch =
      content && change.kind === "create"
        ? wholeHunk("", diff).join("\n")
        : content && change.kind === "delete"
          ? wholeHunk(diff, "").join("\n")
          : diff;
    const lines = parsePatch(patch);
    const drawn = lines.filter((line) => line.kind !== "hunk").length;
    const defaultOpen = drawn > 0 && drawn <= budget;
    if (defaultOpen) budget -= drawn;
    // A whole file's hunk starts at line 1 for real.
    return { change, patch, lines, numbered: patch !== diff || patchHasPositions(patch), defaultOpen };
  });
}

/** One file an approval would change: what happens to it, and the diff. */
function ProposedChange({ proposal, cwd }: { proposal: Proposal; cwd: string | undefined }) {
  const { change, patch, lines } = proposal;
  const base = useContext(PathBaseContext);
  const [open, setOpen] = useState(proposal.defaultOpen);
  const [verb, Icon] = CHANGE_VERBS[change.kind] ?? CHANGE_VERBS.modify;
  const pathBase = cwd !== undefined ? { ...base, cwd } : base;
  const path = shortPath(change.path, pathBase);
  const from = change.fromPath !== undefined ? shortPath(change.fromPath, pathBase) : undefined;
  // A hunk with no lines in it (an empty file) has nothing to open onto.
  const expandable = lines.some((line) => line.kind !== "hunk");
  return (
    <div className="work-entry">
      <ItemButton
        kind="row"
        {...(expandable ? { "aria-expanded": open } : {})}
        className="work-entry-row"
        disabled={!expandable}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon className="work-entry-icon" size={14} />
        <span className="work-entry-action">{verb}</span>
        <span className="work-entry-detail" title={change.path}>
          {from !== undefined ? `${from} → ${path}` : path}
        </span>
        <DiffStat
          additions={lines.filter((line) => line.kind === "add").length}
          deletions={lines.filter((line) => line.kind === "del").length}
        />
        {expandable && (
          <ChevronRight className="work-entry-caret" data-open={open ? "true" : "false"} size={12} />
        )}
      </ItemButton>
      {expandable && (
        <Collapse open={open}>
          <div className="tool-diff">
            <DiffView numbered={proposal.numbered} patch={patch} />
          </div>
        </Collapse>
      )}
    </div>
  );
}

/** Errors arrive as raw lowercase strings ("stream disconnected…"); a notice reads as a sentence. */
function capitalize(text: string): string {
  // Only a plain word: "package.json is invalid" keeps its case.
  return /^[a-z]+(?=[\s,:]|$)/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/**
 * An agent asking the user something, one question at a time: Next keeps the
 * answer and turns the page, and the last page sends them all. A lone
 * single-choice question answers on the click. A typed answer stands in for
 * the picks wherever the agent accepts one.
 */
export function Question({
  item,
  questions,
  onRespond,
}: {
  item: Extract<TimelineItem, { kind: "permission" }>;
  questions: PermissionQuestion[];
  onRespond: PermissionResponder;
}) {
  const { request } = item;
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [page, setPage] = useState(0);
  const pageRef = useRef<HTMLDivElement>(null);
  const previousPage = useRef(page);
  const feedbackId = useId();
  // A new request must never steal focus. Only moving between its pages
  // should put the next answer within reach, including when going back.
  useLayoutEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    pageRef.current?.querySelector<HTMLElement>('button:not([tabindex="-1"]), input')?.focus();
  }, [page]);
  const instant = questions.length === 1 && questions[0]!.multiSelect !== true;
  const answerFor = (question: PermissionQuestion): string[] => {
    const text = typed[question.id]?.trim();
    return text ? [text] : (picks[question.id] ?? []);
  };
  const answers = (): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const question of questions) {
      const chosen = answerFor(question);
      if (chosen.length > 0) out[question.id] = chosen;
    }
    return out;
  };
  // An answer where the agent needs one, and a number where it wants one: its
  // own dialog wouldn't send a partial answer either.
  const readyFor = (question: PermissionQuestion): boolean => {
    const answer = answerFor(question)[0];
    if (answer === undefined) return question.optional === true;
    if (question.numeric === undefined || typed[question.id]?.trim() !== answer) return true;
    const number = Number(answer);
    return question.numeric === "integer" ? Number.isInteger(number) : Number.isFinite(number);
  };
  const last = page >= questions.length - 1;
  const advance = () => {
    const question = questions[page];
    if (question === undefined || !readyFor(question) || item.responding === true) return;
    if (!last) setPage(page + 1);
    else if (questions.every(readyFor)) onRespond(request.id, true, "once", answers());
  };

  if (item.resolved !== undefined) {
    const given = item.answers ?? {};
    const lines = questions.flatMap((question) => {
      const answer = given[question.id];
      if (answer === undefined) return [];
      return [{ question, text: question.secret === true ? "••••••" : answer.join(", ") }];
    });
    return (
      <div className="permission permission-question" data-request-id={request.id} role="group" aria-label={request.title}>
        <div className="permission-head">
          <MessageCircleQuestion size={14} />
          <span>{request.title}</span>
        </div>
        {item.klein !== undefined && request.detail && <div className="permission-command question-source">{request.detail}</div>}
        {item.expired === true ? (
          <div className="permission-resolved">Not answered</div>
        ) : item.resolved === "deny" || lines.length === 0 ? (
          <div className="permission-resolved">Skipped</div>
        ) : (
          <div className="question-answers">
            {lines.map(({ question, text }) => (
              <div className="question-answer" key={question.id}>
                <span>{question.header ?? question.question}</span>
                <span>{text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const question = questions[Math.min(page, questions.length - 1)]!;
  const chosen = picks[question.id] ?? [];
  const radio = !instant && !question.multiSelect;
  const invalid = question.numeric !== undefined && !!typed[question.id]?.trim() && !readyFor(question);
  return (
    <div aria-label={request.title} aria-busy={item.responding} className="permission permission-question" data-request-id={request.id} role="group">
      <div className="permission-head">
        <MessageCircleQuestion size={14} />
        <span>{request.title}</span>
        {questions.length > 1 && (
          <span className="question-step" role="status">
            {page + 1} of {questions.length}
          </span>
        )}
      </div>
      {/* Klein's own question (a site to publish) shows what would go out. */}
      {item.klein !== undefined && request.detail && <div className="permission-command question-source">{request.detail}</div>}
      <div className="question" key={question.id} ref={pageRef}>
        {question.header !== undefined && question.header !== question.question && (
          <div className="question-header">{question.header}</div>
        )}
        <div className="question-text">{question.question}</div>
        {question.options.length > 0 && (
          <div className="question-options" role={radio ? "radiogroup" : "group"} aria-label={question.question}>
            {question.options.map((option, index) => {
              const selected = chosen.includes(option.label);
              return (
                <ItemButton
                  kind="row"
                  aria-checked={instant ? undefined : selected}
                  aria-description={instant ? "Sends this answer immediately" : undefined}
                  className="question-option"
                  data-selected={selected ? "true" : "false"}
                  disabled={item.responding}
                  key={option.label}
                  role={instant ? undefined : question.multiSelect ? "checkbox" : "radio"}
                  tabIndex={radio && !(chosen.length ? selected : index === 0) ? -1 : 0}
                  onKeyDown={(event) => {
                    if (!radio || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    const next = event.key === "ArrowRight" || event.key === "ArrowDown";
                    if (!next && event.key !== "ArrowLeft" && event.key !== "ArrowUp") return;
                    event.preventDefault();
                    const count = question.options.length;
                    const target = (index + (next ? 1 : -1) + count) % count;
                    const button = event.currentTarget.parentElement?.querySelectorAll("button")[target];
                    button?.focus();
                    button?.click();
                  }}
                  onClick={() => {
                    if (instant) {
                      onRespond(request.id, true, "once", { [question.id]: [option.label] });
                      return;
                    }
                    setTyped((current) => ({ ...current, [question.id]: "" }));
                    setPicks((current) => {
                      // From the latest picks, so quick clicks all count.
                      const now = current[question.id] ?? [];
                      return {
                        ...current,
                        [question.id]: !question.multiSelect
                          ? [option.label]
                          : now.includes(option.label)
                            ? now.filter((label) => label !== option.label)
                            : [...now, option.label],
                      };
                    });
                  }}
                >
                  {instant ? (
                    <ArrowRight className="question-option-mark" size={14} />
                  ) : question.multiSelect && selected ? (
                    <SquareCheck className="question-option-mark" size={14} />
                  ) : question.multiSelect ? (
                    <Square className="question-option-mark" size={14} />
                  ) : selected ? (
                    <CircleDot className="question-option-mark" size={14} />
                  ) : (
                    <Circle className="question-option-mark" size={14} />
                  )}
                  <span className="question-option-label">{option.label}</span>
                  {option.description !== undefined && (
                    <span className="question-option-description">{option.description}</span>
                  )}
                </ItemButton>
              );
            })}
          </div>
        )}
        {question.allowOther === true && (
          <TextField
            aria-label={question.question}
            aria-invalid={invalid}
            aria-describedby={invalid ? feedbackId : undefined}
            inputMode={question.numeric === undefined ? undefined : question.numeric === "integer" ? "numeric" : "decimal"}
            autoComplete={question.secret === true ? "off" : undefined}
            className="question-other"
            disabled={item.responding}
            placeholder={question.options.length > 0 ? "Something else…" : "Your answer…"}
            type={question.secret === true ? "password" : "text"}
            value={typed[question.id] ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              setTyped((current) => ({ ...current, [question.id]: value }));
              if (value.trim()) setPicks((current) => ({ ...current, [question.id]: [] }));
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                advance();
              }
            }}
          />
        )}
        {invalid && (
          <div id={feedbackId} className="question-validation" role="status">
            {question.numeric === "integer" ? "Enter a whole number." : "Enter a number."}
          </div>
        )}
      </div>
      <div className="permission-actions">
        <Button size="sm" variant="ghost" disabled={item.responding} onClick={() => onRespond(request.id, false, "once")}>
          Skip
        </Button>
        {page > 0 && (
          <Button size="sm" variant="ghost" disabled={item.responding} onClick={() => setPage(page - 1)}>
            Back
          </Button>
        )}
        {(!instant || question.allowOther === true) && (
          <Button size="sm" variant="primary" disabled={!readyFor(question) || item.responding} onClick={advance}>
            {last ? "Answer" : "Next"}
          </Button>
        )}
      </div>
    </div>
  );
}

export const Notice = memo(function Notice({
  item,
  onRetry,
  onUndo,
  onContinue,
  onShowOutput,
  onOpenSettings,
  onSecrets,
  before,
}: {
  item: NoticeRow;
  /** The failure can be answered now: with it come what went wrong and what would help. */
  onRetry?: () => void;
  /** What the turn did before it failed, which a retry goes over again. */
  before?: string | undefined;
  onUndo?: () => void;
  onContinue?: () => void;
  /** A worktree setup's notice: open the Run panel its command streams to. */
  onShowOutput?: () => void;
  /** A worktree setup's notice whose repository command didn't run (not allowed, or its file is broken): open the project settings. */
  onOpenSettings?: () => void;
  /** Files that look like secrets stayed here: whether they may go to the worktree's computer. */
  onSecrets?: (send: boolean) => void;
}) {
  const shown = useShown(item.id);
  const agent = useContext(RecoveryContext);
  if (
    item.level === "info" && item.handoff &&
    Object.hasOwn(PROVIDER_LABELS, item.handoff.from) && Object.hasOwn(PROVIDER_LABELS, item.handoff.to)
  ) {
    return <div data-find={item.id}><ContextHandoff from={item.handoff.from} to={item.handoff.to} /></div>;
  }
  if (item.accountSwitch !== undefined) return <div data-find={item.id}><AccountSwitchNote {...item.accountSwitch} /></div>;
  const running = item.setup?.running === true;
  const problem = onRetry !== undefined && agent !== undefined ? problemOf(item.message, item.code) : undefined;
  const Icon = running ? Loader2 : item.level === "error" ? CircleAlert : item.level === "warning" ? TriangleAlert : null;
  if (onRetry !== undefined && agent !== undefined && (problem !== undefined || before !== undefined || !isBrief(item.message))) {
    return (
      <div className="notice" data-level={item.level} {...(shown ? { "data-shown": "true" } : {})}>
        <CircleAlert className="notice-icon" size={14} />
        <Recovery
          agent={agent}
          before={before}
          findId={item.id}
          message={capitalize(item.message)}
          problem={problem}
        >
          <Button size="sm" onClick={() => onRetry()}>
            <RotateCcw size={12} /> Retry
          </Button>
        </Recovery>
      </div>
    );
  }
  return (
    <div
      className="notice"
      data-level={item.level}
      {...(onSecrets !== undefined ? { "data-asks": "true" } : {})}
      {...(shown ? { "data-shown": "true" } : {})}
    >
      {Icon !== null && <Icon className={running ? "notice-icon spin" : "notice-icon"} size={14} />}
      <Folded className="notice-text" findId={item.id} lines={onSecrets !== undefined ? 40 : 6}>
        {capitalize(item.message)}
      </Folded>
      {item.repeats !== undefined && (
        <span className="notice-repeats" title={`Said ${item.repeats} times in a row`}>
          ×{item.repeats}
        </span>
      )}
      {onRetry !== undefined && (
        <Button size="sm" variant="ghost" onClick={() => onRetry()}>
          <RotateCcw size={12} /> Retry
        </Button>
      )}
      {onUndo !== undefined && (
        <Button size="sm" variant="ghost" onClick={onUndo}>
          <Undo2 size={12} /> Undo restore
        </Button>
      )}
      {onContinue !== undefined && (
        <Button size="sm" variant="ghost" onClick={onContinue}>
          <ArrowRight size={12} /> Continue
        </Button>
      )}
      {onShowOutput !== undefined && (
        <Button size="sm" variant="ghost" onClick={onShowOutput}>
          <Terminal size={12} /> Output
        </Button>
      )}
      {onSecrets !== undefined && (
        <>
          <Button size="sm" onClick={() => onSecrets(true)}>Send</Button>
          <Button size="sm" variant="ghost" onClick={() => onSecrets(false)}>Don’t send</Button>
        </>
      )}
      {onOpenSettings !== undefined && (
        <Button size="sm" variant="ghost" onClick={onOpenSettings}>
          <FolderCog size={12} /> Project settings
        </Button>
      )}
    </div>
  );
});

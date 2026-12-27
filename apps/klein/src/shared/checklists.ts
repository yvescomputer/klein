// Shared types and pure helpers for Klein Checklists: one live, interactive
// checklist per chat that works across every provider (native plan/todo
// events, the built-in klein-checklist MCP server, and prompt-injected
// fenced blocks for providers without MCP such as Cursor). No Node imports.

import type { ChecklistItem as CoreChecklistItem, ChecklistItemStatus as CoreChecklistStatus } from "@klein-kit/core";

export const CHECKLIST_SERVER_NAME = "klein-checklist";
export const CHECKLIST_SOCKET_ENV = "KLEIN_CHECKLIST_SOCKET";
export const CHECKLIST_TOKEN_ENV = "KLEIN_CHECKLIST_TOKEN";

export const CHECKLIST_TOOL_NAMES = [
  "checklist_get",
  "checklist_set",
  "checklist_update",
  "checklist_clear",
] as const;

export type ChecklistToolName = (typeof CHECKLIST_TOOL_NAMES)[number];

/** Maximum items kept in a single checklist. */
export const CHECKLIST_MAX_ITEMS = 120;
export const CHECKLIST_MAX_TEXT = 400;
export const CHECKLIST_MAX_NOTE = 800;
export const CHECKLIST_MAX_TITLE = 140;
export const CHECKLIST_MAX_GROUP = 80;
export const CHECKLIST_MAX_FILES = 12;

export type ChecklistStatus = "pending" | "in_progress" | "completed" | "blocked" | "skipped";
export type ChecklistOrigin = "user" | "mcp" | "native" | "parsed";

export interface ChecklistStep {
  id: string;
  text: string;
  status: ChecklistStatus;
  group?: string;
  note?: string;
  files?: string[];
  owner?: "user" | "agent";
  updatedAt: number;
}

export interface ChatChecklist {
  chatId: string;
  title: string;
  items: ChecklistStep[];
  source: ChecklistOrigin;
  /** Monotonic version incremented on every mutation. */
  version: number;
  /** Last version the agent has read or received in a prompt. */
  agentSyncedVersion: number;
  /** True when the user asked a non-MCP chat (e.g. Cursor) to track progress via fenced blocks. */
  autoTrack?: boolean;
  updatedAt: number;
}

export interface ChecklistStepInput {
  id?: string;
  text: string;
  status?: ChecklistStatus;
  group?: string;
  note?: string;
  files?: string[];
  owner?: "user" | "agent";
}

export interface ChecklistStepPatch {
  text?: string;
  status?: ChecklistStatus;
  group?: string | null;
  note?: string | null;
  files?: string[] | null;
}

export interface ChecklistChangeEvent {
  chatId: string;
  checklist: ChatChecklist | null;
}

export interface ChecklistApi {
  get(chatId: string): Promise<ChatChecklist | null>;
  set(chatId: string, input: { title?: string; items: ChecklistStepInput[] }): Promise<ChatChecklist>;
  setTitle(chatId: string, title: string): Promise<ChatChecklist | null>;
  setAutoTrack(chatId: string, enabled: boolean): Promise<ChatChecklist>;
  addItem(chatId: string, item: ChecklistStepInput): Promise<ChatChecklist>;
  updateItem(chatId: string, itemId: string, patch: ChecklistStepPatch): Promise<ChatChecklist | null>;
  toggleItem(chatId: string, itemId: string, status?: ChecklistStatus): Promise<ChatChecklist | null>;
  removeItem(chatId: string, itemId: string): Promise<ChatChecklist | null>;
  reorder(chatId: string, orderedIds: string[]): Promise<ChatChecklist | null>;
  importMarkdown(chatId: string, markdown: string, title?: string): Promise<ChatChecklist>;
  clear(chatId: string): Promise<void>;
  clone(fromChatId: string, toChatId: string, options?: { onlyRemaining?: boolean }): Promise<ChatChecklist | null>;
  adopt(fromId: string, toChatId: string): Promise<ChatChecklist | null>;
  onChange(listener: (event: ChecklistChangeEvent) => void): () => void;
}

export interface ChecklistProgress {
  total: number;
  completed: number;
  inProgress: number;
  blocked: number;
  skipped: number;
  pending: number;
  done: number;
  remaining: number;
  percent: number;
  activeStep: ChecklistStep | undefined;
  allDone: boolean;
}

const VALID_STATUSES = new Set<ChecklistStatus>(["pending", "in_progress", "completed", "blocked", "skipped"]);

const NATIVE_CHECKLIST_TOOLS = new Set(["todowrite", "taskcreate", "taskupdate"]);
const MCP_TOOL_SET = new Set<string>(CHECKLIST_TOOL_NAMES);

/**
 * Matches native checklist tools (Claude/OpenCode) and klein-checklist MCP
 * tool calls across every provider's naming convention so they don't clutter
 * the main timeline.
 */
export function isChecklistTool(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (NATIVE_CHECKLIST_TOOLS.has(lower) || MCP_TOOL_SET.has(lower)) return true;
  if (lower.includes("klein-checklist") || lower.includes("klein_checklist")) return true;
  for (const tool of CHECKLIST_TOOL_NAMES) {
    if (lower.endsWith(`__${tool}`) || lower.endsWith(`_${tool}`) || lower.endsWith(`:${tool}`) || lower.endsWith(`.${tool}`)) {
      return true;
    }
  }
  return false;
}

/** Normalizes loose status spellings into a valid ChecklistStatus. */
export function normalizeChecklistStatus(value: unknown, fallback: ChecklistStatus = "pending"): ChecklistStatus {
  if (typeof value !== "string") return fallback;
  const cleaned = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_STATUSES.has(cleaned as ChecklistStatus)) return cleaned as ChecklistStatus;
  if (cleaned === "done" || cleaned === "complete" || cleaned === "finished") return "completed";
  if (cleaned === "active" || cleaned === "working" || cleaned === "running" || cleaned === "doing") return "in_progress";
  if (cleaned === "todo" || cleaned === "open" || cleaned === "queued") return "pending";
  if (cleaned === "canceled" || cleaned === "cancelled" || cleaned === "wontfix") return "skipped";
  if (cleaned === "stuck" || cleaned === "waiting") return "blocked";
  return fallback;
}

/** Cycles a step's status on simple checkbox toggle (done <-> pending). */
export function toggledStatus(current: ChecklistStatus): ChecklistStatus {
  return current === "completed" ? "pending" : "completed";
}

/** Normalized text key for fuzzy matching across updates. */
export function normalizeMatchKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

export function sanitizeFiles(files: readonly unknown[] | undefined): string[] | undefined {
  if (!Array.isArray(files) || files.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of files) {
    if (typeof entry !== "string") continue;
    const cleaned = entry.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= CHECKLIST_MAX_FILES) break;
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeStepInput(
  input: ChecklistStepInput,
  fallbackId: string,
  now: number,
  defaultOwner: "user" | "agent" = "agent",
): ChecklistStep | undefined {
  if (typeof input?.text !== "string") return undefined;
  const text = clip(input.text, CHECKLIST_MAX_TEXT);
  if (!text) return undefined;
  const id = typeof input.id === "string" && input.id.trim() ? clip(input.id, 64) : fallbackId;
  const status = normalizeChecklistStatus(input.status, "pending");
  const group = typeof input.group === "string" && input.group.trim() ? clip(input.group, CHECKLIST_MAX_GROUP) : undefined;
  const note = typeof input.note === "string" && input.note.trim() ? clip(input.note, CHECKLIST_MAX_NOTE) : undefined;
  const files = sanitizeFiles(input.files);
  const owner = input.owner === "user" || input.owner === "agent" ? input.owner : defaultOwner;
  return {
    id,
    text,
    status,
    ...(group !== undefined ? { group } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(files !== undefined ? { files } : {}),
    owner,
    updatedAt: now,
  };
}

/** Summary metrics for badges, progress bars, and the sticky dock. */
export function checklistProgress(checklist: ChatChecklist | null | undefined): ChecklistProgress {
  const items = checklist?.items ?? [];
  let completed = 0;
  let inProgress = 0;
  let blocked = 0;
  let skipped = 0;
  let pending = 0;
  let activeStep: ChecklistStep | undefined;
  for (const item of items) {
    switch (item.status) {
      case "completed":
        completed += 1;
        break;
      case "in_progress":
        inProgress += 1;
        if (activeStep === undefined) activeStep = item;
        break;
      case "blocked":
        blocked += 1;
        break;
      case "skipped":
        skipped += 1;
        break;
      default:
        pending += 1;
        break;
    }
  }
  const total = items.length;
  const done = completed + skipped;
  const remaining = total - done;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  if (activeStep === undefined) {
    activeStep = items.find((item) => item.status === "blocked") ?? items.find((item) => item.status === "pending");
  }
  return {
    total,
    completed,
    inProgress,
    blocked,
    skipped,
    pending,
    done,
    remaining,
    percent,
    activeStep,
    allDone: total > 0 && remaining === 0,
  };
}

/** Down-projects rich steps to @klein-kit/core's 3-state ChecklistItem[]. */
export function toCoreChecklistItems(steps: readonly ChecklistStep[]): CoreChecklistItem[] {
  return steps.map((step) => ({
    id: step.id,
    text: step.text,
    status: toCoreStatus(step.status),
  }));
}

function toCoreStatus(status: ChecklistStatus): CoreChecklistStatus {
  if (status === "completed" || status === "skipped") return "completed";
  if (status === "in_progress") return "in_progress";
  return "pending";
}

/**
 * Merges a provider's native `checklist.updated` event into Klein's canonical
 * per-chat checklist. When the user or klein-checklist MCP already owns a rich
 * checklist, matching items still get status updates without clobbering user
 * steps, groups, or notes.
 */
export function mergeNativeChecklist(
  chatId: string,
  existing: ChatChecklist | undefined,
  nativeItems: readonly CoreChecklistItem[],
  now: number,
  makeId: (index: number) => string,
): ChatChecklist | undefined {
  if (nativeItems.length === 0) {
    // An empty native list clears a native checklist, but never wipes a user/MCP checklist.
    if (existing !== undefined && existing.source !== "native") return existing;
    return undefined;
  }

  // User/MCP-owned checklists keep their structure; native events gently sync matching items.
  if (existing !== undefined && (existing.source === "user" || existing.source === "mcp") && existing.items.length > 0) {
    const byKey = new Map<string, CoreChecklistItem>();
    for (const item of nativeItems) {
      const key = normalizeMatchKey(item.text);
      if (key) byKey.set(key, item);
    }
    let changed = false;
    const merged = existing.items.map((step) => {
      const hit = byKey.get(normalizeMatchKey(step.text));
      if (hit === undefined) return step;
      const nextStatus = normalizeChecklistStatus(hit.status, step.status);
      // Never regress a user-checked or explicitly blocked/skipped step from a coarser native event.
      if (step.status === nextStatus || step.status === "blocked" || step.status === "skipped") return step;
      changed = true;
      return { ...step, status: nextStatus, updatedAt: now };
    });
    if (!changed) return existing;
    const version = existing.version + 1;
    return {
      ...existing,
      items: merged,
      version,
      agentSyncedVersion: version,
      updatedAt: now,
    };
  }

  // Native (or empty) checklist: replace while keeping stable ids for matching text.
  const previousIds = new Map<string, string>();
  if (existing !== undefined) {
    for (const step of existing.items) {
      previousIds.set(normalizeMatchKey(step.text), step.id);
    }
  }
  const items: ChecklistStep[] = [];
  for (let i = 0; i < nativeItems.length && items.length < CHECKLIST_MAX_ITEMS; i += 1) {
    const raw = nativeItems[i];
    if (raw === undefined) continue;
    const text = clip(raw.text, CHECKLIST_MAX_TEXT);
    if (!text) continue;
    const key = normalizeMatchKey(text);
    const id = (typeof raw.id === "string" && raw.id.trim() ? clip(raw.id, 64) : undefined)
      ?? previousIds.get(key)
      ?? makeId(i);
    const status = normalizeChecklistStatus(raw.status, "pending");
    items.push({ id, text, status, owner: "agent", updatedAt: now });
  }
  if (items.length === 0) return existing;

  const unchanged =
    existing !== undefined &&
    existing.source === "native" &&
    existing.items.length === items.length &&
    existing.items.every((step, i) => step.text === items[i]?.text && step.status === items[i]?.status);
  if (unchanged) return existing;

  const version = (existing?.version ?? 0) + 1;
  return {
    chatId,
    title: existing?.title || "Checklist",
    items,
    source: "native",
    version,
    agentSyncedVersion: version,
    ...(existing?.autoTrack !== undefined ? { autoTrack: existing.autoTrack } : {}),
    updatedAt: now,
  };
}

// ---- Markdown import / export & fenced block parsing -------------------------------------------

function statusMarker(status: ChecklistStatus): string {
  switch (status) {
    case "completed":
      return "x";
    case "in_progress":
      return "/";
    case "blocked":
      return "!";
    case "skipped":
      return "-";
    default:
      return " ";
  }
}

function markerToStatus(marker: string): ChecklistStatus {
  const m = marker.trim().toLowerCase();
  if (m === "x") return "completed";
  if (m === "/" || m === "~") return "in_progress";
  if (m === "!") return "blocked";
  if (m === "-") return "skipped";
  return "pending";
}

/** Renders a checklist as clean Markdown (for export, handoff, or prompt context). */
export function exportChecklistMarkdown(checklist: ChatChecklist): string {
  const lines: string[] = [];
  if (checklist.title.trim()) lines.push(`# ${checklist.title.trim()}`);
  let currentGroup: string | undefined;
  for (const item of checklist.items) {
    if (item.group !== currentGroup) {
      currentGroup = item.group;
      if (currentGroup !== undefined && currentGroup !== "") {
        if (lines.length > 0) lines.push("");
        lines.push(`## ${currentGroup}`);
      }
    }
    const suffix = item.note ? ` — ${item.note}` : "";
    lines.push(`- [${statusMarker(item.status)}] ${item.text}${suffix}`);
  }
  return lines.join("\n");
}

export interface ParsedChecklistBlock {
  title?: string;
  items: ChecklistStepInput[];
}

/**
 * Parses markdown checklist lines (`- [ ]`, `- [/]`, `- [x]`, `- [!]`, `- [-]`,
 * optional `# Title` and `## Section` headers, or plain bullet/numbered lines
 * when `loose` is true for user paste).
 */
export function parseMarkdownChecklistInput(text: string, loose = true): ParsedChecklistBlock {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let title: string | undefined;
  let group: string | undefined;
  const items: ChecklistStepInput[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (h1?.[1] && items.length === 0 && title === undefined) {
      title = clip(h1[1], CHECKLIST_MAX_TITLE);
      continue;
    }

    const h2 = /^#{2,4}\s+(.+)$/.exec(trimmed);
    if (h2?.[1]) {
      group = clip(h2[1], CHECKLIST_MAX_GROUP);
      continue;
    }

    const checkbox = /^(?:[-*+]|\d+[.)])\s+\[([ xX/~!\-])\]\s+(.+)$/.exec(trimmed);
    if (checkbox?.[1] !== undefined && checkbox[2] !== undefined) {
      const { stepText, note } = splitInlineNote(checkbox[2]);
      if (stepText) {
        items.push({
          text: stepText,
          status: markerToStatus(checkbox[1]),
          ...(group !== undefined ? { group } : {}),
          ...(note !== undefined ? { note } : {}),
        });
      }
      continue;
    }

    if (loose) {
      const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(trimmed);
      const plain = bullet?.[1] ?? trimmed;
      const { stepText, note } = splitInlineNote(plain);
      if (stepText) {
        items.push({
          text: stepText,
          status: "pending",
          ...(group !== undefined ? { group } : {}),
          ...(note !== undefined ? { note } : {}),
        });
      }
    }
  }

  return { ...(title !== undefined ? { title } : {}), items };
}

function splitInlineNote(raw: string): { stepText: string; note?: string } {
  const sep = raw.indexOf(" :: ");
  if (sep > 0) {
    const stepText = clip(raw.slice(0, sep), CHECKLIST_MAX_TEXT);
    const note = clip(raw.slice(sep + 4), CHECKLIST_MAX_NOTE);
    return { stepText, ...(note ? { note } : {}) };
  }
  return { stepText: clip(raw, CHECKLIST_MAX_TEXT) };
}

const FENCED_CHECKLIST_RE = /```klein-checklist[^\n]*\n([\s\S]*?)```/gi;

/**
 * Extracts the latest explicit ```` ```klein-checklist ```` block from an
 * assistant reply. Normal markdown checklists in prose are intentionally left
 * untouched so replies aren't misread as task state updates.
 */
export function parseChecklistBlocks(text: string): ParsedChecklistBlock | undefined {
  let lastBody: string | undefined;
  FENCED_CHECKLIST_RE.lastIndex = 0;
  for (let match = FENCED_CHECKLIST_RE.exec(text); match !== null; match = FENCED_CHECKLIST_RE.exec(text)) {
    if (match[1] !== undefined) lastBody = match[1];
  }
  if (lastBody === undefined) return undefined;
  const parsed = parseMarkdownChecklistInput(lastBody, false);
  return parsed.items.length > 0 ? parsed : undefined;
}

/**
 * Builds the concise prompt prefix injected ahead of a user's turn when:
 * 1. The provider has no `klein-checklist` MCP server (e.g. Cursor or remote)
 *    and a checklist exists or auto-tracking is enabled, OR
 * 2. The user created/edited the checklist in Klein's UI since the agent last
 *    saw it, so even MCP-enabled agents immediately see user changes.
 */
export function formatChecklistForPrompt(
  checklist: ChatChecklist | undefined,
  options: { hasMcp: boolean; forceInline?: boolean },
): string | undefined {
  const hasItems = checklist !== undefined && checklist.items.length > 0;
  const userEdited = checklist !== undefined && checklist.version > checklist.agentSyncedVersion;

  if (options.hasMcp && !options.forceInline) {
    if (!userEdited) return undefined;
    if (!hasItems) {
      return [
        "<klein-checklist-update>",
        "The user cleared the chat's checklist in Klein.",
        "</klein-checklist-update>",
      ].join("\n");
    }
    return [
      "<klein-checklist-update>",
      "The user updated this chat's checklist in Klein. Keep it in sync with the klein-checklist tools (`checklist_update` / `checklist_set`) as you work:",
      exportChecklistMarkdown(checklist),
      "</klein-checklist-update>",
    ].join("\n");
  }

  // Non-MCP path (Cursor, remote sessions, etc.)
  const shouldInject = hasItems || checklist?.autoTrack === true || options.forceInline === true;
  if (!shouldInject) return undefined;

  const lines: string[] = [
    "<klein-checklist>",
    hasItems
      ? "Current checklist for this chat:"
      : "Track your multi-step progress in Klein's live checklist.",
  ];
  if (hasItems) lines.push(exportChecklistMarkdown(checklist));
  lines.push(
    "To update the checklist in Klein, include a fenced ```klein-checklist``` block with `# Title` (optional), `## Section` (optional), and `- [ ]` (pending), `- [/]` (in progress), `- [x]` (completed), `- [!]` (blocked) lines.",
    "</klein-checklist>",
  );
  return lines.join("\n");
}

// How the prompts Klein writes for a checklist end, which also tells them from what the user typed.
const PLAN_WITH_TOOL =
  "Use the `checklist_set` tool (from klein-checklist) to create the checklist with concise steps, optional sections, and relevant file paths.";
const PLAN_AS_TEXT =
  "Output the checklist inside a fenced ```klein-checklist``` block using `# Title`, optional `## Section` headings, and `- [ ]` items so Klein tracks it live.";
const HANDOFF_END = "Update each checklist step as you work through it.";

/** Builds a clean prompt to ask ANY provider to plan/populate a checklist. */
export function planChecklistPrompt(goal: string, options: { hasMcp: boolean }): string {
  const trimmed = goal.trim();
  const taskLine = trimmed
    ? `Break down this goal into a clear, actionable checklist before implementing: ${trimmed}`
    : "Create a clear, actionable step-by-step checklist for our current task in this chat before proceeding.";
  if (options.hasMcp) {
    return `${taskLine}\n\n${PLAN_WITH_TOOL}`;
  }
  return [
    taskLine,
    "",
    PLAN_AS_TEXT,
  ].join("\n");
}

/** Whether Klein wrote this prompt for one of the checklist's buttons or `/checklist`, rather than the user. */
export function isChecklistPrompt(text: string): boolean {
  return [PLAN_WITH_TOOL, PLAN_AS_TEXT, HANDOFF_END].some((ending) => text.endsWith(ending));
}

/** Builds a handoff prompt carrying remaining checklist items to another agent/provider. */
export function handoffChecklistPrompt(checklist: ChatChecklist): string {
  const remaining = checklist.items.filter((item) => item.status !== "completed" && item.status !== "skipped");
  const lines: string[] = [
    `Continue working on "${checklist.title || "Checklist"}" from the remaining checklist items below:`,
    "",
  ];
  const target = remaining.length > 0 ? remaining : checklist.items;
  let currentGroup: string | undefined;
  for (const item of target) {
    if (item.group !== currentGroup) {
      currentGroup = item.group;
      if (currentGroup) lines.push(`## ${currentGroup}`);
    }
    const suffix = item.note ? ` — ${item.note}` : "";
    lines.push(`- [${statusMarker(item.status)}] ${item.text}${suffix}`);
  }
  lines.push("", HANDOFF_END);
  return lines.join("\n");
}

/** Starter checklist templates users can apply in one click. */
export interface ChecklistTemplate {
  id: string;
  label: string;
  title: string;
  items: readonly ChecklistStepInput[];
}

export const CHECKLIST_TEMPLATES: readonly ChecklistTemplate[] = [
  {
    id: "feature",
    label: "Feature build",
    title: "Feature implementation",
    items: [
      { text: "Explore relevant files and clarify scope", group: "Plan" },
      { text: "Implement core changes", group: "Build" },
      { text: "Add or update unit tests", group: "Verify" },
      { text: "Run typecheck, build, and test suite", group: "Verify" },
    ],
  },
  {
    id: "bugfix",
    label: "Bug investigation",
    title: "Bug fix",
    items: [
      { text: "Reproduce the issue and locate root cause", group: "Investigate" },
      { text: "Implement minimal fix", group: "Fix" },
      { text: "Add regression test covering the failure", group: "Verify" },
      { text: "Verify full test suite passes", group: "Verify" },
    ],
  },
  {
    id: "review",
    label: "Code review",
    title: "Code review",
    items: [
      { text: "Check correctness, edge cases, and error handling", group: "Review" },
      { text: "Check security, permissions, and input validation", group: "Review" },
      { text: "Verify tests and build pass", group: "Verify" },
      { text: "Summarize findings and suggested fixes", group: "Report" },
    ],
  },
];

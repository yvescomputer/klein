// What the approval and question panels offer, and what each choice answers.
import type { PermissionMode, PermissionQuestion, PermissionRequest, PermissionResponse } from "@klein-kit/core";
import { MODE_OPTIONS, modeLabel } from "../shared/chat-modes.js";
import { shortPath } from "../renderer/workgroups.js";
import type { PathBase } from "../renderer/workgroups.js";

/**
 * The approval's question in words. Some agents ask in a sentence ("Allow
 * Codex to run this command?"); others give only their tool's name.
 */
export function approvalTitle(request: PermissionRequest, base: PathBase): string {
  const title = request.title.trim();
  if (/\s/.test(title)) return title;
  const name = title.replace(/^mcp__(.+?)__(.+)$/, (_, server: string, tool: string) => `${server} · ${tool.replace(/_/g, " ")}`);
  const files = [...new Set((request.changes ?? []).map((change) => shortPath(change.path, base)))];
  switch (request.kind) {
    case "shell":
      return "Run this command?";
    case "file_edit":
      return files.length === 1 ? `Edit ${files[0]}?` : files.length > 1 ? `Edit ${files.length} files?` : `Allow ${name}?`;
    case "file_read":
      return `Let ${name} read this?`;
    case "network":
      return `Let ${name} go online?`;
    case "mcp":
      return `Use ${name}?`;
    default:
      return `Allow ${name}?`;
  }
}

export interface ApprovalChoice {
  label: string;
  /** "reason" opens a box for what to tell the agent instead. */
  response: PermissionResponse | "reason";
  /** How the transcript records it; nothing for a plain Yes, which the tool's own row says. */
  answer: string | undefined;
  tone: "allow" | "deny";
  /** The letter that picks it, besides its number. */
  key: string;
}

export function approvalChoices(request: PermissionRequest, agent: string): ApprovalChoice[] {
  const choices: ApprovalChoice[] = [{ label: "Yes", response: { behavior: "allow", scope: "once" }, answer: undefined, tone: "allow", key: "y" }];
  // A one-tap "always" would skip what the agent needs from the user.
  if (!request.requiresUserInteraction) {
    choices.push({
      label: "Yes, and don't ask again for this in this chat",
      response: { behavior: "allow", scope: "session" },
      answer: "Allowed for this chat",
      tone: "allow",
      key: "a",
    });
  }
  choices.push({ label: `No, and tell ${agent} what to do instead`, response: "reason", answer: "Denied", tone: "deny", key: "n" });
  return choices;
}

export interface QuestionChoice {
  label: string;
  description?: string;
  kind: "option" | "other" | "skip";
}

export function questionChoices(question: PermissionQuestion): QuestionChoice[] {
  const choices: QuestionChoice[] = question.options.map((option) => ({
    label: option.label,
    ...(option.description ? { description: option.description } : {}),
    kind: "option" as const,
  }));
  if (question.allowOther && question.options.length > 0) choices.push({ label: "Type something else…", kind: "other" });
  if (question.optional) choices.push({ label: "Skip", kind: "skip" });
  return choices;
}

/** Why a typed answer can't be sent, if it can't. */
export function typedProblem(question: PermissionQuestion, text: string): string | undefined {
  const value = text.trim();
  if (value === "") return question.optional ? undefined : "Type an answer, or esc to decline";
  if (question.numeric === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) return "That needs a number";
  if (question.numeric === "integer" && !Number.isInteger(number)) return "That needs a whole number";
  return undefined;
}

/** A question with nothing to pick from is answered by typing. */
export function typedOnly(question: PermissionQuestion): boolean {
  return question.options.length === 0;
}

export const MODE_INFO: Record<PermissionMode, { label: string; detail: string }> = {
  ask: { label: modeLabel("ask"), detail: "Approval required for edits and commands" },
  "accept-edits": { label: modeLabel("accept-edits"), detail: "Asks first if risky" },
  "full-auto": { label: modeLabel("full-auto"), detail: "Runs without approval" },
  "read-only": { label: modeLabel("read-only"), detail: "Changes blocked" },
};

export function nextMode(mode: PermissionMode, allowed: readonly PermissionMode[] | undefined): PermissionMode {
  const usable: PermissionMode[] = MODE_OPTIONS.map((entry) => entry.value).filter((value) => allowed?.includes(value) ?? true);
  if (!usable.length) return mode;
  const index = usable.indexOf(mode);
  return usable[(index + 1) % usable.length] ?? mode;
}

import type { PermissionMode } from "@klein-kit/core";

/** The user-facing choices. The protocol also carries stricter policies for existing sessions and hosts. */
export const MODE_OPTIONS = [
  { value: "accept-edits", label: "Auto", command: "auto" },
  { value: "full-auto", label: "Full access", command: "full-access" },
] as const;
export type ChatMode = (typeof MODE_OPTIONS)[number]["value"];

export function defaultChatMode(mode: unknown): ChatMode {
  return mode === "full-auto" ? "full-auto" : "accept-edits";
}

export function modeLabel(mode: PermissionMode): string {
  return MODE_OPTIONS.find((entry) => entry.value === mode)?.label ?? "Restricted";
}

/** Also accept the two wire IDs so existing scripts keep working. */
export function parseChatMode(text: string): ChatMode | undefined {
  const command = text.trim().toLowerCase().replace(/\s+/g, "-");
  return MODE_OPTIONS.find((entry) => entry.command === command || entry.value === command)?.value;
}

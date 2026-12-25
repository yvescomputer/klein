import { SUPPORT_EMAIL } from "./ipc.js";
import { REPOSITORY_URL } from "./releases.js";

export function supportVersion(value: unknown): string {
  return typeof value === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:next|alpha|beta|rc)\.\d{1,8})?$/.test(value) ? value : "unknown";
}

export function supportPlatform(platform?: string): string {
  return platform === "darwin" ? "macOS" : platform === "linux" ? "Linux" : platform === "win32" ? "Windows" : "unknown";
}

// Mirror the bug form in Markdown so the draft also works when the default
// branch doesn't have bug.yml. URLs can appear in browser history. Only
// include the same allowlisted version and platform shown in Diagnostics.
export function issueDraftUrl(version: string, platform: string): string {
  const system = supportPlatform(platform);
  const draft = new URL(`${REPOSITORY_URL}/issues/new`);
  draft.searchParams.set("title", `[${system}] `);
  draft.searchParams.set("body", [
    `<!-- Use invented examples. Keep private data, logs and credentials out of reports. Email ${SUPPORT_EMAIL} for security or privacy concerns. -->`,
    "### Klein version and platform",
    `${supportVersion(version)} on ${system}`,
    "### Where did it happen?\n",
    "### Steps to reproduce",
    "1. ",
    "### What did you expect?\n",
    "### What happened instead?",
    "",
  ].join("\n\n"));
  return draft.href;
}

import type { FileDiffStatus } from "../shared/ipc.js";
import type { TimelineItem } from "./timeline.js";

/** One file a chat's turns changed, summed over every turn that touched it. */
export interface ChatFile {
  path: string;
  /** "added" when the chat created it, whatever later turns did to it. */
  status: FileDiffStatus;
  additions: number;
  deletions: number;
}

/**
 * Every file the chat's changes cards list, newest touch first. A file the
 * chat created stays "added" through later edits, and one it created and then
 * deleted drops out. Reverted turns count for nothing.
 */
export function chatFiles(items: readonly TimelineItem[]): ChatFile[] {
  const files = new Map<string, ChatFile>();
  for (const item of items) {
    if (item.kind !== "changes" || item.reverted === true) continue;
    for (const file of item.files) {
      const before = files.get(file.path);
      files.delete(file.path);
      if (before?.status === "added" && file.status === "deleted") continue;
      files.set(file.path, {
        path: file.path,
        status: before?.status === "added" ? "added" : file.status,
        additions: (before?.additions ?? 0) + file.additions,
        deletions: (before?.deletions ?? 0) + file.deletions,
      });
    }
  }
  return [...files.values()].reverse();
}

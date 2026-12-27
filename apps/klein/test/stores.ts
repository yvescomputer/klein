import { rmSync } from "node:fs";
import { WorkspaceStore as Workspace } from "../src/main/store.js";
import { TimelineStore as Timelines } from "../src/main/timelines.js";

const opened = new Set<{ close(): void }>();

export class WorkspaceStore extends Workspace {
  constructor(...args: ConstructorParameters<typeof Workspace>) {
    super(...args);
    opened.add(this);
  }
}

export class TimelineStore extends Timelines {
  constructor(...args: ConstructorParameters<typeof Timelines>) {
    super(...args);
    opened.add(this);
  }
}

/** Windows can't remove a folder while a database in it is open. */
export function closeStores(): void {
  for (const store of opened) store.close();
  opened.clear();
}

/** A test's profile, gone with every store opened in it. */
export function removeProfile(dir: string): void {
  closeStores();
  rmSync(dir, { recursive: true, force: true });
}

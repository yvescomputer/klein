import type { Project } from "../shared/ipc.js";
import { projectFamilies } from "../shared/project-families.js";

/*
 * One folder cloned on this computer and on a server is one group of tabs:
 * the sidebar, collapsing and pinning all go by the family's
 * head (shared/project-families.ts), while each tab keeps its own project,
 * the folder on the machine it runs on. The app hands over its projects as
 * they change; everything that groups tabs asks groupOf.
 */

let grouped: readonly Project[] | undefined;
let heads: ReadonlyMap<string, string> = new Map();

/** The window's projects, as they are now. Cheap to call on every render. */
export function setGroupedProjects(projects: readonly Project[]): void {
  if (projects === grouped) return;
  grouped = projects;
  heads = projectFamilies(projects);
}

/** The project whose group `projectId`'s chats are listed in: itself, unless it is one of a family. */
export function groupOf(projectId: string): string {
  return heads.get(projectId) ?? projectId;
}

/** The families in effect, member to head. */
export function projectGroups(): ReadonlyMap<string, string> {
  return heads;
}

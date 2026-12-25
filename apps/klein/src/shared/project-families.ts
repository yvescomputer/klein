import type { Project, RepoIdentity } from "./ipc.js";

/** The folder's own name: the last part of its path, on either kind of machine. */
export function folderName(path: string): string {
  const parts = path.split(/[/\\]+/).filter(Boolean);
  return (parts[parts.length - 1] ?? path).toLowerCase();
}

/** Clones of one repository: a remote in common, or the same first commit. */
export function sameRepo(a: RepoIdentity, b: RepoIdentity): boolean {
  return a.remotes.some((remote) => b.remotes.includes(remote)) || a.roots.some((root) => b.roots.includes(root));
}

/**
 * Projects that are one folder on several machines: the same folder name and
 * a clone of the same repository, at most one per machine. Each such member
 * maps to the family's head, the one the sidebar shows: the folder on this
 * computer, else the one opened last. Projects on their own are left out.
 */
export function projectFamilies(projects: readonly Project[]): Map<string, string> {
  const order = [...projects].sort(
    (a, b) =>
      Number(a.connectionId !== undefined) - Number(b.connectionId !== undefined) ||
      b.lastOpenedAt - a.lastOpenedAt ||
      a.createdAt - b.createdAt,
  );
  const families: Project[][] = [];
  for (const project of order) {
    const repo = project.repo;
    if (repo === undefined) continue;
    const name = folderName(project.path);
    const family = families.find(
      (members) =>
        folderName(members[0]!.path) === name &&
        !members.some((member) => member.connectionId === project.connectionId) &&
        members.some((member) => sameRepo(member.repo!, repo)),
    );
    if (family) family.push(project);
    else families.push([project]);
  }
  const heads = new Map<string, string>();
  for (const members of families) {
    if (members.length < 2) continue;
    for (const member of members) heads.set(member.id, members[0]!.id);
  }
  return heads;
}

/** The project on `connectionId` (undefined: this computer) in `projectId`'s family. */
export function familyMemberOn(
  projects: readonly Project[],
  families: ReadonlyMap<string, string>,
  projectId: string,
  connectionId: string | undefined,
): Project | undefined {
  const head = families.get(projectId);
  if (head === undefined) return undefined;
  return projects.find((project) => families.get(project.id) === head && project.connectionId === connectionId);
}

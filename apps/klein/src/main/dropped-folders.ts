import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { DroppedFolder } from "../shared/ipc.js";

/** `path` as seen from `dir`, when it is somewhere inside it. */
function within(dir: string, path: string): string | undefined {
  const inside = relative(dir, path);
  return inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? undefined : inside;
}

const real = (path: string) => realpath(path).catch(() => path);

/**
 * How a message should name folders dropped on it. One inside `dir`, where the
 * agent works, is named from there, as the `@` menu does; any other by its full
 * path, which gives the agent no access it doesn't have.
 *
 * A chat in a worktree works on a copy of `project`, which is the one the user
 * sees in a file manager: a folder of the project means the copy's, if it has it.
 */
export async function placeFolders(paths: readonly string[], dir?: string, project?: string): Promise<DroppedFolder[]> {
  return Promise.all(paths.map(async (path) => {
    if (dir !== undefined) {
      const inside = within(dir, path) ?? within(await real(dir), await real(path)) ?? await inCopy(path, dir, project);
      if (inside !== undefined) return { path: `${inside.split(sep).join("/")}/`, inside: true };
    }
    return { path: path.endsWith(sep) ? path : `${path}${sep}`, inside: false };
  }));
}

async function inCopy(path: string, dir: string, project: string | undefined): Promise<string | undefined> {
  if (project === undefined || project === dir) return undefined;
  const inside = within(project, path) ?? within(await real(project), await real(path));
  if (inside === undefined) return undefined;
  const copy = await stat(join(dir, inside)).catch(() => undefined);
  return copy?.isDirectory() ? inside : undefined;
}

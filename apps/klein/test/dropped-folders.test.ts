import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { placeFolders } from "../src/main/dropped-folders.js";

let root: string;
const at = (...parts: string[]) => join(root, ...parts);

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "klein-dropped-")));
  for (const dir of ["app/src/deep files", "app/..notes", "app/only here", "app-two", "copy/src"]) {
    await mkdir(at(...dir.split("/")), { recursive: true });
  }
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe("placeFolders", () => {
  it("names a folder of the chat's from there, as @ does", async () => {
    expect(await placeFolders([at("app", "src"), at("app", "src", "deep files"), at("app", "..notes")], at("app"))).toEqual([
      { path: "src/", inside: true },
      { path: "src/deep files/", inside: true },
      { path: "..notes/", inside: true },
    ]);
  });

  it("gives any other folder's full path, the chat's own included", async () => {
    expect(await placeFolders([at("app-two"), at("app"), root], at("app"))).toEqual([
      { path: at("app-two") + sep, inside: false },
      { path: at("app") + sep, inside: false },
      { path: root + sep, inside: false },
    ]);
    expect(await placeFolders([at("app", "src")])).toEqual([{ path: at("app", "src") + sep, inside: false }]);
  });

  it("knows a folder of the chat's reached through a link", async () => {
    // Windows needs a junction where it won't let anyone make a link.
    await symlink(at("app"), at("link"), "junction");
    expect(await placeFolders([at("app", "src")], at("link"))).toEqual([{ path: "src/", inside: true }]);
    expect(await placeFolders([at("link", "src")], at("app"))).toEqual([{ path: "src/", inside: true }]);
  });

  it("means the worktree's copy of a project folder, when it has one", async () => {
    expect(await placeFolders([at("app", "src"), at("app", "only here"), at("copy", "src")], at("copy"), at("app"))).toEqual([
      { path: "src/", inside: true },
      { path: at("app", "only here") + sep, inside: false },
      { path: "src/", inside: true },
    ]);
  });
});

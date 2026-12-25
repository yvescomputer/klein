import { describe, expect, it } from "vitest";
import { checkProjectChanges } from "../src/main/project-changes.js";
import type { Project } from "../src/shared/ipc.js";

function project(extra: Partial<Project> = {}): Project {
  return { id: "p1", path: "/work/app", name: "app", color: "blue", createdAt: 0, lastOpenedAt: 0, ...extra };
}

const noImages = () => Promise.reject(new Error("no image expected"));

describe("checkProjectChanges", () => {
  it("keeps each additional folder once, tidied, without the project's own", async () => {
    const checked = await checkProjectChanges(
      project(),
      { additionalFolders: ["/work/lib/", "/work/app", "/work/lib", "/work/x/../docs", "/"] },
      noImages,
      "linux",
    );
    expect(checked.additionalFolders).toEqual(["/work/lib", "/work/docs", "/"]);
  });

  it("refuses relative folders and anything that isn't a list of paths", async () => {
    await expect(checkProjectChanges(project(), { additionalFolders: ["lib"] }, noImages, "linux")).rejects.toThrow(
      /full path/,
    );
    await expect(checkProjectChanges(project(), { additionalFolders: "/lib" }, noImages, "linux")).rejects.toThrow();
    await expect(checkProjectChanges(project(), { additionalFolders: [1] }, noImages, "linux")).rejects.toThrow();
  });

  it("reads a remote project's folders as the server's POSIX paths", async () => {
    const remote = project({ connectionId: "srv" });
    const checked = await checkProjectChanges(remote, { additionalFolders: ["/srv/lib/"] }, noImages, "win32");
    expect(checked.additionalFolders).toEqual(["/srv/lib"]);
    await expect(checkProjectChanges(remote, { additionalFolders: ["C:\\lib"] }, noImages, "win32")).rejects.toThrow();
  });

  it("takes Windows folders on Windows, drive roots left whole", async () => {
    const checked = await checkProjectChanges(
      project({ path: "C:\\work\\app" }),
      { additionalFolders: ["D:\\", "C:\\work\\lib\\", "C:\\work\\app\\"] },
      noImages,
      "win32",
    );
    expect(checked.additionalFolders).toEqual(["D:\\", "C:\\work\\lib"]);
  });

  it("checks colors and symbols, and keeps a new image through saveImage", async () => {
    expect(await checkProjectChanges(project(), { color: "teal", icon: { kind: "symbol", name: "rocket" } }, noImages)).toEqual({
      color: "teal",
      icon: { kind: "symbol", name: "rocket" },
    });
    await expect(checkProjectChanges(project(), { color: "plaid" }, noImages)).rejects.toThrow();
    await expect(checkProjectChanges(project(), { icon: { kind: "symbol", name: "skull" } }, noImages)).rejects.toThrow();

    const saved: string[] = [];
    const checked = await checkProjectChanges(project(), { icon: { kind: "image", data: "data:image/png;base64,AA==" } }, async (data) => {
      saved.push(data);
      return "new.png";
    });
    expect(saved).toEqual(["data:image/png;base64,AA=="]);
    expect(checked.icon).toEqual({ kind: "image", file: "new.png" });
    expect((await checkProjectChanges(project(), { icon: null }, noImages)).icon).toBeNull();
  });

  it("only lets an image file through that is the project's own already", async () => {
    const own = project({ icon: { kind: "image", file: "mine.png" } });
    expect((await checkProjectChanges(own, { icon: { kind: "image", file: "mine.png" } }, noImages)).icon).toBe(own.icon);
    await expect(checkProjectChanges(own, { icon: { kind: "image", file: "../../etc.png" } }, noImages)).rejects.toThrow();
  });
});

describe("commands allowed without asking", () => {
  const allowed = { id: "p", path: "/p", name: "p", color: "blue", createdAt: 0, lastOpenedAt: 0, allowedCommands: ["pnpm test", "pnpm lint"] } as const;
  const check = (allowedCommands: unknown) =>
    checkProjectChanges({ ...allowed, allowedCommands: [...allowed.allowedCommands] }, { allowedCommands }, async () => "");
  it("can be taken back in settings, but never added there", async () => {
    expect(await check(["pnpm lint"])).toEqual({ allowedCommands: ["pnpm lint"] });
    expect(await check([])).toEqual({ allowedCommands: [] });
    await expect(check(["pnpm test", "git push"])).rejects.toThrow("from an approval");
    await expect(check("pnpm test")).rejects.toThrow("from an approval");
  });
});

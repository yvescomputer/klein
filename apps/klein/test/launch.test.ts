import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { folderArgs, parseCommandLine, cliArgs } from "../src/main/launch.js";

const root = mkdtempSync(join(tmpdir(), "klein-launch-"));
const repo = join(root, "repo");
mkdirSync(repo);
writeFileSync(join(root, "notes.txt"), "");

describe("folderArgs", () => {
  it("resolves relative folders against the launch directory", () => {
    expect(folderArgs(["/opt/Klein/klein", "."], repo)).toEqual([repo]);
    expect(folderArgs(["/opt/Klein/klein", "repo"], root)).toEqual([repo]);
  });

  it("skips the app path under `electron .`, even behind added switches", () => {
    expect(folderArgs(["electron", ".", "repo"], root, root)).toEqual([repo]);
    expect(folderArgs(["electron", "--allow-file-access-from-files", ".", "repo"], root, root)).toEqual([repo]);
  });

  it("drops switches, files, missing paths and duplicates", () => {
    const argv = ["klein", "--enable-wayland-ime", "notes.txt", "missing", "repo", "./repo", "%F"];
    expect(folderArgs(argv, root)).toEqual([repo]);
  });

  it("accepts file:// URIs and ~", () => {
    expect(folderArgs(["klein", pathToFileURL(repo).href], "/")).toEqual([repo]);
    expect(folderArgs(["klein", "~"], "/")).toEqual([homedir()]);
  });
});

describe("parseCommandLine", () => {
  it("opens folders as absolute paths, once each", () => {
    expect(parseCommandLine(["."], repo)).toEqual({ kind: "open", folders: [repo], switches: [], foreground: false, notes: [] });
    expect(parseCommandLine(["repo", "./repo", root], root)).toMatchObject({ folders: [repo, root] });
    expect(parseCommandLine([], root)).toMatchObject({ kind: "open", folders: [] });
  });

  it("leaves `serve` and everything after it to the server", () => {
    expect(parseCommandLine(["serve", "--port", "1", "."], root)).toEqual({ kind: "serve", args: ["--port", "1", "."] });
    // Only as the command: a folder after it is a folder.
    mkdirSync(join(root, "serve"), { recursive: true });
    expect(parseCommandLine([".", "serve"], root)).toMatchObject({ kind: "open", folders: [root, join(root, "serve")] });
    expect(parseCommandLine(["./serve"], root)).toMatchObject({ kind: "open", folders: [join(root, "serve")] });
  });

  it("reports what it can't open instead of starting Klein for nothing", () => {
    expect(parseCommandLine(["missing"], root)).toEqual({ kind: "error", message: "no such folder: missing" });
    expect(parseCommandLine(["repo", "notes.txt"], root)).toMatchObject({ kind: "error", message: expect.stringContaining("notes.txt is not a folder") });
  });

  it("takes its own options and hands other switches to Klein", () => {
    expect(parseCommandLine(["--help", "missing"], root)).toEqual({ kind: "help" });
    expect(parseCommandLine(["help"], root)).toEqual({ kind: "help" });
    expect(parseCommandLine(["-v"], root)).toEqual({ kind: "version" });
    expect(parseCommandLine(["--foreground", "--ozone-platform=x11", "repo"], root)).toEqual({
      kind: "open",
      folders: [repo],
      switches: ["--ozone-platform=x11"],
      foreground: true,
      notes: [],
    });
  });

  it("explains that there is only one window", () => {
    const command = parseCommandLine(["--new-window", "repo", "--new-window"], root);
    expect(command).toMatchObject({ kind: "open", folders: [repo], switches: [] });
    expect(command.kind === "open" && command.notes).toEqual([expect.stringContaining("single window")]);
  });

  it("reads everything after -- as folders", () => {
    mkdirSync(join(root, "-dash"), { recursive: true });
    expect(parseCommandLine(["--", "-dash"], root)).toMatchObject({ kind: "open", folders: [join(root, "-dash")], switches: [] });
  });
});

describe("cliArgs", () => {
  it("finds `klein serve` and `klein chat` that reached the app itself", () => {
    expect(cliArgs(["/opt/Klein/klein", "serve", "--local"])).toEqual(["serve", "--local"]);
    expect(cliArgs(["electron", root, "serve"], root)).toEqual(["serve"]);
    expect(cliArgs(["/home/a/Klein.AppImage", "chat", "-a", "codex"])).toEqual(["chat", "-a", "codex"]);
  });

  it("leaves ordinary launches alone", () => {
    expect(cliArgs(["/opt/Klein/klein"])).toBeUndefined();
    expect(cliArgs(["/opt/Klein/klein", "repo", "serve"])).toBeUndefined();
    expect(cliArgs(["electron", root, repo], root)).toBeUndefined();
    expect(cliArgs(["/opt/Klein/klein", "--enable-logging", "%U"])).toBeUndefined();
  });
});

describe("parseCommandLine links", () => {
  it("passes klein:// links on to Klein, beside folders", () => {
    expect(parseCommandLine(["klein://chat/abc?server=attic", "repo"], root)).toMatchObject({
      kind: "open",
      folders: [repo],
      links: ["klein://chat/abc?server=attic"],
    });
    expect(parseCommandLine(["repo"], root)).not.toHaveProperty("links");
  });
});

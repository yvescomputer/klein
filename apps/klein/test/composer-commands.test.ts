import { describe, expect, it } from "vitest";
import type { CustomCommand } from "../src/shared/ipc.js";
import {
  activeToken,
  compact,
  customCommandName,
  findCustomCommand,
  mentionFor,
  suggestionKey,
  type BuiltinCommand,
} from "../src/renderer/composer-extras.js";

const builtins: BuiltinCommand[] = [{ name: "review", description: "Review" }, { name: "run", description: "Run" }];

function command(name: string, source: CustomCommand["source"] = "project"): CustomCommand {
  return { name, source, kind: "command", readByClaude: true, body: "" };
}

describe("activeToken", () => {
  it("reads a quoted mention through its spaces", () => {
    const value = 'look at @"My Folder/a';
    expect(activeToken(value, value.length)).toEqual({ kind: "file", query: "My Folder/a", start: 8 });
  });

  it("ends a quoted mention at its closing quote", () => {
    const value = 'look at @"My Folder/a.txt" ';
    expect(activeToken(value, value.length)).toBeUndefined();
  });

  it("ends an unclosed quoted mention at the line's end", () => {
    const value = 'look at @"My Folder/a\nand then this';
    expect(activeToken(value, value.length)).toBeUndefined();
  });

  it("still reads plain mentions and leading commands", () => {
    expect(activeToken("see @src/ma", 11)).toEqual({ kind: "file", query: "src/ma", start: 4 });
    expect(activeToken("/rev", 4)).toEqual({ kind: "command", query: "rev", start: 0 });
  });
});

describe("mentionFor", () => {
  it("leaves plain paths bare", () => {
    expect(mentionFor({ path: "src/a.ts", directory: false })).toBe("@src/a.ts ");
    expect(mentionFor({ path: "src/", directory: true })).toBe("@src/");
  });

  it("quotes paths with spaces, leaving a folder's quote open", () => {
    expect(mentionFor({ path: "docs/Design Notes.md", directory: false })).toBe('@"docs/Design Notes.md" ');
    const folder = mentionFor({ path: "My Folder/", directory: true });
    expect(folder).toBe('@"My Folder/');
    // The menu stays open inside the folder.
    expect(activeToken(folder, folder.length)).toEqual({ kind: "file", query: "My Folder/", start: 0 });
  });
});

describe("custom commands beside built-ins", () => {
  it("namespaces a custom command a built-in shadows", () => {
    expect(customCommandName(command("review"), builtins)).toBe("project:review");
    expect(customCommandName(command("review", "user"), builtins)).toBe("user:review");
    expect(customCommandName(command("deploy"), builtins)).toBe("deploy");
  });

  it("finds a command by its own or its namespaced name", () => {
    const list = [command("review"), command("deploy", "user")];
    expect(findCustomCommand(list, "deploy")?.name).toBe("deploy");
    expect(findCustomCommand(list, "project:review")?.name).toBe("review");
    expect(findCustomCommand(list, "user:review")).toBeUndefined();
    expect(findCustomCommand(list, "nope")).toBeUndefined();
  });

  it("keys built-in and custom rows apart", () => {
    const builtin = suggestionKey({ kind: "builtin", command: builtins[0]! });
    const custom = suggestionKey({ kind: "custom", command: command("review"), name: "review" });
    expect(builtin).not.toBe(custom);
  });
});

describe("compact", () => {
  it("rolls over to the next unit and drops a trailing .0", () => {
    expect(compact(999)).toBe("999");
    expect(compact(1_000)).toBe("1k");
    expect(compact(1_500)).toBe("1.5k");
    expect(compact(9_960)).toBe("10k");
    expect(compact(120_400)).toBe("120k");
    expect(compact(999_600)).toBe("1M");
    expect(compact(1_000_000)).toBe("1M");
    expect(compact(1_500_000)).toBe("1.5M");
  });
});

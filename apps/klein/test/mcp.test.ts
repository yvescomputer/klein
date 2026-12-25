import { describe, expect, it } from "vitest";
import type { McpServerSetting } from "../src/shared/ipc.js";
import {
  joinCommandLine,
  mcpProblems,
  mcpServersToStart,
  quoteWord,
  splitCommandLine,
} from "../src/shared/mcp.js";

describe("splitCommandLine", () => {
  it("splits on whitespace and honours both kinds of quote", () => {
    expect(splitCommandLine("  npx -y  @scope/server --flag ")).toEqual(["npx", "-y", "@scope/server", "--flag"]);
    expect(splitCommandLine(`node '{"root": "/tmp"}'`)).toEqual(["node", '{"root": "/tmp"}']);
    expect(splitCommandLine(`"/opt/My App/server" --name "it's"`)).toEqual(["/opt/My App/server", "--name", "it's"]);
  });

  it("joins quotes inside a word and keeps empty quoted words", () => {
    expect(splitCommandLine(`--root="/my dir" ''`)).toEqual(["--root=/my dir", ""]);
    expect(splitCommandLine(`say "a \\"b\\""`)).toEqual(["say", 'a "b"']);
  });

  it("escapes spaces and quotes with a backslash but leaves Windows paths alone", () => {
    expect(splitCommandLine("/opt/My\\ App/server it\\'s")).toEqual(["/opt/My App/server", "it's"]);
    expect(splitCommandLine("C:\\tools\\server.exe --dir C:\\data")).toEqual([
      "C:\\tools\\server.exe",
      "--dir",
      "C:\\data",
    ]);
  });

  it("runs an unterminated quote to the end of the line", () => {
    expect(splitCommandLine(`node '{"a": 1`)).toEqual(["node", '{"a": 1']);
  });
});

describe("joinCommandLine", () => {
  it("quotes only the words that need it", () => {
    expect(joinCommandLine("npx", ["-y", "@scope/server"])).toBe("npx -y @scope/server");
    expect(quoteWord("")).toBe("''");
    expect(quoteWord("it's")).toBe(`'it'\\''s'`);
    expect(quoteWord("C:\\dir\\")).toBe("'C:\\dir\\'");
  });

  it("round-trips any command and arguments", () => {
    const cases: [string, string[]][] = [
      ["/opt/My App/server", ["--flag"]],
      ["node", ['{"root": "/tmp"}', "it's", "", "a\\b", "C:\\dir\\", "tab\there", 'both \' and "']],
      ["C:\\Program Files\\node.exe", ["C:\\data"]],
    ];
    for (const [command, args] of cases) {
      expect(splitCommandLine(joinCommandLine(command, args))).toEqual([command, ...args]);
    }
  });
});

const server = (partial: Partial<McpServerSetting>): McpServerSetting => ({
  name: "docs",
  command: "npx",
  args: [],
  enabled: true,
  ...partial,
});

describe("mcpProblems", () => {
  it("passes complete servers and skips disabled ones", () => {
    expect(
      mcpProblems([
        server({}),
        { name: "web", url: "https://example.com/mcp", enabled: true },
        server({ name: "", command: "", enabled: false }),
      ]),
    ).toEqual([]);
  });

  it("asks for a name, a unique name, a command and an http URL", () => {
    const problems = mcpProblems([
      server({ name: "  " }),
      server({ name: "docs" }),
      server({ name: "docs" }),
      server({ name: "blank", command: " " }),
      { name: "web", url: "", enabled: true },
      { name: "ftp", url: "ftp://example.com", enabled: true },
    ]);
    expect(problems.map(({ index, field }) => [index, field])).toEqual([
      [0, "name"],
      [2, "name"],
      [3, "command"],
      [4, "url"],
      [5, "url"],
    ]);
  });
});

describe("mcpServersToStart", () => {
  it("drops disabled, unnamed, empty and repeated servers and the enabled flag", () => {
    expect(
      mcpServersToStart([
        server({ name: " docs ", args: ["-y"] }),
        server({ name: "docs", command: "other" }),
        server({ name: "off", enabled: false }),
        server({ name: "", command: "x" }),
        server({ name: "blank", command: "" }),
        { name: "web", url: "", enabled: true },
        { name: "remote", url: "https://example.com/mcp", enabled: true },
      ]),
    ).toEqual([
      { name: "docs", command: "npx", args: ["-y"] },
      { name: "remote", url: "https://example.com/mcp" },
    ]);
  });
});

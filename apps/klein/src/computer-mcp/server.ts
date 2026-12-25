// The klein-computer MCP server, built to dist/computer-mcp.mjs. Claude Code
// or Codex starts one per chat, with Klein's own binary as plain Node
// (ELECTRON_RUN_AS_NODE=1) and the chat's bridge socket and token in its
// environment. It speaks MCP on stdio and forwards every tool call to
// Klein, which decides, asks the user and acts; this process holds no state
// and no policy of its own.

import { runStdioServer } from "@klein-kit/computer/mcp-server";

declare const KLEIN_VERSION: string;

// stdout carries protocol messages only.
const log = (line: string) => process.stderr.write(`${line}\n`);

// The agent closing our stdin, or the pipe breaking, is the end of the session.
process.stdout.on("error", () => process.exit(0));

void runStdioServer({ input: process.stdin, output: process.stdout, env: process.env, version: KLEIN_VERSION, log }).then(() =>
  process.exit(0),
);

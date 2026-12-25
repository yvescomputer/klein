// The klein-sites MCP server, built to dist/sites-mcp.mjs. Claude Code or
// Codex starts one per local chat, with Klein's own binary as plain Node
// (ELECTRON_RUN_AS_NODE=1) and the chat's bridge socket and token in its
// environment. It speaks MCP on stdio and forwards every call to Klein
// (main/sites.ts), which asks the user and publishes; this process holds no
// state of its own.

import { runStdioServer } from "@klein-kit/computer/mcp-server";
import {
  SITES_INSTRUCTIONS,
  SITES_NOT_RUNNING,
  SITES_SERVER_NAME,
  SITES_SOCKET_ENV,
  SITES_TOKEN_ENV,
  SITES_TOOLS,
} from "./tools.js";

declare const KLEIN_VERSION: string;

// stdout carries protocol messages only.
const log = (line: string) => process.stderr.write(`${line}\n`);

// The agent closing our stdin, or the pipe breaking, is the end of the session.
process.stdout.on("error", () => process.exit(0));

void runStdioServer({
  input: process.stdin,
  output: process.stdout,
  env: process.env,
  version: KLEIN_VERSION,
  log,
  server: {
    name: SITES_SERVER_NAME,
    instructions: SITES_INSTRUCTIONS,
    tools: SITES_TOOLS,
    socketEnv: SITES_SOCKET_ENV,
    tokenEnv: SITES_TOKEN_ENV,
    notRunning: SITES_NOT_RUNNING,
  },
}).then(() => process.exit(0));

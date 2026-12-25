// The klein-visualize MCP server, built to dist/visualize-mcp.mjs. Claude
// Code or Codex starts one per local chat, with Klein's own binary as plain
// Node (ELECTRON_RUN_AS_NODE=1) and the chat's bridge socket and token in its
// environment. It speaks MCP on stdio and forwards every call to Klein
// (main/visualizations.ts), which keeps the visualization; this process holds
// no state of its own.

import { fileURLToPath } from "node:url";
import { runStdioServer } from "@klein-kit/computer/mcp-server";
import {
  vizInstructions,
  VIZ_NOT_RUNNING,
  VIZ_SERVER_NAME,
  VIZ_SOCKET_ENV,
  VIZ_TOKEN_ENV,
  VIZ_TOOLS,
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
    name: VIZ_SERVER_NAME,
    instructions: vizInstructions(fileURLToPath(new URL("./skills/klein-report/SKILL.md", import.meta.url))),
    tools: VIZ_TOOLS,
    socketEnv: VIZ_SOCKET_ENV,
    tokenEnv: VIZ_TOKEN_ENV,
    notRunning: VIZ_NOT_RUNNING,
  },
}).then(() => process.exit(0));

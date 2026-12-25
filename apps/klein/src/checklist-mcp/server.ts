// The klein-checklist MCP server, built to dist/checklist-mcp.mjs. Agents on
// Linux start one per local chat with Klein's binary as plain Node
// (ELECTRON_RUN_AS_NODE=1); macOS and Windows connect directly to Klein's
// loopback HTTP MCP server in main/checklists.ts.

import { runStdioServer } from "@klein-kit/computer/mcp-server";
import {
  CHECKLIST_INSTRUCTIONS,
  CHECKLIST_NOT_RUNNING,
  CHECKLIST_SERVER_NAME,
  CHECKLIST_SOCKET_ENV,
  CHECKLIST_TOKEN_ENV,
  CHECKLIST_TOOLS,
} from "./tools.js";

declare const KLEIN_VERSION: string;

const log = (line: string) => process.stderr.write(`${line}\n`);

process.stdout.on("error", () => process.exit(0));

void runStdioServer({
  input: process.stdin,
  output: process.stdout,
  env: process.env,
  version: KLEIN_VERSION,
  log,
  server: {
    name: CHECKLIST_SERVER_NAME,
    instructions: CHECKLIST_INSTRUCTIONS,
    tools: CHECKLIST_TOOLS,
    socketEnv: CHECKLIST_SOCKET_ENV,
    tokenEnv: CHECKLIST_TOKEN_ENV,
    notRunning: CHECKLIST_NOT_RUNNING,
  },
}).then(() => process.exit(0));

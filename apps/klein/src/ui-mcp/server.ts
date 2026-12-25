// The klein-ui MCP server, built to dist/ui-mcp.mjs. Local coding agents run
// one per chat with Klein's binary as Node (ELECTRON_RUN_AS_NODE=1) and the
// chat's bridge socket and token in its environment. It speaks MCP on stdio
// and forwards every call to Klein's main process (main/live-ui.ts).

import { runStdioServer } from "@klein-kit/computer/mcp-server";
import {
  UI_INSTRUCTIONS,
  UI_NOT_RUNNING,
  UI_SERVER_NAME,
  UI_SOCKET_ENV,
  UI_TOKEN_ENV,
  UI_TOOLS,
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
    name: UI_SERVER_NAME,
    instructions: UI_INSTRUCTIONS,
    tools: UI_TOOLS,
    socketEnv: UI_SOCKET_ENV,
    tokenEnv: UI_TOKEN_ENV,
    notRunning: UI_NOT_RUNNING,
  },
}).then(() => process.exit(0));

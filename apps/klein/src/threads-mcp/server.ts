// The klein-threads MCP server, built to dist/threads-mcp.mjs. Claude Code or
// Codex starts one per chat the user started, with Klein's own binary as
// plain Node (ELECTRON_RUN_AS_NODE=1) and the chat's bridge socket and token
// in its environment. It speaks MCP on stdio and forwards every tool call to
// Klein (main/threads.ts), which decides and acts; this process holds no
// state of its own. The same bridge as klein-computer's, on its own socket.

import { runStdioServer } from "@klein-kit/computer/mcp-server";
import {
  THREAD_TOOLS,
  THREADS_INSTRUCTIONS,
  THREADS_NOT_RUNNING,
  THREADS_SERVER_NAME,
  THREADS_SOCKET_ENV,
  THREADS_TOKEN_ENV,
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
    name: THREADS_SERVER_NAME,
    instructions: THREADS_INSTRUCTIONS,
    tools: THREAD_TOOLS,
    socketEnv: THREADS_SOCKET_ENV,
    tokenEnv: THREADS_TOKEN_ENV,
    notRunning: THREADS_NOT_RUNNING,
  },
}).then(() => process.exit(0));

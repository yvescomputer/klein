// The Klein browser extension's native-messaging host, built to
// dist/browser-host.mjs. The browser starts it (through the launcher Klein
// writes when the user sets the extension up) with Klein's own binary as
// plain Node (ELECTRON_RUN_AS_NODE=1); it relays the extension's messages to
// Klein's browser socket and holds no state or policy of its own.

import { runNativeHost } from "@klein-kit/computer/browser-host";

// stdout carries the browser's framed messages only.
const log = (line: string) => process.stderr.write(`${line}\n`);

process.stdout.on("error", () => process.exit(0));

void runNativeHost({ input: process.stdin, output: process.stdout, log }).then(() => process.exit(0));

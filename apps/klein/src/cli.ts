// `klein` on PATH. Klein's own Electron runs this as Node (ELECTRON_RUN_AS_NODE,
// see build/linux/klein): it opens folders in the app, starting it if need
// be, and runs `klein serve` without starting the app at all.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCommandLine } from "./main/launch.js";

const USAGE = `Usage: klein [options] [folder...]
       klein chat [options] [folder]
       klein serve [options]

Open Klein. Each folder opens in a new chat, and becomes a project if it
isn't one yet. With Klein already running, the chats open there and Klein
comes to the front.

  klein .               Open the current folder
  klein ~/code/app      Open another one
  klein chat            Chat with a coding agent in this terminal (--help)
  klein serve --help    Host sessions for a phone or another computer
  klein klein://chat/ID Open a chat, or a server's session, from its link

Options:
  --reload       Reload the running Linux window, keeping agents active
  --restart      Restart the Linux desktop on the installed build, keeping agents active
  --foreground   Start Klein attached to this terminal (its logs; Ctrl+C quits
                 it). If Klein is already running, the folders open there and
                 this returns.
  -v, --version  Print Klein's version
  -h, --help     Show this help

Klein has a single window, so there is no --new-window: every folder opens
as a new chat in it. A folder called "serve" or "chat" opens with
\`klein ./serve\` or \`klein ./chat\`.
`;

const here = dirname(fileURLToPath(import.meta.url));
/** A Klein that exits cleanly this soon handed its folders to one already running. */
const ALREADY_RUNNING_MS = 2_000;
/** The app: resources/app.asar when packaged, apps/klein in a checkout. */
const appDir = dirname(here);

// What this starts (Klein itself, or the agents `klein serve` runs) must not
// inherit Node mode: an Electron app under it would start as Node too.
delete process.env["ELECTRON_RUN_AS_NODE"];

function fail(message: string): never {
  process.stderr.write(`klein: ${message}\n`);
  process.exit(1);
}

const command = parseCommandLine(process.argv.slice(2), process.cwd());
switch (command.kind) {
  case "help":
    process.stdout.write(USAGE);
    break;
  case "version": {
    const { version } = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as { version: string };
    process.stdout.write(`${version}\n`);
    break;
  }
  case "serve":
    // The server's command line reads `serve` and its options from argv, as given.
    await import("@klein-kit/server/cli");
    break;
  case "chat": {
    const { runChat } = await import("./chat/main.js");
    await runChat(command.args);
    break;
  }
  case "error":
    fail(`${command.message}\nRun \`klein --help\` for usage.`);
  // eslint-disable-next-line no-fallthrough
  case "open": {
    for (const note of command.notes) process.stderr.write(`klein: ${note}\n`);
    // Packaged, the binary starts its own app; in a checkout, Electron needs the folder.
    const args = [
      ...(basename(appDir) === "app.asar" ? [] : [appDir]),
      ...command.switches,
      ...command.folders,
      ...(command.links ?? []),
    ];
    if (command.foreground) {
      const child = spawn(process.execPath, args, { stdio: "inherit" });
      const started = Date.now();
      // Ctrl+C reaches Klein too, which quits as it does for any other signal;
      // this waits for it and passes on how it went.
      process.on("SIGINT", () => undefined);
      process.on("SIGTERM", () => child.kill("SIGTERM"));
      child.on("error", (error) => fail(`couldn't start Klein: ${error.message}`));
      child.on("exit", (code, signal) => {
        // A Klein that is already running took the folders, and this one
        // left at once: there are no logs to stay for.
        if (code === 0 && Date.now() - started < ALREADY_RUNNING_MS) {
          process.stderr.write("klein: Klein is already running; opened there.\n");
        }
        process.exit(code ?? (signal !== null ? 1 : 0));
      });
    } else {
      // Its own session, so closing the terminal leaves Klein running. A Klein
      // that is already running takes the folders and this one exits at once.
      const child = spawn(process.execPath, args, { detached: true, stdio: "ignore" });
      child.on("error", (error) => fail(`couldn't start Klein: ${error.message}`));
      child.on("spawn", () => child.unref());
    }
    break;
  }
}

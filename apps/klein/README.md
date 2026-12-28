# Klein

Desktop chat for klein-kit coding agents (Codex, Claude Code, OpenCode, Cursor, Pi, Antigravity), with one list of chats to go through like an inbox — and chats can run agents locally or on a remote [`@klein-kit/server`](../../packages/server).

## Start here

Follow [Your first chat in Klein](../../docs/desktop-guide.md) to set up an agent, try a task, review changes, find keyboard shortcuts and troubleshoot common problems.

Press **F1** in the workspace or choose **Settings → Help & feedback**. **Report issue** opens a GitHub draft in your browser with the Klein version and platform filled in. Review and submit it on GitHub. For private feedback or if you lack repository access, use the email link. **Copy diagnostics** copies just the preview. Keep conversations, file paths, credentials and logs out of feedback.

See [Klein desktop controls](COMPONENTS.md) for the shared components, appearance rules and interactive gallery.

## Run

```sh
pnpm install
pnpm --filter klein start
```

From a checkout, `pnpm --filter klein exec electron . <folder>` opens a folder the way the packaged `klein <folder>` does (see [Klein in a terminal](../../docs/command-line.md#opening-folders-from-a-terminal)).

### Reload and update with active chats

**Reload window** (`Ctrl+R`, `⌘R` on macOS) refreshes the renderer. It keeps the current desktop process and running sessions. In a checkout, run `pnpm run build:app` first to pick up renderer changes.

On Linux, **Restart Klein and keep threads running** (`Ctrl+Shift+R`, also in `Ctrl+K`) opens the installed desktop build. The background process owns the workspace, agents, tools, workflows and running commands. The new window reconnects to it, restores tabs and drafts, then receives any events that arrived while it was away. A newer background build takes over once work is idle, with a second window refresh. Open side questions belong to the old window and close with it.

To rebuild and install on Arch Linux from this directory, run

```sh
pnpm run dist:pacman && sudo pacman -U --noconfirm release/klein-*.pacman && klein --restart
```

After a package upgrade, `klein --restart` alone starts the new desktop. Use `klein --reload` for a window refresh. Both commands open Klein if it is closed. The first upgrade from a version without the background service needs a normal quit and relaunch after active work finishes. An already-running agent in an older desktop cannot migrate mid-turn.

**Quit Klein** still asks before stopping local work. Killing all Klein processes also kills the service. If the desktop crashes, reopen Klein to reconnect. An abandoned service waits for work to finish and exits after at least two minutes without a window. The service runs locally with a private Unix socket and needs no server configuration.

## Chats and projects

Press `Ctrl+N` (`⌘N` on macOS) to start a chat in the current project. From a project-less chat, it starts another chat without a project. You can also use the **+** beside a project's name in the list to start a chat there.

**New chat** (`⌘T` or `Ctrl+T`) opens on the project you last used: the one of the chat you were last in. Press the shortcut again on that page to go to the project you used before it, and so on. What you typed, attached and chose stays. After the last project comes a chat without a folder, then the first project again.

A folder is optional on this computer: a new chat can be sent as it is. **Add folder** above the composer lists pinned projects first, then the most recently used. Type to filter it, or choose **Open folder…** for another one. The **×** beside the folder takes it off again. Remote chats need a folder on the server.

Once another computer is connected, the composer also shows where the chat will run: **This computer** or the other one's name. Until then, **Use another computer…** in the folder list opens the connection settings.

Klein creates a working folder for each independent chat without a project on first send. Forks and subthreads share that folder. Hover over the title in the toolbar to see its path, or use **… → Open in editor**. Deleting the last chat that uses a folder removes it only if it is empty.

The list on the left works like an inbox. From the top: **Needs you** (an agent is waiting for an answer, or something failed, with the request or the reason under the title), **Done** (finished, not read yet, with the number of changed files or **Tests failed**), then **Chats** with your pinned ones and every chat that was busy or that you opened in the last 24 hours, the rest behind **Earlier**. Running chats stay out of the way in **Working** at the bottom, which opens with a click, and come back under **Done** when they finish. **Snoozed**, **Settled** and **Projects** are rows at the foot that open in place, one at a time. **Projects** has every folder: right-click one to rename it, change its icon or close its chats, and drag to reorder them. The button beside search lists only one agent's or one project's chats.

Hover over a chat to snooze or settle it, right-click it to pin or close it, or drag it onto a project or a row at the foot. A chat's subthreads fold behind their number. Middle-click a row to close it. Restored chats resume through the provider when selected.

- **What needs you comes first.** **Needs you** holds chats waiting on an answer and ones that failed, **Done** the results you haven't opened. Both disappear when they are empty. A chat you open from it keeps its place there until you open another.
- **Quiet chats settle by themselves.** A chat moves to **Settled** three days after you last read it, with **Undo**. Changed files don't hold it back. Pinned, unread, running, waiting and failed chats stay, and so does a chat whose own worktree still has uncommitted changes. If its files are in a copy on another computer, it stays until you have opened its changes. **Reopen** brings a chat back for another three days.
- **Go through it by keyboard.** `⌘Enter` (`Ctrl+Enter`) sends your message and goes to the next chat that needs you, or else the next one that is done. While the agent works, the message goes straight into its turn. `⇧⌘S` settles the open chat and opens the next unread reply. On a chat in the list, `E` settles, `S` snoozes and `U` marks it as unread. What is unread stays unread across a restart.
- **Needs you.** A chat that waits on an approval or a question is badged **Approval** or **Question**; one whose turn ended while you were elsewhere is badged **Done** (or **Failed**, or **Stopped** when it hit a limit) until you look at it. `⇧⌘A` (`Ctrl+Shift+A`) goes to the next one, approvals first. Search (`⌘K` or `Ctrl+K`), under **New chat**, lists them all at the top. You can also open Settings from search or with `⌘,` (`Ctrl+,`).
- `⌘T` new chat · `⌘W` close chat · `⌘1`–`⌘9` jump to a chat · `⌃Tab` cycle · `⇧⌘A` next chat that needs you · `⌘B` toggle sidebar · `⌘K` search every chat, project and command · `⌘F` find in the open chat (`Enter`/`⇧Enter` or `F3`/`⌘G` step through matches, including work folded away) · `⌘O` open a folder as a project. Off macOS, ⌘ is Ctrl (`Ctrl+T`, `Ctrl+Shift+D`), and the shortcut tooltips show the keys for the machine it runs on.

Open the chat’s **Context** panel to launch your editor, open **Terminal**, or view the **Checklist**.

Open **Terminal** with `Ctrl+J` (`⌘J` on macOS) for an interactive shell in the chat’s local folder or worktree. Hiding the panel or switching chats keeps the shell alive. Closing the Terminal tab or its chat ends the shell. While typing, `Ctrl+C` interrupts the foreground program and `Shift+Esc` moves focus to the terminal controls. Commands from `/run <command>` and worktree setup show their output separately below the shell.

## Notifications

Klein interrupts you when a background chat needs an answer, fails or hits a limit. Finished chats wait under **Ready to review**. To hear about one, right-click it while it works and choose **Tell me when it’s done**. To hear about all of them, turn on **Settings → General → Notify when chats finish**.

## History

Use `⌘K` (`Ctrl+K`) to search chats, projects and commands. Use the arrow keys to move through the results, Enter to open a result and Escape to return. The sidebar remembers its width and visibility.

## Connections

Use **Local** or the server name before the project title to switch workspaces. The menu appears when you have a remote connection or mobile access is active. The computer picker in a new chat chooses where that chat runs.

- **Local** — agents run on this computer through `@klein-kit/core`.
- **A server** — `@klein-kit/client` drives a `@klein-kit/server` over klein-remote/1. Sessions live on that machine and keep running when the app quits; the toolbar dot shows connected / reconnecting / rejected.

Start a server with [`klein serve`](../../docs/server.md#hosting-sessions-with-klein-serve). Open **Settings → Machines → Connections** or choose **Manage connections** in the command palette. Choose **Add computer** if you already have a connection. Enter the pair code, paste a connection link or open **Manual setup** for the URL and token. For a `wss://` server with a self-signed certificate, also paste its SHA-256 fingerprint to pin it. Tokens are stored with Electron's `safeStorage` when the OS provides a keychain. A dropped server is retried with backoff; its running sessions are reattached when it comes back, and a session that dies outright offers **Resume** through the provider's native session id.

### Machines

Open **Settings → Machines** to choose a computer and check its load.
**Terminal** opens an interactive shell on that computer. It uses xterm.js
and a native PTY, so editors and other full-screen tools work in place.
You can return to the shell while browsing Files. Leaving Machines ends
the shell. Use **More → Background jobs** for long-running work.

For remote access, connect both desktops to the same Tailscale network.
On the trusted worker, enable **Remote Access** under **Connections** and
**Allow background compute** under **More → Compute**. To send project
files, approve the destination in **More → Sharing** for each project. See [Running work on other computers](../../docs/remote-compute.md)
for host limits, agent tools, offline recovery and distributed workflows.
[Paired Computer Use](../../docs/computer-use.md#using-paired-computers)
has its own permissions.

### klein:// links

`klein://chat/<id>` opens a chat in front: the chat with that id, or the one holding that hosted session. `klein://chat/<session id>?server=<server>` opens a session a server hosts for someone else, such as an MCP client. `server` can be the server's label, its address, its id or its host name. If no chat holds the session yet, Klein reads its conversation so far, saves it as a chat in that server's folder, and attaches to it in the session's own permission mode. A session whose agent stopped (idle, or a server restart) is brought back under its id. A session an app closed stays closed. Opening a link never sends anything to the agent. The packaged app registers the scheme: the Linux desktop entry handles `x-scheme-handler/klein`, and `klein klein://chat/…` works from a terminal.

## Provider accounts

**Settings → Usage → Add account** connects additional accounts on this computer. Claude, Codex, and Pi get isolated CLI profiles: run the displayed command in a terminal to sign in (in Pi, use `/login`). Cursor accepts an account's user API key, OpenCode accepts a model provider's API key, and Antigravity accepts a Gemini API key, which Klein signs it in with. The credential environment option supports existing profiles and other CLI-supported authentication configurations. Antigravity's Google subscription login has no supported per-process account selector.

New and reopened chats start with the default CLI login, skipping accounts that Klein has recently seen hit a limit. On account quota or rate-limit errors Klein resumes the native conversation with the next enabled account, in the order added. Each account is tried at most once per turn; context-window, output, and tool-budget limits remain with the original account. After partial execution the agent receives a continuation prompt with its existing tool history. Disabling or removing an account applies to new/reopened chats; removal retains its CLI profile and transcripts.

Usage shows each account's plan windows where available. Claude and Codex subscriptions report live limits; Cursor's default login reports its dashboard meters, but user API keys do not expose them. Pi, OpenCode, and Antigravity do not expose subscription meters through these CLIs, so Klein explains the limitation rather than estimating limits. Local activity charts continue to read the default CLI logs. Account metadata and credential environment overrides are stored atomically in `~/.klein/accounts/accounts.json` with owner-only permissions; CLI profiles retain their own refreshable logins. Set `KLEIN_ACCOUNTS_DIR` to use another location. Remote sessions use the account configuration on the server machine.

## Mobile

**Connect Mobile Device** (`⌘K` / `Ctrl+K`) turns on an embedded `@klein-kit/server` and shows a pairing QR code: `klein://connect?url=wss://<lan-ip>:<port>/ws&token=<token>&name=<host>&fp=<sha256 hex>`. A phone icon in the computer menu button indicates that mobile access is enabled. Choose **Stop mobile server** in that menu or the command palette to turn it off. The server stays on across launches, binds only the chosen LAN address, and speaks TLS with a self-signed certificate the phone pins by `fp`. **Revoke Paired Devices** mints a new token and disconnects every phone.

## The chat itself

Streams the normalized klein-kit event feed: markdown assistant messages, collapsed reasoning, one-line tool calls (expandable), subagent cards, live checklists, and inline permission prompts. Permission mode and model live in the composer; permission requests are answered with `session.respond()`, which behaves identically for local and remote sessions.

In **Settings → Models**, choose one default model and reasoning effort for new chats. **Automatic** follows the last available provider you used. Expand a provider to show or hide models in the picker. Hiding your default switches it to **Automatic**. Existing chats keep their model.

### HTML reports

Click a local `.html` or `.htm` link in a reply to read it in the **Document** panel beside the chat. You can also open a file from the panel. Use **Reload document** after edits or right-click the chat link to open the source in your editor.

For a report that follows Klein’s theme, use the built-in [`/klein-report` skill](skills/klein-report/SKILL.md). Its [template](skills/klein-report/assets/report.html) includes a linked summary, findings, screenshot captions and collapsible steps. Save a self-contained HTML file up to 32 MB and link it with `[View report](./report.html)`. The sandbox supports inline styles and scripts. Embed images as data URLs because the preview cannot read neighboring files.

### Stash a message

Press **⌘S** or **Ctrl+S** to stash a draft with its attachments and references. While something is stashed, **Stash** above the composer, at the right, opens the list. With an empty composer, the shortcut restores a single draft or opens the list if there are several.

Use **↑** and **↓** to choose a draft, **Enter** to restore it, **⌘Backspace** or **Ctrl+Backspace** to delete it, and **Esc** to close the list. Restoring while typing appends the saved text. Stashes and the message you're writing, with their attachments, are kept on this computer when Klein quits. Closing the tab discards its stash.

### Allow a check for the whole project

When an agent asks to run a project's tests, linter or type checker, the approval also offers **Allow in this project**. Klein then runs that exact command without asking in every chat of the project on this computer, except read-only chats. It is offered only for a single recognized check, never for one combined with other shell commands. The command still runs whatever the project's scripts say, so an agent that can edit those can change what it does. Take it back under **Runs without asking** in the project's settings.

### Finished turns

Under a finished turn, **Worked for** also says how its last test run went. **Tests passed** and **tests failed** come from the command's exit status. When a pipe or another command hides that, it says **tests run**, and when files changed afterwards, **edited since tests passed**. Turn on **Settings → New chats → Summarize long replies** to get a TL;DR over each long reply as it lands. The agent chosen there writes it.

When you open a chat after a day or more away, a line at the end says what you last asked, how it ended and the next open step, if there is one. Dismiss it or reply and it goes away.

### Composer suggestions

Turn on **Settings → New chats → Composer suggestions** to see a possible follow-up after a reply. Press **Tab** to insert it, **Esc** to dismiss it, or keep typing. You can edit the draft before pressing **Enter** to send. In Vim mode, suggestions appear in Insert mode.

This is off by default. When enabled, Klein asks the agent chosen there once per eligible reply, using up to the last 2,000 characters of your sent prompt and 4,000 of the reply. This can count toward model usage. Klein matches what you type locally and keeps unsent drafts out of these requests.

### Codex Fast mode

Open the reasoning menu, beside the model in a new or existing Codex chat, and toggle **Fast**. A lightning bolt beside the level means Fast is on. You can also type `/fast` to toggle it, or use `/fast on` and `/fast off`. Fast mode may use more credits.

Klein follows your Codex default until you choose a speed. The change applies to the next message or retry and is saved for that chat when you send. It leaves reasoning effort and your Codex configuration unchanged.

### Context handoff

Between turns, open the model menu in the composer and pick a model beside another agent's name, on the same computer or server. You can change the model and reasoning until you send, or cancel the handoff. Your next message starts a fresh provider session in the same chat, folder, worktree, and permission mode. If the new agent fails to start, the previous session and your draft stay available.

The first message carries up to 60,000 characters of context. Klein prioritizes the original request, recent messages, partial replies from interrupted turns, and recent command results and changed file names. Your new prompt is separate from this limit. Earlier attachments, reasoning, and raw tool output stay out of the handoff. Reattach any files the new agent needs. A divider in the conversation marks each switch.

## Architecture

- `src/main` — Electron main process. `connections.ts` hides the local/remote split behind one `AgentSession`-shaped interface; `store.ts` persists projects, servers, settings, sidebar and open chats, and window bounds to `workspace.json` in `userData` (written atomically with the previous version kept as `workspace.json.bak`; small changes since then go to `workspace.journal`, see `workspace-journal.ts`; an unreadable file is moved aside as `workspace.json.corrupt-<timestamp>`, never overwritten; migrating the old `sessions.json` on first launch), and chats with their messages to `chats.db` (`chat-database.ts`); `timelines.ts` keeps what each chat shows in `timelines.db`, one row per item, with long outputs and diffs beside the rows and read when one is opened; `storage-worker.ts` does the databases' upkeep on a thread of its own; `mobile.ts` hosts the phone server; attachment previews are served via `klein-attachment://`; `main.ts` owns sessions, IPC, and the app menu. On Linux, `session-service.ts` carries requests between the window and the workspace owner. `window-handoff.ts` buffers events during a restart.
- `src/preload.ts` — `contextBridge` surface (`window.klein`).
- `src/renderer` — React. `state.ts` holds the tab model and event folding, `ui/` the window's parts and its look ([notes](src/renderer/ui/NOTES.md)): the list, the thread's own parts, the composer's menus and the stylesheets, `sidebar-navigation.ts` keyboard navigation, `chat.tsx` one conversation (every tab stays mounted, so switching keeps scroll and drafts), `composer.tsx` the message box.

Tests: `pnpm --filter klein test` (vitest).

On Linux, `pnpm --filter klein test:ui` checks a real Electron window on a private display using a disposable workspace snapshot. See [UI testing](test/ui/README.md) for prerequisites, screenshots and scenarios.

Dev helpers: `DEMO_SCREENSHOT=/path.png` captures the window and quits; `DEMO_FIXTURE=1` renders a static two-project workspace with every item kind.

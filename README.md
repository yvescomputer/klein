# Klein

Klein by Yves Computer — a desktop chat UI for locally installed coding agents (Codex, Claude Code, OpenCode, Cursor, Pi, Antigravity), with one list of chats to go through like an inbox.

Built on [klein-kit](https://github.com/yvescomputer/klein-kit). The SDK packages under `packages/` are vendored from klein-kit and bundled into the app at build time.

[Desktop guide](docs/desktop-guide.md) · [1.0 release review](docs/1.0/README.md) · [Marketing assets](marketing/README.md) · [Security](SECURITY.md)

Packaged desktop builds share usage events, token counters and reported costs with our self-hosted PostHog by default. Prompts and responses are excluded from analytics. To disable collection and remote feature checks, clear the checkbox at setup or use **Settings → General → Privacy and data**. See [what is sent](docs/1.0/analytics-plan.md).

## Features

- **Diffs and checkpoints.** In a git project, every turn is bracketed by a
  working-tree snapshot (stored under `refs/klein/checkpoints/`, never on a
  branch). Each reply ends with the exact files it changed, expandable to a
  diff, with **Undo**. Any earlier message can restore the files to how they
  were before it. Outside git, the changes the agent reports are shown instead.
- **Review panel** (⇧⌘D / Ctrl+Shift+D): the folder's changes against `HEAD`,
  per-file stage, discard, commit, push, and **Create PR** (via `gh`).
- **Worktrees.** A new chat, or a workflow, can run in its own branch and
  working copy (under Klein's data folder). The review panel merges it back.
  A new worktree gets the project's ignored files it needs (`.env*` by
  default) and can run a setup command such as `pnpm install`, its output in
  the Run panel. Set both in a project's settings (right-click its group), or
  commit them for everyone as `.klein/worktree.json`:
  `{ "copy": [".env*"], "setup": "pnpm install" }`. A committed command only
  runs once you allow it in the project's settings, and again after it
  changes. **Unused worktrees** in ⌘K / Ctrl+K lists the ones no chat or workflow uses
  any more, to remove.
- **Run panel** (⌘J / Ctrl+J): run a command in the chat's folder and watch its
  output. Toolbar buttons open the folder in your editor or a terminal.
- **Document pane:** read lecture slides and papers beside the chat. PDFs open
  in the side panel's Document tab from a PDF attachment, an `@`-mentioned
  PDF in a sent message, a link or inline code in a reply (`slides.pdf#page=14`
  opens at that page; agents are told to cite PDFs this way), the chat
  folder's list of PDFs, or any file you pick. The tab takes about half the
  window and keeps a width of its own, and a chat's document comes back after
  a restart. Select text, or
  switch to region mode and drag a box over a formula or figure, then **Ask
  about this**: the text goes into the message as a quote, the region as an
  image, each naming the file and page. Page thumbnails, zoom (⌘ +/−,
  ⌘-scroll), find in the document, and the page each file was left on.
  Rendered with pdf.js inside Klein; nothing goes over the network.
- **Composer:** `@` to mention files, `/` for Klein's commands plus your own
  Claude Code commands and skills and Codex prompts. Follow-ups typed while a
  turn runs are queued; Esc stops the turn, and ↑ in an empty composer brings
  back earlier prompts. Reasoning effort, a context/usage meter with rate
  limits, and "allow for this chat" on approvals.
- **Fork and edit.** Branch a chat from any reply, or edit an earlier message
  in a fork (optionally restoring the files too). Providers can't truncate
  their own history, so a fork starts a fresh session that is handed the
  conversation so far.
- **Side chat** (`/side [question]`, or ⌘K → Ask a side question): ask about
  a chat without interrupting it, in a small window you can drag anywhere
  over it. The questions go to a copy of the chat. Claude Code and Codex fork
  the chat's own session, so the copy knows everything its agent does,
  including files read and command output. Other agents, and chats on a
  server, get a new session handed the conversation. The copy hears what
  the chat says after it opens, can read but never change anything, and is
  saved nowhere; **Quote in chat** brings an answer back into the chat.
- **Workflows.** Several agents on one task — plan, build, review, test — with
  review loops and test-driven repair, built on `@klein-kit/orchestrate`.
- **Usage** (Settings → Usage, or ⌘K → Usage): every agent's plan limits as
  its provider reports them now (Claude's 5-hour and weekly windows, Codex's
  limits and credits, Cursor's included and on-demand spend) and the last 30
  days of tokens on this computer, read from each agent's own logs (Claude
  Code, Codex, OpenCode and Pi, with cost where the agent records it). Each
  piece shows as soon as it's read. Klein never refreshes or rewrites an
  agent's sign-in.
- **Settings** (⌘, / Ctrl+,): a page of its own, saved as you change it:
  theme, notifications, defaults for new chats, editor and terminal commands,
  Klein Computer, MCP servers for Claude Code and Codex chats, your servers,
  and Klein MCP.
- **Pets** (Settings → Appearance → Pet): a small animated character on the
  composer that acts out the chat — working while a turn runs, asking while an
  approval waits, jumping when it finishes, slumping when it fails — and walks
  to the side of the composer nearest another chat that's waiting on you
  (click it to go there). Pets with look directions watch the pointer. Pets
  can also show in the chat list and as notification icons, and a project or
  an agent can have its own. They're Codex pets, in the same format: a folder
  with a `pet.json` and a sprite sheet, in Klein's pets folder or Codex's
  (`~/.codex/pets`). Add one from a folder, a `.zip` (as codex-pets.net hands
  them out) or a bare sheet, or have Claude draw one with Codex's hatch-pet
  skill (**Create with Claude…**).
- **Klein Computer** (off until you turn it on in Settings > Computer use): local
  Claude Code and Codex chats use desktop apps fully in the background, never
  your cursor, focus, workspace or clipboard. On Linux with Hyprland the agent
  works on a private, hidden agent desktop; on macOS it works in your apps in
  the background through a signed helper. Klein asks before an app's first use
  and before risky steps, and Stop (or `klein --computer-stop`) ends it at
  once. The Computer pane shows what the agent sees live, and lets you pause
  it or take over; on Omarchy a bar widget, notifications and a
  Super+Shift+Esc stop key go with it. See [docs/computer-use.md](docs/computer-use.md).
- **Remote control** (off until you turn it on in Settings > Machines > Screen):
  see and use your own Mac or Linux computer from your iPhone or another Klein,
  to enter a password without going home, say. Agents can hand you a step on
  any of your computers and wait for it, and never see what you type. See
  [docs/remote-control.md](docs/remote-control.md).
- **Thread tools.** Local Claude Code and Codex chats you start get Klein's
  own `klein-threads` tools: their agent can list and read your other chats,
  start a background chat for a separate task, message another chat, wait
  for its reply, and stop or rename one.
  Chats an agent started don't get the tools, so they don't start more. A
  read-only chat only looks; a chat it starts runs in its own permission
  mode; and it can't message a chat that runs with more permissions than its
  own.
- **Sites.** Local Claude Code and Codex chats get Klein's `klein-sites`
  tools: when you ask, the agent publishes a page or a folder and Klein, not
  the agent, asks you in the chat where it goes (Cloudflare Pages through
  `wrangler`, GitHub Pages through `gh`, or this computer over Tailscale:
  your tailnet with `tailscale serve`, or anyone with `tailscale funnel`) and
  who can open it. A password-protected site has every page encrypted
  (AES-GCM, with a key PBKDF2 derives from the password and the site's own
  salt) behind a small unlock page, so it works the same on every host;
  images and other files aren't encrypted. A password you type is never
  kept, only the key it gives, in your keyring, so the agent can update the
  site in place; one Klein makes up is kept there for you to copy. The reply
  shows the site's card (open, copy link), and Settings › Sites lists them
  all, to change a password or unpublish. A missing or signed-out CLI is
  reported with the command to run (`wrangler login`, `gh auth login`,
  `tailscale up`). Tailscale sites are served by Klein's site service, a
  small background service (a systemd user service, `klein-sites`, on Linux;
  a LaunchAgent on macOS) that Tailscale proxies to, so a site stays up
  whenever this computer is on and connected to the tailnet, Klein running
  or not. On Linux it starts at boot when lingering is on
  (`loginctl enable-linger`), otherwise at login. Tailscale serving the
  folder itself would need root. Sites get their own ports (8444 for the
  tailnet, 8443 for Funnel) beside any serve config of yours; Klein needs to
  be a Tailscale operator once (`sudo tailscale set --operator=$USER`).
- **Klein MCP.** Any server running `klein serve` can host an MCP endpoint, so
  MCP clients (Claude Code, Claude Desktop, Cursor, ChatGPT…) can run the
  coding agents on it. Turn it on and mint API keys in Settings → Tools and MCP;
  see [Klein MCP](#klein-mcp) below.
- Chats reopen with their full timeline (tool calls, diffs), OS notifications
  fire when a background chat finishes or needs approval, and code blocks are
  syntax-highlighted.

## Opening folders from a terminal

The Arch package installs a `klein` command:

```sh
klein .                  # a new chat in the current folder
klein ~/code/app ../lib  # one per folder
klein chat               # chat with an agent right here (see below)
klein serve              # host sessions instead (see below)
```

Each folder opens in a new chat (or in its project's empty one, if that is
open; otherwise the first folder takes the empty chat in front, if any) and
becomes a project if it isn't one yet. With Klein already running, the chats
open there and Klein comes to the front; otherwise it starts with them. Klein
detaches from the terminal, so closing it leaves Klein running; `--foreground`
starts it attached instead, with its logs and Ctrl+C to quit (if Klein is
already running, the folders open there and the command returns). Klein has a
single window, so there is no `--new-window`: every folder is a new chat in
it. A name that isn't a folder is reported, and nothing starts. `klein --help`
lists the rest.

`/usr/bin/klein` is a small script that runs the app's command line
(`apps/klein/src/cli.ts`) with Klein's own Electron as Node, so `klein serve`
needs neither a display nor a separate install. The AppImage has no command
on PATH; linked as one (`ln -s ~/Applications/Klein.AppImage ~/.local/bin/klein`),
it opens folders the same way, without detaching, and `klein serve` works
there too.

## Chatting in a terminal

`klein chat` runs one agent session in the terminal, with any agent Klein
drives:

```sh
klein chat                       # in this folder
klein chat -a codex -e high ~/code/app
klein chat -p "fix the failing test"
klein chat -a claude -r <session id>      # go on with a session
git diff | klein chat -p "review this"    # one message, the reply on stdout
```

Without `--agent` it starts the agent (and model) of your latest Klein chat
in that folder's project, else of your latest chat anywhere, with Klein's
default mode and effort for new chats.

The reply streams in as markdown drawn for the terminal: headings, lists,
boxed tables and highlighted code, wrapped to its width. Each tool call is
one line, worded as in the app ("Ran npm test", "Edited src/app.ts +3 −1"),
with a shell's last line of output, an edit's diff, or a failure's error
under it; running tools show their live output. Approvals and the agent's
questions open as menus in place of the input box (arrows or numbers, `y`
`a` `n`; "No" asks what to tell the agent instead), with the command or
diff they're about.

The input box takes several lines (Alt+Enter, Ctrl+J, or `\` before Enter)
and whole pastes, and keeps the usual line-editing keys. `/` opens a menu of
Klein's commands and your own Claude Code commands and skills and Codex
prompts; `@` finds files in the folder; `/model`, `/effort`, `/mode` and
`/agent` open pickers. ↑ brings back earlier messages (kept across runs),
Shift+Tab switches mode, and `?` lists the keys. Messages sent while a turn
runs wait under it (`/steer` sends one in now). Esc stops a turn, Ctrl+D
quits, and on the way out it prints the command that goes on with the
session. The line under the box shows the mode, model, effort, how full the
context is, and the git branch.

`--server` runs the agent on a `klein serve` machine instead: give it the
`klein://connect` link the server prints (address, token and certificate
in one), or the address with `--token` (or `KLEIN_TOKEN`) and
`--fingerprint`, and name the folder as the server knows it.

With input or output piped, `klein chat` sends one message (`-p`, then
what's piped in) and writes the reply to stdout as plain markdown, with the
tool lines on stderr. Nobody is there to approve, so pick `--mode
accept-edits` or `full-auto` for an agent that has to act. The exit code is
0, 1 if the turn failed, or 130 if it was stopped.

## Klein for iOS

`apps/klein-ios` is a native SwiftUI companion app. Open **Settings → Machines → Pair a Computer** on iOS and scan the QR code
from `klein serve` in a terminal or **Settings → Machines → Connections → Remote Access** on
desktop. Klein stores the server URL and token in the Keychain and
reconnects automatically. In Machines, tap a name to switch computers or
its settings button to manage that computer without switching chats.

Use **Settings → Report Issue** to open a GitHub draft with the Klein
version and iOS filled in. For private feedback or if you lack repository
access, use the email link below the action.

Sessions stream live over klein-remote/1: rendered markdown (headings, lists,
tables, highlighted code), a compact tool log, approvals, interrupt, and
transcript history restored from the server on reattach. The thread list shows
each thread's first prompt and whether it is working or waiting on an
approval. The connection looks after itself: a keepalive closes sockets that
went silent, the app reconnects when it returns to the foreground or the
network changes, missed events are replayed, and a message typed while
offline is sent once the link is back (the server dedupes on the turn id).
The composer carries phone attachments (photos and
files upload to the server via the wire `upload` op), a project selector fed
by `projects.list`, real model lists from `listModels`, permission modes, and
a scrubbable reasoning-effort meter.

Between turns, tap the model in the composer, choose **Switch agent**, then
pick another provider on the same computer. The next message starts a fresh
session in the same thread. You can choose a model and effort for the new
agent or cancel before sending. All connected devices follow the switch.
The menu appears when the paired desktop or `klein serve` supports handoff.
The new agent receives up to 60,000 characters from the available history.
Reattach any earlier files it needs.

```sh
cd apps/klein-ios
xcodegen generate
open Klein.xcodeproj
```

## Hosting sessions with `klein serve`

`klein serve` hosts agent sessions on a machine for the iOS app or another
Klein desktop. It comes with the Arch package's `klein` command, and with
`@klein-kit/server` on its own for machines without the app (its `klein` only
serves; `klein <folder>` there says so):

```sh
pnpm --filter @klein-kit/server build
node packages/server/dist/cli.js serve
```

By default it binds the Tailscale IPv4 address with a self-signed certificate
that clients pin, and lets clients work in any folder:
they browse the machine, and folders that have been used are offered as
suggestions. `--project <path>` (repeatable) restricts sessions to those
folders instead. It prints a pairing QR code. The token and certificate persist
in `~/.config/klein-serve/` so paired devices stay paired; `--rotate-token`
unpairs them. The token, QR code and pairing link are printed only to a
terminal (or with `--show-token`), so a service's log never holds them;
`klein token` prints the token. `--idle-timeout <min>` (default 30, 0 never)
closes an agent nobody has used for that long, and `--retain <min>` keeps a
closed session's history (default 5). `--local`, `--port`, `--host`,
`--modes`, `--no-tls` and the attachment options below are available too; see
`klein serve --help`.

### Offloading work

Open **Settings → Machines** on desktop to check computer health and route
agents, commands and workflows to approved computers. Start a trusted worker with
`klein serve --compute` or turn on background compute in the desktop app.
This grants shell access to paired devices with full-auto access.
Open **Terminal** for an interactive shell on the selected computer or
**More → Background jobs** for a command with retained output. See
[Running work on other computers](docs/remote-compute.md) for limits,
project sharing, patch review and recovery. **Screen** shows a computer's
display and lets you use it; see [Remote control](docs/remote-control.md).

## Klein MCP

`klein serve` can also answer MCP clients at `/mcp` on its own port
(Streamable HTTP, stateless JSON replies). It is off until turned on, and
clients authenticate with API keys, never the pairing token:

- **Settings → Tools and MCP** in the desktop app: pick a server, switch MCP on,
  create and revoke keys. A new key is shown once, with a ready-made
  `claude mcp add` command and JSON config.
- Or on the server: `klein mcp on`, `klein mcp create-key "laptop"
  [--max-mode ask]`, `klein mcp keys`, `klein mcp revoke-key <id>`,
  `klein mcp public-url <url|none>`. Changes reach a running server at once.

Keys live hashed in `~/.config/klein-serve/mcp.json`. Each key has a highest
permission mode (`read-only` < `ask` < `accept-edits` < `full-auto`): sessions
it starts can't exceed it, and sessions started elsewhere in a wider mode can
be read but not driven. The server's `--project` and `--modes` limits apply
too.

Tools: `list_agents`, `list_models` (each model's reasoning efforts, default
effort and image support), `list_projects`, `list_directory`, `list_sessions`,
`start_session`, `send_message`, `resume_session`, `get_session`,
`get_transcript`, `get_diff`, `respond` (approvals and agent questions),
`interrupt`, `cancel_queued`, `steer`, `close_session`. Turns wait up to
`wait_seconds` (default 45, at most 280, under the common 300 s client
timeout) for the agent; longer work is picked up with `get_session`. Sessions
started over MCP are ordinary hosted sessions, so they show up in Klein too.

- **Models and effort.** `model` and `reasoning_effort` are checked against
  `list_models`, and a mistake names the valid values. `send_message` switches
  them for that message and the ones after it (`"default"` resets the effort);
  a message queued behind a running turn takes the switch with it.
- **Attachments.** `start_session`, `send_message` and `resume_session` take
  `attachments`: `{path}` (inside the session's folder, the `--project`
  folders or an `--attach-dir`), `{url}` (https, from a host allowed by
  `--attach-allow-host`; default `*.amazonaws.com`,
  `none` turns URLs off) or `{name, data_base64}`. Images go in as images,
  other files as files; `--max-upload-mb` caps each (default 25).
- **Sessions that come back.** The server remembers each session's agent
  conversation in `~/.config/klein-serve/sessions.json`. When an agent was
  closed (idle, or a server restart), the next `send_message` resumes it under
  the same session id; `resume_session` continues any conversation by its
  `native_session_id`.
- **Diffs.** `get_diff` shows the changes in the session's git repository since
  the session started (the server notes the working tree then, without touching
  it) or since the last commit, new untracked files included.

If clients should reach the server at another address (a reverse proxy, say),
record it as the public URL so the app hands out the right one.

## Development

```sh
pnpm install
pnpm app        # build + launch Electron app
pnpm build      # build all packages + app
pnpm typecheck
```

`pnpm app` keeps its data in a `Klein-dev` profile next to the installed app's
(`~/.config/Klein-dev` on Linux), so it runs alongside an installed Klein
without touching its chats. Pass `--user-data-dir=<dir>` to use another one.

## Packaging

Installers are built with electron-builder (config in `apps/klein/package.json` under `build`):

```sh
pnpm --filter klein dist        # current platform
pnpm --filter klein dist:mac    # dmg + zip
pnpm --filter klein dist:win    # nsis installer
pnpm --filter klein dist:linux  # AppImage + pacman package
pnpm --filter klein dist:pacman # pacman package only
```

On Arch, `./build.sh` builds the pacman package from the latest `origin/main`
and installs it over the current one with `sudo pacman -U`. It builds in its own
worktree (`../klein-wt/release`), never in the checkout it runs from, so a stale
or half-edited checkout can't end up installed. `./build.sh <branch>` builds a
branch instead, and `--build-only` prints the install command instead of running it.

The Arch package owns `/usr/bin/klein`, the command line described under [Opening folders from a terminal](#opening-folders-from-a-terminal); builds before it left that path to an install script, so replacing one of those takes `pacman -U --overwrite /usr/bin/klein` once.

Artifacts land in `apps/klein/release/`, next to the `latest*.yml` files the updater reads. The app ships as an asar archive; anything native (`*.node`) is unpacked beside it, and so is klein-kit's Pi permission gate, which Pi loads in its own process (the build fails when it is missing).

### Code signing

macOS builds are signed with the hardened runtime, using `build/entitlements.mac.plist` for the app and `build/entitlements.mac.inherit.plist` for Electron's helper processes. They grant only JIT for V8, plus network client/server (which only take effect under the App Sandbox). Signing and notarization use env vars picked up by electron-builder:

- `CSC_LINK` / `CSC_KEY_PASSWORD` — signing certificate (.p12)
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` — notarization (`mac.notarize`); the build is notarized and stapled when these are set, and skipped with a warning otherwise

Windows uses `CSC_LINK` / `CSC_KEY_PASSWORD` with an EV certificate. Without credentials the builds stay unsigned.

### Updates

**Settings → Help and about** shows the installed version, channel, update status and release history. Stable builds (`X.Y.Z`) follow the `latest` feed. Previews (`X.Y.Z-next.N`) follow the `next` feed. To switch channels, install the desired build from [Releases](https://github.com/yvescomputer/klein/releases). Klein never automatically downgrades or switches tracks.

Packaged builds check GitHub 15 seconds after launch and then every six hours. Klein checks the release tag, channel, installer type and presence of SHA-512 hashes before downloading. Electron-updater verifies the download against the release metadata. Once an update is ready, choose **Restart to update** in the toolbar or **File → Restart to Update**. Otherwise Klein installs it on the next normal quit. Development builds skip update checks.

- macOS uses the signed ZIP build.
- Windows uses the full NSIS installer.
- Linux AppImages save a recovery copy before updating. A pacman install only checks for updates and links to the exact release in Settings. Install its package with `pacman -U`. A package built without the release feed leaves updates to its package manager.

On Linux, run `klein --restart` or press `Ctrl+Shift+R` after installing a package to load the new desktop while the background service keeps threads running. The service updates when idle. The [first upgrade](apps/klein/README.md#reload-and-update-with-active-chats) from an older desktop needs a normal restart.

#### Recovering an earlier build

1. Stop active sessions, quit Klein and back up your workspace. Check the release notes for data migrations before opening your workspace with an older build.
2. Reinstall a known good version from Releases. On Linux you can instead copy `Klein.previous.AppImage` out of the profile’s `update-recovery` directory (normally `~/.config/Klein/update-recovery/`) and run that copy. This restores the executable only.
3. Launch with `KLEIN_DISABLE_UPDATES=1` in the environment to suspend checks on the recovered build. For example, run `KLEIN_DISABLE_UPDATES=1 ./Klein.previous.AppImage`. Keep the variable set for each launch until a fixed release is available, then remove it to resume checks.

See the [release process](docs/1.0/release-process.md) for signed installer builds, update feeds, the generated changelog and rollback. The GitHub updater needs anonymous read access to the release and its assets. Verify that access before advertising automatic updates.

## CI

Pull requests and pushes to `next` and `main` run linting, release tests, type checks, unit tests, a production desktop build and a high-severity dependency audit on Ubuntu and Windows. Linux also tests the shared Swift helper logic and runs [isolated desktop checks](apps/klein/test/ui/README.md) for keyboard navigation, accessibility and the onboarding opt-out. Use Node 24 and the pnpm version in the root manifest. Run `pnpm lint` for blocking checks or `pnpm exec oxlint packages apps/klein scripts` to include advisory warnings.

There are no macOS jobs: GitHub bills macOS runners at about ten times the Linux rate. Check macOS and iOS changes on a Mac instead: `pnpm typecheck && pnpm test` for the app, and for the iOS app `cd apps/klein-ios && xcodegen generate && xcodebuild -project Klein.xcodeproj -scheme Klein -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build`.

## License

Klein's source code is under the [MIT License](LICENSE). Klein's name, branding, logo, icons, characters, artwork and typeface are **not**: they are excluded from it, and all rights in them are reserved. You can build and run Klein with them for your own use or to work on Klein. If you distribute your own version, give it another name and replace them. [LICENSE](LICENSE) has the details, and the [Outremer typeface](apps/klein/font/LICENSE.md) has a license of its own.

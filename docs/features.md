# What Klein can do

New to Klein? Start with [your first chat](desktop-guide.md).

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
- **Composer:** `@` to mention files, or drop a folder to mention it, `/` for Klein's commands plus your own
  Claude Code commands and skills and Codex prompts. A follow-up typed while a
  turn runs joins it where the agent can read it mid-turn, and Alt+Enter queues
  it for afterwards; **Stop** ends the turn and leaves what is queued waiting for
  your next message, and ↑ in an empty composer brings
  back earlier prompts, this chat's and then those from the project's other
  chats. Reasoning effort, a context/usage meter with rate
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
  Klein Computer, MCP servers for Claude Code and Codex chats (one that needs
  you to sign in says so in one chat, then under its row here), your servers,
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
  Super+Shift+Esc stop key go with it. See [Klein Computer](computer-use.md).
- **Remote control** (off until you turn it on in Settings > Machines > Screen):
  see and use your own Mac or Linux computer from your iPhone or another Klein,
  to enter a password without going home, say. Agents can hand you a step on
  any of your computers and wait for it, and never see what you type. See
  [Remote control](remote-control.md).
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
  see [Klein MCP](server.md#klein-mcp).
- Chats reopen with their full timeline (tool calls, diffs), OS notifications
  fire when a background chat finishes or needs approval, and code blocks are
  syntax-highlighted.

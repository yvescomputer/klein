# Klein in a terminal

## Opening folders from a terminal

The Arch package installs a `klein` command:

```sh
klein .                  # a new chat in the current folder
klein ~/code/app ../lib  # one per folder
klein chat               # chat with an agent right here (see below)
klein serve              # host sessions instead (see server.md)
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
Shift+Tab goes through the [permissions](desktop-guide.md#try-a-task-you-can-verify) the agent can be held to
(**Just looking**, **Ask first**, **Auto**, **Full access**), and `?` lists the keys. Messages sent while a turn
runs wait under it (`/steer` sends one in now). Esc stops a turn, Ctrl+D
quits, and on the way out it prints the command that goes on with the
session. The line under the box shows the mode, model, effort, how full the
context is, and the git branch.

`--server` runs the agent on a [`klein serve`](server.md) machine instead: give it the
`klein://connect` link the server prints (address, token and certificate
in one), or the address with `--token` (or `KLEIN_TOKEN`) and
`--fingerprint`, and name the folder as the server knows it.

With input or output piped, `klein chat` sends one message (`-p`, then
what's piped in) and writes the reply to stdout as plain markdown, with the
tool lines on stderr. Nobody is there to approve, so pick `--mode
auto` or `--mode full-access` for an agent that has to act. The exit code is
0, 1 if the turn failed, or 130 if it was stopped.

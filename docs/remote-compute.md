# Running work on other computers

Klein on one computer can use another one you own: run a chat there, give an
agent a faster machine for a build, open a terminal, or
[use its screen](remote-control.md).

## Pair a computer

1. Put both computers in the same Tailscale network.
2. On the computer you want to reach, open **Settings → Machines** and press
   **Pair a device…**. Under **PC & Mac** it shows a code. The same dialog has
   **Paired devices may**, the one choice about what your devices can do there:

   | Choice | What paired devices can do on that computer |
   | --- | --- |
   | **Chat** | Read, start and answer chats. This is the default. The agents in those chats work on that computer, within each chat's permissions. |
   | **Chat and work** | Also open a terminal, run commands as you, and read and change your files. The host must allow the **Full access** permission mode. |
   | **Chat, work and use the screen** | Also see the screen, type, click and unlock it. Agents on paired computers may ask to use apps there, and each one is still approved at that computer. |

   Klein asks on that computer before it gives devices more. Giving them less
   works at once and ends what they had open. All paired devices share one key,
   so the choice holds for every one of them.
3. On the computer you are at, open **Settings → Machines → Add a computer**
   and enter the code.

You can change the choice at any time under **This computer**. If it was put
together from the separate switches of an older Klein and matches none of the
three, it says **As set before** and stays exactly as it was until you choose.

For a computer without the desktop app, run a server under the account that
should do the work:

```sh
klein serve --compute
```

It uses its Tailscale IPv4 address; `--local` binds only to loopback for
testing. `--project /absolute/path/to/clone` limits the folders it accepts, and
can be repeated. A project then needs a matching registered folder there before
it can be copied. Without `--compute` it allows chats only.

**Only let trusted devices work on a computer.** Whoever holds its pairing key
can then run any command as you and read your files. Project limits check the
folder a command starts in. They do not confine a shell. For a real boundary,
use a separate OS account or a virtual machine.

## The Machines page

This computer comes first, then every paired one, each with one line on how it
is doing. **Open screen** and **Open terminal** are on the row. Its menu
renames, reconnects or removes it. If something can't be opened, the row says
why and where to allow it.

The toolbar names the computer you are working on once there is more than one.
Its dot shows the connection, or amber when that computer is under load.

A terminal runs directly as that computer's user. Tab, Escape and Ctrl+C go to
the shell; **Shift+Esc** gives the keyboard back. **Ctrl+Shift+C** and
**Ctrl+Shift+V** copy and paste (**⌘C** and **⌘V** on macOS). Closing it, or
losing the connection, ends it. Klein doesn't replay keystrokes or keep what
was in it.

## Where work runs

Work stays on the computer it starts on, however busy that computer is. A chat
you start runs on the computer shown in the composer. The threads and commands
its agent starts run there too, unless

- you or the agent name another computer, or
- the task needs something this one lacks: another OS, a tool, free GPU memory,
  or a remote worker for `run_remote`. Klein then takes the first paired
  computer that has it.

Every paired computer that allows work is available to every project. Klein
starts no background work on a computer that is almost out of memory.

When a chat runs on another computer, its side panel works there:

- **Terminal** opens a shell in the chat's folder.
- **Files** lists that folder. Preview a file or save a copy here.
- **Changes** compares the chat's worktree with the folder it came from. Apply
  the changes here, or undo that. A chat that works right in a folder of the
  other computer has nothing to compare with.

**Worktree** beside the folder in a new chat's composer gives the chat a git
worktree of its own, on this computer or another. On another computer it holds
the project as it is now, uncommitted work included.

Commands an agent ran elsewhere are listed in the chat's context under **On
other computers**. Open one for its output, files and changes, or to stop it.

## Move a chat

**Move to another computer…** in a chat's menu lists your computers and why one
can't take it.

- **Move** continues this chat there. During a turn it waits until the turn and
  its subthreads are done, so keep Klein open.
- **Copy** starts a second chat there and leaves this one alone.

Both start a new agent session with the history, checklist and files,
uncommitted work included. Running processes, open apps and unsaved editor
buffers stay behind.

If the chat's computer is offline, the same dialog can continue in a copy here,
with the last files and messages Klein received. The other computer may still
be working. Check before repeating anything it may have done.

## Give an agent a task

Try asking *“Check which computers are available. Run the test suite on a Linux
one with Node, keep editing here, and tell me what failed. Leave changes for
review.”*

| Tool | Purpose |
| --- | --- |
| `list_machines` | Which computers there are, how they are doing and what they have. `eligible` lists agent destinations and `remote_commands` lists shell workers. Pass a machine for its projects, a provider for models or `limits` for plan windows. |
| `start_thread`, `review` | Give work to another agent, on a named machine or one with the required OS, tools or free GPU memory. |
| `run_remote` | Run a command in a new worktree on another computer. Give retries the same `request_id` and identical arguments. |
| `remote_job`, `stop_remote` | Follow output, wait up to 15 seconds per check or stop a job this chat started. |
| `remote_changes` | Preview edits from this chat's jobs or child threads. You apply them under Changes. |

Read-only chats cannot start shell jobs. In other modes Klein asks before an
agent runs a command elsewhere, unless the chat has **Full access**.

## Files, patches and results

Klein takes a snapshot of the project folder, including staged, unstaged and
new files. Your index stays as it is. Plain folders use private Git storage
outside the project. For nested projects, only the selected subtree travels.
Open submodules and embedded repositories separately.

On the other computer, Klein keeps one private Git store per project in its own
data folder and adds a worktree from it for each chat, on a new branch with a
snapshot commit. Your own clone there gets no branches or worktrees. Repository
history stays behind. Klein only sends objects the store or a matching clone
doesn't have yet.

A project's worktree setup holds on every computer: the ignored files it copies
and its setup command, from **Project settings → New worktrees** or
`.klein/worktree.json`. A command from the repository only runs once you allow
it. Ignored files travel from this computer to another one, or within one
computer, but not from one paired computer to the next.

Files that look like secrets, such as `.env` or `.npmrc`, never leave without
your word, whether Git tracks them or not. The first time a worktree on a
computer goes without them, the chat asks whether to send them there. Klein
remembers the answer for that project and computer. **Ask again** in the project
settings forgets it. Names alone cannot identify every secret.

Klein remembers which computer you paired. If another one answers in its place,
nothing is sent and you are asked to pair again.

| Operation | Limit |
| --- | --- |
| Snapshot | 128 MiB compressed Git pack per transfer, sent in chunks |
| Ignored files sent to another computer | 32 files and 2 MiB total |
| Command | 30 minutes by default and up to 24 hours |
| Command output | Most recent 256 Ki characters, up to 100 jobs on a host |
| Declared artifacts | Regular files up to 16 MiB each |
| Files | Browse, preview text and download individual files up to 64 MiB |
| Patch preview | First 1 MiB with truncation indicated |

A patch is compared with the snapshot the agent started from. Klein checks the
affected files again before applying or undoing. A local edit in the same place
blocks it. Resolve that by hand and compare again. Unrelated edits are kept.

Background commands and chats go on while the other computer sleeps or loses
its connection to you, as long as it and its server stay up. Reconnect to
follow them. Klein looks up earlier jobs and doesn't blindly repeat a command.

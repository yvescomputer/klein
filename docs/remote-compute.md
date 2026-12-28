# Running work on other computers

Open **Settings → Machines** on desktop. The toolbar shortcut and ⌘K / Ctrl+K
search for **Machines** open the same tab. In **Overview**, pick a computer
to see its load and running tasks before you share a project. In a narrow
window, choose a view from the menu at the top. **More** contains Background
jobs, Changes, Compute, Sharing and Transfer.

The toolbar names the computer you're working on. A dot on its icon shows a
remote connection's status, or amber when the computer is under load or a
transfer is paused. Hover over it for details, including mobile access, or
select it to switch computers.

## Open a terminal

In **Settings → Machines**, select a computer in **Overview** and open
**Terminal**. You can also use the terminal icon beside a saved computer
in **Connections**. Check the computer name above the prompt before typing.

A local shell works without enabling incoming connections. A paired host
needs a version of Klein that supports terminals, background compute enabled
and **Full access** allowed. Follow steps 1 and 2 below to connect a new host.
A terminal counts toward any configured task limit. It opens in the current project if the
project is on that computer. Otherwise it uses the first allowed project
or the host account's home directory on an unrestricted host.

**Commands run directly as the selected computer's user.** Edits affect
that computer immediately. A terminal does not create or upload a project
copy. For a separate checkout, retained output, timeouts or downloadable
artifacts, use **More → Background jobs**.

Each computer keeps its own shell while you switch views within Machines.
Use **Expand terminal** for more room. Tab, Escape and Ctrl+C go to the
shell while it has focus. Press **Shift+Esc** to focus the toolbar. Use
**Ctrl+Shift+C** to copy a selection and **Ctrl+Shift+V** to paste
(**⌘C** and **⌘V** on macOS).

Close a shell with **Close terminal** or type `exit`. Leaving Machines,
disconnecting or revoking access ends the interactive session. Klein
doesn't replay keystrokes after a disconnect or store terminal contents
in background job history. The host shell can still save its own history.

## Try a remote test run

1. Get both desktops online in the same Tailscale network. On your build
   computer, open **Settings → Machines → Connections** and set up **Remote Access**.
   Go to **More → Compute**, select **This computer** and enable **Allow background compute**. The host must allow the **Full access** permission mode.
   For a machine without the desktop app, use the server command below.
2. On your laptop, open **Machines → Connections**. Choose **Add computer** if you already have a saved computer. Pair
   with the computer code or the host's URL, token and certificate
   fingerprint. Keep the token private.
3. Open a project on the laptop. In **Machines → More → Sharing**, check the
   destination computer. Review the extra files and optional setup command.
   Install Git on both computers. Agents, credentials, build tools and
   runtimes come from the computer that executes the work.
4. In **More → Background jobs**, select the build computer under **Run on**, enter a
   command such as `git status --short`, then **Run command**. Expand the
   result to follow its output. Try your project's tests next. If they need
   dependencies, install them in the copy or set a preparation command.
5. Open **More → Changes** to inspect the copy. Compare, apply, undo the last patch,
   browse files or discard the copy when you no longer need it.

For a standalone worker, start the server under the account that should
run the commands. An example with two slots and a builds preference is

```sh
klein serve --compute --max-tasks 2 --max-cpu 85 --reserve-gb 4 --specialty builds
```

The server uses its Tailscale IPv4 address by default. `--local` binds
only to loopback for testing. Add `--project /absolute/path/to/clone` to limit the folders the server
accepts. Repeat the flag for additional projects. With this restriction the
destination needs a matching registered project before it can accept a copy.
Without a restriction, Klein can provision a copy on a computer with no
clone. An ordinary paired server can report health with compute turned off.

**Only grant compute to trusted devices.** A holder of the pairing token
with compute enabled and **Full access** available can run arbitrary shell commands
as the host account and read files and output. Project restrictions check
the working directory. They do not confine a shell process. Each isolated
copy is a separate working directory and branch under that same account.
Use a dedicated OS account or a VM for a separate security boundary.
Sharing controls where this desktop sends project data. Removing a share
stops new transfers and leaves previously transferred files on the other
computer. Stop unwanted work, discard unneeded copies and revoke pairing
tokens when retiring a machine.

## How Klein picks a computer

Work stays on the computer it starts on, however busy that computer is.
A chat you start runs on the computer shown in the composer, or on this one
when none is shown because no other is connected. The threads and
commands its agent starts run there too, unless one of these says otherwise:

- You or the agent name a computer for that thread, command or workflow step.
- You picked one in **Machines → More → Sharing**, for a project or for tasks
  from one chat, or as the **Default computer** in **More → Compute**. A named
  computer that is blocked or missing produces an explanation.
- The task needs something the current computer lacks, such as another OS, a
  tool or free GPU memory, or the agent asked for a remote worker with
  `run_remote`. Klein then picks an eligible shared computer.

A changed preference affects future work. Existing chats stay put until you
transfer them.

Klein checks sharing, connection status, measurements, task slots, host
limits, required tools, OS, GPU memory and agent availability. When several
other computers qualify, it weighs CPU, memory pressure, power, thermal
state, active tasks, network latency,
previous transfer throughput, preferred specialties and past runtimes for
the same command in this project. Timing samples include setup and transfer.
The row under the command in **Background jobs** expands to show why a computer can or cannot run it.
Provider limits can be requested in Overview or through the agent tools.
A known exhausted plan can rule out a computer Klein picks. Some providers and
platforms expose only a subset of these measurements.

- **More → Compute** on the worker controls new background tasks. By default
  there is no limit on concurrent tasks. Set **Concurrent tasks** to cap them
  or clear the field to remove the cap. You can also set a CPU threshold,
  memory reserve, minimum battery, hours in the host's local time, idle-only
  operation (two minutes), or apps that take priority. These checks happen
  at admission. Running commands continue until they finish, time out or
  are stopped.
- **More → Compute** for a paired machine can store its Ethernet MAC address and
  enable automatic Wake-on-LAN. The computer and LAN must support it.
  Klein broadcasts locally and waits up to 90 seconds for a connection.
- **Overview** shows recent CPU and memory history, available accelerators,
  agent activity, approvals and task slots. Sustained overload can trigger
  an alert after three high readings. Examples include CPU at 92% or above,
  a one-minute load at least 1.5 times the CPU count, under 7% and 4 GiB
  free memory, severe memory stalls and serious thermal
  pressure. Klein waits for recovery and limits repeat notifications.

## Give an agent a task

Try asking *“Check which computers are available. Run the test suite on
a trusted Linux worker with Node, keep editing here, and tell me what
failed. Leave changes for review.”*

Desktop agents with Klein's thread tools can use the following operations.

| Tool | Purpose |
| --- | --- |
| `list_machines` | Check load, slots and capabilities. `eligible` lists agent destinations and `remote_commands` lists shell workers. Pass a machine for project details, a provider for models or `limits` for plan windows. |
| `start_thread`, `review` | Delegate to another agent with a machine preference, required tools, platform, minimum free GPU memory or preferred specialty. |
| `run_remote` | Run a command on an isolated remote copy. This tool requires a remote worker. Give retries the same `request_id` and identical arguments. |
| `remote_job`, `stop_remote` | Follow output, wait up to 15 seconds per check or cancel a job started by this chat. |
| `remote_changes` | Preview edits from this chat's jobs or child threads. The owner can apply them in Changes. |

Read-only chats cannot start shell jobs. In other modes Klein asks before an
agent runs a command unless the chat has **Full access**. Compute on the
host and the chat's own permission mode are separate decisions. Klein does not
move running work or tell agents to when a computer is under load.

Controlling applications has a [separate Computer Use permission](computer-use.md#using-paired-computers).
Enabling compute alone grants no paired Computer Use session.

## Files, patches and results

Klein takes a snapshot of the selected folder, including staged, unstaged
and new files. The user's index stays intact. Plain folders use private Git
storage outside the project. For nested projects, only the selected subtree
travels. Open submodules and embedded repositories separately. Copies get
a new branch and a snapshot commit. Full repository history stays behind.
A matching destination revision or earlier copy lets Klein transfer only
missing objects. Later edits in an earlier copy are excluded.

Git ignore rules, common credential filenames and common caches in plain
folders are excluded by default. Names alone cannot identify every secret.
Review the project before sharing it. **Extra files** explicitly includes
individual local files, including ignored configuration, on every selected
worker. They go outside the snapshot commit. A saved setup command executes
on each new remote copy, so treat it like a shell command on that worker.

| Operation | Limit |
| --- | --- |
| Snapshot | 128 MiB compressed Git pack per transfer, sent in chunks |
| Extra files | 32 relative paths and 2 MiB total |
| Command | 30 minutes by default and up to 24 hours |
| Command output | Most recent 256 Ki characters, up to 100 jobs on a host |
| Declared artifacts | Regular files up to 16 MiB each |
| Files | Browse, preview text and download individual files up to 64 MiB |
| Patch preview | First 1 MiB with truncation indicated |

A patch is compared with the snapshot the agent started from. Klein checks
the affected files again before applying or undoing. An overlapping local
edit blocks application. Compare again and resolve the overlap manually.
Unrelated edits are preserved. Download artifacts before discarding a copy.
A saved chat, running task or dependent copy can keep it in use.

## Transfer, disconnection and workflows

- **More → Transfer** can move an idle chat, queue a move after the turn and its
  subthreads finish, or fork into a second chat. Keep Klein open for a queued
  transfer. The destination starts a fresh provider session with conversation
  context, checklist and a copy of the files. Native process state, open apps
  and unsaved editor buffers stay on the original machine. Choose whether
  to send a continuation immediately.
- **Reconnect** to follow remote work after a laptop sleeps. Background jobs
  and hosted agent sessions run while the host and its server remain up. A server
  restart can interrupt them. Klein looks up previous job IDs and avoids
  blindly repeating commands after a disconnect.
- **Recover as a local fork** is available for an offline chat sent from this
  computer. It uses the last received checkpoint or initial snapshot and the
  messages available locally. A worker may still be active. Verify missing
  results and external actions before retrying them. The old chat stays intact.
- **Workflows** can run on a chosen computer or select a computer or OS per
  step. Multi-computer workflows use a private coordinating copy. Successful
  implementation steps return patches to it. Verify steps run against the
  assigned copy. Keep the controller running for distributed or interactive
  runs. A single remote **Full access** run or a verification-only run without
  repairs can be hosted entirely on the worker. Resume that run to reattach.
  After live replay expires, the worker keeps up to 100 background workflow
  records with step outcomes and a total output allowance of 64 Ki characters
  per run. The summary omits the agent's turn history. Reopening a completed
  run requires the project or isolated copy to remain available. A restart
  during work leaves an interruption record. Inspect changes before repeating
  any external action.

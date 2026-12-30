# Klein Computer

Klein Computer lets a coding agent in a Klein chat use desktop apps: open
them, look at them, click, type and scroll. It works on Linux with Hyprland
0.56 or newer (Omarchy ships it), and on macOS 14 or newer (see
[On macOS](#on-macos)).

It runs **fully in the background**. The agent never sends anything through
your seat: it never moves your cursor, never changes your keyboard focus, your
active window or your workspace, never touches your clipboard, and never pops
a window onto your screen. You keep working while it works. On macOS, where the agent works
in your own apps, the promise is narrower: it never moves your pointer, it
waits until you pause before it acts in the app you are using, and it puts
your clipboard back after a paste; see [On macOS](#on-macos).

> **Status.** Agents can use the agent desktop: the `klein-computer` tools,
> approvals in the chat, the kill switch, the audit log, Settings > Computer use,
> the live Computer pane (with Take over and Pop out), and the Omarchy bar
> widget, notifications and stop key are in Klein. On macOS the agent uses
> your own apps through the helper, with the same approvals, kill switch,
> audit log and Computer pane, in any app you allow, the one in front
> included, with menus, right clicks, drags and paste, and its own blue
> cursor over the window it works in. On Linux the agent also reads and acts on its
> apps' accessibility trees (buttons and fields by id), and in your own open
> windows through accessibility alone.

## Turning it on

Klein Computer is **off** until you turn on *Let agents use this computer*
in Settings > Computer use, or answer *Turn on* in a chat. New local chats using Claude Code,
Codex, Antigravity, OpenCode or Pi get the `klein-computer` tools through MCP, on or off
(chats already open keep what they started with), so the agent knows they are
there and doesn't drive your own desktop with `wtype` or `ydotool` instead.
While it is off, the agent's first call shows a card in the chat: *Turn on*
saves the setting and the call goes on; *Not now* keeps it off for the rest of
that chat. A chat runs its Computer tools on the desktop hosting the agent.
For a second desktop, see [Using paired computers](#using-paired-computers).

On Linux, Settings > Computer use also shows what is missing on this machine,
with the command to install it. How agent desktops run is Klein's to decide:
1280x800, up to three at once across chats, and an idle one closes after 15
minutes. A desktop whose agent is waiting for your answer or for you to hand
a step back is not idle. On macOS it asks for Klein Computer's two permissions
until they are granted (see
[On macOS](#on-macos), *In Klein*).

## What the agent can do

The agent works in a loop: look at one window, do one thing, look again.
On Linux, on the agent desktop, these are its tools (on macOS, where it works
in your own windows, the list differs: see [On macOS](#on-macos), *In
Klein*):

| Tool | |
|---|---|
| `computer_status` | Whether it is on, the agent desktop and its windows, what is missing |
| `list_apps` | Installed apps (desktop entries) and the agent's access to each |
| `launch_app` | Starts an app on the agent desktop (created on first use) and waits for its window |
| `list_windows` | The agent desktop's windows |
| `get_window_state` | One window's accessibility tree (elements with ids like `e12`, their role, name, state, actions and frame) and a JPEG of it (at most 1280x800), its title and focus |
| `click`, `scroll` | An element by id, or the agent's own pointer at coordinates in that window's screenshot |
| `drag` | The agent's own pointer, between two points |
| `type_text`, `press_key` | Unicode text into a field (by id, or wherever the caret is) and key chords such as `ctrl+l` |
| `set_value`, `perform_action` | A field's text or a slider's number, and an element's own actions (click, toggle, expand...), through accessibility |
| `focus_window`, `close_window` | On the agent desktop only; `close_window` kills an app only with `force` |
| `clipboard` | The agent desktop's own clipboard |
| `wait` | Lets the UI settle, or waits for a window title |
| `confirm_action` | Clears a risky step: with your own request for it, or by asking you |
| `request_handoff` | Asks you to do a step yourself |
| `hand_off_screen` | Asks you to do a step on the real screen of this or a paired computer, from your phone if you like, and waits. Works while Computer use is off, too. See [Remote control](remote-control.md) |

Apps are launched only from installed desktop entries, as the agent's own
copy with an agent profile. The agent may add URLs and absolute paths to the
command line, and `--new-window`, `--new-tab`, `--incognito` or
`--private-window`; any other switch is refused, since Chromium and every
Electron app take switches that run a program of the caller's choosing
(`--renderer-cmd-prefix`, `--gpu-launcher`...) and others point an app at your
own profile. Window ids look like `a1:3`; ids of your own windows (`u:...`)
are refused for now, with a hint to launch the agent's own copy or hand the
step to you.

On Linux, the tools are a small MCP server (`dist/computer-mcp.mjs`) that
Claude Code or Codex starts per chat, with Klein's own binary as Node. It only forwards each
call to Klein over a unix socket in `$XDG_RUNTIME_DIR/klein` (the socket is
`0600`, its directory `0700`) with a token issued to that chat, and revoked
when the chat closes. Klein decides and acts; if Klein is not running, every
tool says so. A call over 1 MiB is refused with `INVALID_ARGUMENT` before it
is sent, so the chat's other calls on that socket carry on. On macOS, Klein
serves the same tools itself over HTTP on `127.0.0.1` (see
[On macOS](#on-macos), *In Klein*).

## Waiting for a change and checking a step

Use `observe_ui` with a window ID or browser tab ID. It returns the current
elements, a screenshot by default, and an `observation` token. Pass that
token as `after` on the same target and query to wait for a change. Add
`contains` to wait for text, or `stable_ms` to wait for the text to settle.
The check uses the title, accessibility tree or page read. Images and
animation alone do not change the token. A large page or truncated tree
can hide a match. Use `query` to narrow the read in that case.

`act_and_observe` performs one normal action, then checks the same window
or tab. For example, after reading the editor's window, an agent could
request the following step.

```json
{
  "window": "m:101",
  "action": "type_text",
  "arguments": { "text": "Outline" },
  "contains": "Outline",
  "stable_ms": 300,
  "timeout_ms": 5000
}
```

Only the read repeats. A result can include `action_performed` and
`matched: false` together. The agent should check what happened before
doing anything else. A failure to read back a change does not undo it.
The default wait is five seconds. The polling window is limited to 20
seconds. An individual read or required approval can take longer.

## Using paired computers

1. Enable Remote Access on the computer with the apps. Pair it with the
   desktop running the agent. The receiving computer must run the desktop
   version of Klein with a secure connection. A headless `klein serve`
   process does not offer app control.
2. Enable Computer Use on both desktops. On the computer with the apps,
   set **Settings → Machines → Paired devices may** to **Chat, work and use the
   screen**. Turning off Computer Use keeps agents out whatever that says.
3. Ask the agent to use that machine. The initiating desktop asks before
   granting control. The destination shows the peer's network address and the
   requested access level. Approve only requests you recognize. The agent
   can see screenshots and content in signed-in apps you allow.
4. In the originating chat's **Computer** pane, choose the machine to
   inspect its latest screenshot. Images come from agent observations.
   **Watch live** requests separate approval on the destination for a live
   view of the private Linux desktop or approved Mac window. This is
   view-only. It pauses during approvals and handoffs. Close the pane,
   switch machines, or select **Stop watching** to end the view. Browser
   tabs show the latest agent observation only.
   Handed-off steps and app or website approvals happen at the destination.

Agents can call `list_computers` to see connected desktops and availability.
Passing a machine ID returns that platform's tool descriptions. For example,
`remote_computer` can take the following arguments.

```json
{ "machine": "paired-machine-id", "tool": "list_windows", "arguments": {} }
```

Use the same machine ID for later steps, including `confirm_action` and
`request_handoff`. IDs are local to each desktop. Full access in a chat
does not transfer to the paired machine. A paired session asks the host
for fresh app and site approvals even for apps and sites saved as **Always
allow** locally. Blocked apps and sites stay blocked. The host always asks
when the agent requests confirmation. A read-only
grant cannot act. Paired tools cannot upload host files through
`browser_upload`, list personal tabs with `all: true`, or chain into a
third machine.

**Stop** in the chat ends that chat's paired connections. **End access**
in the chat’s Computer pane disconnects the selected machine. The same
control in the destination's banner and Computer settings revokes an
incoming connection.
`release_computer` releases one machine. Access also ends on disconnect,
session close, or 15 minutes without a tool call. Releasing a private
Linux desktop closes its windows, so save work first. Actions are never
replayed automatically after a dropped connection. Check the destination
before repeating a step whose outcome is uncertain.

## Watching it: the Computer pane

The side panel's **Computer** tab shows the chat's agent desktop live. It
opens by itself when the agent takes its first computer step in a turn (turn
that off in its ⋯ menu or in Settings > Computer use). While
it is closed, open it from the side panel.

- **The live view** is the agent desktop's own screen. The agent's cursor is
  drawn over it in your Omarchy theme's accent (Klein's blue elsewhere), with
  a ripple where it clicks and a box around the window it acts on.
- **The state pill** says what the agent is doing: Working, Waiting for you,
  Paused, Stopped or You have control.
- **The action log** under the view says what it did, in plain words
  ("Clicked in Foot", "Typed "hello" in Chromium") with how long each step
  took. Steps you or a rule refused are amber.
- **Pause** lets the agent finish its current step and holds the next one
  until you resume; nothing is cancelled. **Stop** ends its computer use in
  the chat at once (see below).
- **Take over** makes the view yours: your pointer, clicks, wheel and keys
  over it go to the agent desktop's own seat (through `klein-input` and
  `wtype`), while your real cursor and keyboard focus stay on Klein. Every
  key goes there while the view has focus, Klein's own shortcuts included.
  Meanwhile the agent waits; a step it was in the middle of ends, and once
  you **Hand back** it is told to look again before it acts. This is how you
  do a step the agent hands to you: the handoff card has a *Take over*
  button, and handing back answers the card. Answering the card (*Hand
  back* or *I can't*) hands the desktop back too. If the desktop goes away
  while you have it (Stop and close, a crash), control goes back with it,
  so the agent's next call does not wait for a Hand back.
- **Pop out** moves the agent desktop's window onto a workspace of yours
  (chosen once, in the pane, and changed in its ⋯ menu; never one Klein picks
  for you), where your own mouse and keyboard can use it. Klein does not
  switch you there. While it is out it is yours, as with Take over: the
  agent's step in progress ends, and its next calls (looking included) wait.
  **Send back** (or Hand back) hides it again and lets the agent go on. A
  popped-out desktop, like one you have taken over, does not close for
  being idle.

The live view costs nothing while nobody can see it: 12 frames a second
while the pane is open, none while it is closed, the chat has no agent
desktop, another chat is in front or Klein's window is hidden. While Klein
is not focused, it asks Hyprland every few seconds
whether its window is on a workspace a monitor shows, and takes no frames
while it is not. Frames are taken one after another, never in parallel,
and never count as activity, so watching a desktop does not keep it from
closing.

## Klein Computer and Omarchy

- **The bar widget** (`klein.computer`, Settings > Computer use > *Bar widget*)
  puts one icon in your Omarchy bar while an agent uses the computer. It
  pulses in the theme's accent while an agent works, turns amber while one
  waits for you, and opens a panel with each chat, its app and last step,
  *Watch* and *Stop*, and *Stop all*. Klein copies it to
  `~/.config/omarchy/plugins/klein.computer` after `omarchy plugin validate`
  and enables it with `omarchy plugin enable`; it never does so on its own.
  Settings offers it until it is there.
  See `apps/klein/resources/omarchy-plugin/klein.computer/README.md`.
- **The state files** behind it, `~/.local/state/klein/computer/<pid>.json`,
  one per running Klein, are rewritten atomically whenever a chat's
  computer use changes: who is using it, in which app, the last step,
  whether it waits for you, and the command that reaches that Klein. A
  Klein that never used the computer writes none, and each removes its own
  when it quits. `KLEIN_OMARCHY=0` turns the files, the notifications and
  the rest of this section off (for test and dev instances).
- **Notifications** go through `omarchy notification send` (Electron's own
  where Omarchy is not there), one per chat, replaced in place as it goes:
  *Klein is using Foot* on the first step of a turn, *Waiting for you:
  approval* or *Your turn: …*, and *Finished in Foot*. Clicking one opens the
  chat. They follow Settings > Notifications, and none comes while you are
  looking at that chat in Klein.
- **The stop key.** Settings > Computer use offers to add `Super+Shift+Escape →
  klein --computer-stop` to `~/.config/hypr/bindings.lua`. It checks first
  that the key is free, shows the exact lines and the file, keeps a backup,
  and puts the old file back if Hyprland reports an error in it. A
  `bindings.lua` that links into your dotfiles stays a link: the lines go
  into the file it points to, with its mode kept. If the key
  is taken it says by what, and changes nothing.
- **The accent** comes from the current Omarchy theme
  (`~/.local/state/omarchy/current/theme/colors.toml`) and follows
  `omarchy theme set`.

## Approvals

Klein, not the agent, asks you. Claude Code and Codex are told to run the
`klein-computer` tools without their own prompt (an allow rule for Claude
Code, approval mode `approve` for Codex), and Klein shows its own cards in the
chat, with a notification when the chat is in the background:

- **The first use of an app in a chat**: *Deny*, *Allow for this chat* or
  *Always allow* (saved in Settings > Computer use, where each app can also be set
  to Ask, Allow or Never). A no stays a no for the rest of the chat. Access
  to the agent's own copy of an app and to your own windows of that app are
  decided separately. A window no installed app accounts for gets no
  *Always allow*: there is nothing to save it under.
- **What you ask for allows the steps it takes.** Ask for a website on your
  domain, or say the agent may use your browser for it, and the DNS record it
  needs isn't asked about again, whether you named it or not. The agent
  passes `allowed_by`, your sentence, word for word. Whether it covers the
  step is the agent's judgment; Klein checks that you wrote it, in this chat
  or the one that started this thread. A web page, a file or another agent
  can't allow anything. An app or site nobody decided on yet works the same:
  the agent is first told to quote you if your request covers it, and only
  otherwise do you get the card. Your no, and apps and sites set to Never,
  stand whatever it quotes. Paired computers always ask at their own screen.
- **A chat in Full access gets no cards of Klein's own.** Each app and site
  is allowed for that chat as it comes up. When the agent calls
  `confirm_action` for something you didn't ask for, though, you are asked:
  that is the agent asking you, and the mode never answers it for you. Blocked apps or apps set to Never stay off limits. Switching the chat's mode applies from the next call.
- **A program an app started is its own app.** Its window is judged by its
  own class as well as by the launch it came from, so a terminal a file
  manager opens ("Open in Terminal") is still a terminal: its warn-gate, its
  setting and your answer apply to it.
- **What lies over a window counts too.** A click, scroll or drag lands on a
  point of the agent desktop and a screenshot shows a region of it, so a
  floating, pinned or fullscreen window over the target there (a dialog
  another program opened) goes through the same checks as the target: a
  blocked app's window refuses the action, another app's asks. A card's
  preview is left out rather than ask.
- **A card's answer does not carry over a stale picture.** While a card is
  up, windows may open, move or retile, so once it is answered the target
  and whatever lies over it are looked up and checked again (your answers
  stand, so no card comes twice). A click, scroll or drag whose window moved
  or changed size meanwhile is refused: the agent's coordinates were for
  where it was.
- **Keystrokes go only where they were checked.** Text and keys go to
  whatever window has the keyboard focus, so Klein gives the target the
  focus and makes sure it has it, holds it there while it types (a window
  that opens or asks for focus meanwhile does not get it), and types a long
  text in lines and short chunks, checking the focus before each, and before
  every key of a `press_key`. If another window got it anyway (the target
  closed and focus fell to another), typing goes on only when that window is
  the target's own app and already allowed; otherwise it stops and the agent
  is told how far it got.
- **One call's input at a time.** Agents run calls in parallel (subagents
  sharing a server, parallel tool calls, two sessions of one chat), and a
  click focuses what it lands on. So a chat's typing, clicks, scrolls, drags
  and focus changes take turns: none lands between another call's focus
  check and its keys. A pointer action that waited for its turn looks at its
  window again first, and is refused if the window moved meanwhile or a
  window not yet allowed came over the spot.
- **Hard blocks** no setting lifts: Klein itself, other agent apps (ChatGPT,
  Codex, Claude), password managers, two-factor authenticators (Proton
  Authenticator, GNOME Authenticator, Ente Auth...), polkit agents, pinentry
  and keyring prompts, lock screens, and your launcher and Omarchy menus. A window of a
  blocked app is blocked whatever started it.
- **Warn-gated apps** take a click from you in every chat, with the warning
  in front of you. Full access doesn't skip that card, a sentence of yours
  can't stand in for it, and it can't be saved (*Never* can). They are terminals (equivalent to shell access, including entries
  that open one through `xdg-terminal-exec`), file managers and system
  settings. An entry is classed by the program it runs, past an `env VAR=...`
  in front of it. A URL is put into an entry's command only as an argument of
  its own or as a switch's value (`--uri=%u`): in an entry like
  `sh -c "app %u"` it would be part of a script, so `launch_app` refuses a
  URL there.
- **Read-only chats** may look (`list_apps`, `list_windows`,
  `get_window_state`, reading the clipboard) but not act: since Klein tells
  the agent to run its tools without asking, Klein refuses the acting ones
  itself while the chat is in read-only mode, or in plan mode, which Claude
  Code also enters by itself. A call already under way when the chat
  switches (one waiting on a card, a long text being typed) ends then, and
  every step that acts checks the mode again first.
- **Risky steps are the agent's call, and it must clear them first.** Klein does
  not check what an action does: no word list against button names or the
  agent's summary, no gate on password, code or card fields. A word list
  can't tell a harmless "Email + Password" settings save from a login, and it
  overrode the agent when it misfired. The agent is told plainly that
  spotting a risky step is its job: before deleting, sending or posting,
  paying, installing, changing settings, submitting a form or entering
  credentials it calls `confirm_action` with what it is about to do and the
  kind of step. With your sentence in `allowed_by` it goes ahead, and the
  Computer pane's log says so; without, you get *Deny* / *Allow*. What you told it outranks
  finishing the task: a step you said not to take ("don't submit") it
  never takes, and it doesn't ask to take it anyway; it stops before it and
  says so. Paying and submitting graded or final work (exams, quizzes,
  applications) are critical: it asks right before the final click, every
  time, naming exactly what will happen, even when you asked for it.
  *Risky actions > Ask me* sets the rest: *When I didn't ask for it* (the
  default), *Every time* (your words then never stand in for a card) or
  *Never* (credentials you didn't mention still ask). It may type a
  password or code it has (one you gave it, or a code it read where you sent
  it) on the same terms; when it doesn't have one, it hands the step to you.
  Klein's own gates are the apps and sites you allow, blocked apps and sites,
  and read-only mode. Password values are never shown back: not in the tree,
  not in a tool's result.
- **Handoffs.** `request_handoff` shows *Your turn: ...* until you press
  *Hand back* (or *I can't*). While [remote control](remote-control.md) is on,
  your phone shows it too and can open the agent's desktop.

An unanswered card counts as a no after 10 minutes (a handoff waits 25).
Cards that are still waiting come back when Klein's window reloads. A card
for a chat with no open tab opens one in the background. An *Always allow*
given while Settings is open is kept when you save Settings.

## Stopping it

- The Computer pane shows what the agent is doing and has **Pause**, **Stop**
  (or **Resume**), and *Stop and close the desktop* in its ⋯ menu.
- **Super+Shift+Escape**, once you have added it (see above), and **Stop** in
  the Omarchy bar widget.
- **Stop All Computer Use** in the View menu, and Settings > Computer use, stop
  every chat.
- `klein --computer-stop` (or `--computer-stop=<chat id>` for one chat) does
  the same from a terminal or a key bind, without bringing Klein forward.
- The chat's own Interrupt also ends its computer actions in flight.

Stop ends every call in flight at once, including cards waiting for you and
text being typed, releases the agent's pointer, and refuses everything until
you resume, also for the chat's next session (after its tab was closed or
its agent restarted). The agent is told not to retry. The agent desktop
stays, so nothing in it is lost; *Stop and close* ends it too. Stop All and
a chat's own Stop (or Pause) are kept apart: resuming after Stop All (from
the menu, Settings, or any chat's pane) leaves a chat you stopped
or paused on its own that way until you resume that chat.

## The audit log

Every call is written to `<Klein's data>/computer/audit/<chat>.jsonl`: the
tool, limited controls such as click count, app and window IDs where available,
what was decided and by whom (your settings, this chat's earlier answer, you,
or a hard rule), whether it worked, and how long it took. The
Computer pane's ⋯ menu opens the folder. New entries omit typed text, URLs, paths, keys,
and approval summaries. Earlier versions saved snippets of tool arguments,
so keep old files private.

## How it stays out of your way

### The agent desktop

Apps the agent uses run on the **agent desktop**: a private, nested Hyprland
that Klein starts as a window on a hidden special workspace
(`special:kleinagent-<id>`) of your Hyprland. It has its own screen, its own
seat, its own cursor, its own keyboard focus and its own clipboard. Nothing
the agent does there reaches your desktop; you can watch it in Klein instead.

Apart from moving an agent desktop's own windows back to its hidden workspace
(below, and, only if you turn it on, [while a special workspace is
open](#while-a-special-workspace-is-open)), this is the only change Klein ever
makes to your compositor:

```lua
hl.exec_cmd("exec env -u DISPLAY ... -- LIBSEAT_BACKEND=seatd HYPRLAND_NO_SD_VARS=1 ... Hyprland --config <klein's config>",
  { workspace = "special:kleinagent-<id> silent", no_initial_focus = true, focus_on_activate = false,
    no_focus = true, float = true, size = "1280 800", render_unfocused = true })
```

- `silent` on a special workspace you never toggle, with `no_focus` and
  `no_initial_focus`, keeps the window hidden and unfocused.
- `render_unfocused` keeps it drawing while hidden, so screenshots work.
- `LIBSEAT_BACKEND=seatd` and `HYPRLAND_NO_SD_*` stop the nested compositor
  from claiming your login session or talking to systemd.
- Everything after the spawn goes to the nested instance (`hyprctl -i <its
  signature>`). Klein's hyprctl wrapper has no default instance: every call
  names the compositor it is meant for.
- If the window ever ends up anywhere else, Klein moves it back with
  `hl.dsp.window.move({ workspace = "special:kleinagent-<id>", follow = false,
  ... })`. (`silent` is exec-rule syntax only; the dispatcher would make it
  part of the workspace name.)

The spawn's rules only cover the window that exists at spawn; Hyprland drops
an exec rule soon after. A nested Hyprland opens one more window on your
compositor for every output it gains, and such a window lands on your visible
workspace and takes focus (measured with `hyprctl output create wayland` on an
agent desktop). Two things keep that from reaching you:

- Klein's handle on an agent desktop refuses requests that could create an
  output: the `output` and `plugin` commands, and Lua that reaches
  `hl.monitor`, `hl.output` or `hl.plugin` (directly or through an alias of
  `hl`). The desktop's one monitor is set in its config file.
- While Klein runs agent desktops, it listens to your compositor's event
  socket (one connection, shared by all of them). Any new window from an
  agent desktop's compositor, or from a process carrying a desktop's marker,
  other than the desktop's own window, is moved to the desktop's hidden
  workspace without following and made unfocusable and rendering, within
  about 55 ms. Klein logs it; the second time, or if the move fails, it stops
  that desktop.

Klein finds the new instance by process id (comparing `hyprctl instances`
before and after, and checking the process carries Klein's marker), never by
socket name, because other tools start nested Hyprlands too.

The desktop's config is deliberately bare: one 1280x800 monitor (1440x900 and
1920x1080 are available), no animations, blur, gaps or wallpaper, no autostart,
no autoreload, and XWayland off.

### Agent apps and agent profiles

The agent works in **its own copies** of apps, started inside the agent
desktop, not in the windows you already have open. Each app gets an agent
profile with its own `HOME` and private `XDG_CONFIG_HOME`, `XDG_DATA_HOME`,
`XDG_CACHE_HOME` and `XDG_STATE_HOME` (under
`~/.local/share/klein/computer/home/<profile>`), so it does not see or change
your settings, apps that ignore XDG (`~/.mozilla`, `~/.ssh`, `~/.gitconfig`)
do not find yours, and a single-instance app does not hand the agent's request
over to the copy you are running.

An app's agent profile is used by one chat's agent desktop at a time: a
second copy on the same profile would find the first one's lock and hand its
window to that chat's desktop. The profiles are shared by every Klein you
run (a development build, one with another data directory), so this holds
across them: while another chat's desktop has the profile, or an app of
another Klein's desktop runs with it, `launch_app` says so and offers
`fresh_profile`, and *Reset profile* refuses while any app runs with it. A
throwaway profile is deleted with the chat, once its desktop has stopped
(Klein waits for that when it quits), or at the next start after a Klein
that was killed: it records the Klein that made it, and no other Klein's
startup removes it while that one runs.
Launching an app that already runs on the chat's own desktop is fine: the
window the running copy opens counts as the launch's.

Apps are launched with `hl.exec_cmd` on the nested instance, so they inherit
the agent desktop's environment rather than Klein's. A launch may add
variables, but not the ones the desktop controls (its display, buses, runtime
and temporary directories, homes, `PATH`, `BROWSER`, Hyprland's and Klein's own
markers).
Arguments are quoted by a
single escaper (`klein-kit/packages/computer/src/lua-escape.ts`) that has dedicated
tests, including a fuzzed round trip through a real Lua and `/bin/sh` and an
end-to-end check through Hyprland itself.

### Isolation from your session

A nested compositor alone is not enough: apps can also reach your session
through D-Bus, `DISPLAY`, `xdg-open` and portals. Each agent desktop closes
those doors:

- **A private session bus.** Klein runs a `dbus-daemon` per desktop with its
  own config. The only service it can start is the accessibility bus; there
  are no portals, no notification daemon and no systemd activation, so agent
  apps cannot pop a dialog or a notification on your desktop or reach your
  running apps over D-Bus.
- **No system bus.** The agent desktop is not a login session of its own, so
  polkit would treat its apps as your session: an action that needs a
  password (mounting a disk, pairing a device, setting the time) would open
  your polkit agent's password dialog, focused, on your screen, and one your
  session may take without asking (power off, suspend, network changes) would
  just happen. Agent apps get a system bus address that cannot connect, so
  GDBus, sd-bus and libdbus clients fail instead. `pkexec` is setuid and
  ignores that address, so two more things stop it. The agent desktop runs
  with `no_new_privs` set (Klein starts it through `setpriv --no-new-privs`,
  or its bundled `klein-nnp` where `setpriv` is missing), which every app in
  it inherits and none can clear: setuid programs there never become root,
  so `pkexec`, `sudo` and `su` fail at once, even when called by absolute
  path, before they contact polkit. And `pkexec` by name is a Klein shim that
  refuses and records the request. AppImages, which mount themselves with
  setuid `fusermount`, are told to extract themselves instead. The remaining
  gap: a program that connects to `/run/dbus/system_bus_socket` by its path
  still reaches the system bus, and an `allow_active` polkit action would
  succeed through it without asking.
- **A private runtime directory.** Agent apps get their own
  `XDG_RUNTIME_DIR`, which holds only a link to the agent desktop's Wayland
  socket. Your systemd user manager (`systemctl --user`, `systemd-run --user`
  connect through `$XDG_RUNTIME_DIR/systemd/private` and ignore the bus
  address), uwsm's launcher, your session bus, PipeWire and the gpg agent all
  live in your runtime directory, so an agent app cannot start anything in
  your session through them. Agent apps have no sound for the same reason.
- **A private temporary directory.** Each agent desktop gets its own
  `TMPDIR` (and `TMUX_TMPDIR`), a fresh `0700` directory under `/tmp` that is
  removed with the desktop. Qt apps keep their single-instance socket there
  (`QLocalServer`, used by QtSingleApplication, KDSingleApplication and
  SingleApplication), so in your `/tmp` the agent's copy of, say, sioyek would
  hand its PDF to the one you are running, which would then show it in your
  window. It is not in the private runtime directory because that lives in
  your small `/run/user` tmpfs, which an agent app unpacking a large archive
  could fill. The remaining gaps: abstract-namespace unix sockets, paths an
  app hard-codes under `/tmp`, and `/dev/shm` are still shared with your
  session.
- **A private accessibility bus.** The accessibility launcher runs with a
  private `XDG_RUNTIME_DIR` and in-memory GSettings. Klein refuses to start it
  with your real runtime directory, because that would replace your own
  accessibility bus.
- **No path back to your display.** `DISPLAY`, your D-Bus and accessibility
  addresses, systemd, logind session and activation tokens, and your SSH and
  GPG agent sockets are removed, and so are your HiDPI scale factors (the
  agent desktop is scale 1).
- **Links stay inside.** `xdg-open` and `$BROWSER` point at a Klein shim that
  records the request and opens it only in the agent desktop's own browser. It
  never calls the real `xdg-open`, which could hand the link to your browser.
  The agent profile's `mimeapps.list` sends web links to the same shim.
- **The clipboard is already separate**: the nested seat has its own.

### Seeing and acting

- **Screenshots**: `grim` on the agent desktop's Wayland socket. JPEG for the
  model, PPM when Klein needs raw pixels.
- **Pointer**: `klein-input`, a small native helper bundled with Klein. It
  stays connected to the agent desktop and takes one command per line (`move`,
  `down`, `up`, `click`, `scroll`, `drag`), each answered once the compositor
  has handled it. A move-and-click is one operation that no other caller can
  split, a command that gets no answer within seconds ends the helper (a new
  one starts on the next call), and buttons still held when Klein goes away
  are released.
- **Keyboard**: `wtype` on the agent desktop's socket, with Unicode text and
  key chords such as `ctrl+l`. While it types, the desktop's config holds
  the focus (`klein_hold_focus` in its `hypr.lua`: new windows open without
  it and `focus_on_activate` is off), since `wtype` types into whatever has
  it.

Every helper that injects input or reads pixels refuses to run against your
own display, and runs only while the agent desktop's own compositor is still
the process that owns its socket.

Measured on Hyprland 0.56.2 (agent desktop nested inside a hidden test host):

| | |
|---|---|
| Agent desktop start, from nothing to the first frame | ~430-510 ms |
| Screenshot 1280x800: PPM / JPEG q75 / PNG | ~45 / ~65 / ~94 ms |
| Pointer command, including the compositor round trip | ~0.03 ms |
| Typing 28 Unicode characters | ~120 ms |
| Stop, including leftovers | ~110-160 ms |
| An orphaned desktop ended after its Klein went away | ~0.1 s |
| A stray window of an agent desktop moved off your workspace | ~55 ms |
| A hung agent desktop killed (see below) | ~3 s |
| Memory of an idle agent desktop (PSS of the nested Hyprland) | ~130 MB |

### Accessibility: buttons and fields by name

Most apps describe their windows to screen readers through AT-SPI: every
button, field and check box with its role, name, state and position. On the
agent desktop Klein reads that tree, so the agent can press *Send report* or
fill *Subject* by id instead of guessing at pixels.

- **Its own buses only.** When a desktop starts, Klein turns accessibility on
  for the desktop's private session bus (which starts the accessibility bus
  launcher there, with the private runtime directory) and starts
  `at-spi2-registryd` on that accessibility bus itself. The bus would
  otherwise ask your systemd to start it, which a private bus never may.
  Your own accessibility bus, registry and settings are never touched.
- **Apps are told to build their trees.** Agent apps get
  `QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1` and `ACCESSIBILITY_ENABLED=1`, so Qt
  and Chromium/Electron apps expose theirs too.
- **The reader.** A small Python helper on libatspi (the reference AT-SPI
  client, from `python-gobject` and `at-spi2-core`) runs per desktop and
  answers one request per line. Klein writes it into the desktop's state
  directory when it starts, since Python can't read it inside Klein's asar.
- **Element ids** (`e12`) come with a `rev` and hold for that rev. Before
  acting, Klein reads the element again: one that changed role or name, or
  an id from an older rev, is `STALE_ELEMENT`, never a click on something
  else.
- **Acting.** A plain click on an element with a press of its own goes
  through accessibility; otherwise the agent's pointer clicks its middle.
  Text goes into a field through accessibility when the field takes it, or
  is typed after the field gets the focus (web pages), password fields
  included.
- **Apps without a tree** (some games, canvas apps, terminals) say so in
  `get_window_state`'s `tree_note`, and the agent uses coordinates.

### Lifecycle and cleanup

- A chat's agent desktop starts when the agent first needs one. Calls made
  at the same time share that start, and it counts toward the limit on
  desktops from its first moment.
- It stops after 15 minutes without activity, when the chat closes and when
  Klein quits. Stopping ends the pointer helper, the compositor, the private
  bus and anything else started in the desktop, then removes its files. Agent
  profiles stay, so a site the agent was logged into stays logged in.
- A desktop id belongs to one desktop at a time. Starting a desktop with the
  id of one that is still stopping waits for that stop to finish; an id that
  is running, in this Klein or any other, is refused.
- Every process of a desktop carries `KLEIN_COMPUTER_DESKTOP=<id>` and the
  Klein process that owns it. Processes without Klein's marker are never
  touched.
- **A desktop never outlives its Klein.** The agent desktop is a child of
  your compositor, not of Klein, so while Klein runs desktops it also runs a
  small supervisor (Klein's own binary as plain Node) that waits on a pipe
  from Klein. However Klein ends (a crash, `kill -9`, a quit that skipped
  stopping them), the system closes that pipe and the supervisor ends every
  process of Klein's desktops, compositors first, within about 0.1 s.
  Otherwise an orphaned desktop would keep rendering, hidden, with nothing
  left to move its stray windows off your screen or to kill it before a hang
  shows you a "not responding" dialog. The supervisor ignores Ctrl-C in
  Klein's terminal (Klein's own exit is what counts) and goes away once
  Klein's last desktop has stopped. As a last resort, the next start also
  ends desktops whose owner is gone.
- **What a killed Klein leaves is swept at the next start.** Its desktops'
  runtime directories (`$XDG_RUNTIME_DIR/klein-computer/<id>`), their
  Hyprlands' directories in `$XDG_RUNTIME_DIR/hypr`, their temporary
  directories (recorded with each desktop, wherever its `TMPDIR` was, and
  any left in `/tmp` after a logout emptied `$XDG_RUNTIME_DIR`), its chats'
  throwaway profiles and its bridge socket go. Each is judged by the Klein
  recorded with it, a pid and that process's start time, so a recycled pid
  does not keep a dead Klein's files. A desktop's files stay while any of
  its processes runs, a throwaway profile while the Klein that made it runs
  or any process has it as its home, and a Hyprland directory whose lock names a live process is never
  removed. A desktop's id is held while its files are swept, so a chat that
  starts its desktop meanwhile waits for the sweep.
- A desktop costs about 130 MB of memory and next to no CPU while idle.
- **A hung desktop is killed.** If the agent desktop stops answering (a
  deadlock, a GPU stall, a swap storm), your Hyprland would show an
  "Application not responding" dialog on your workspace after a few seconds,
  hidden workspace or not, and a keystroke meant for your own app could answer
  it. Klein pings each desktop every second and kills one that misses two
  pings in a row, within about 3 seconds. For the same reason Klein never
  pauses an agent desktop by stopping its process.

### While a special workspace is open

Hyprland 0.56.2 draws no hidden special workspace while any monitor shows a
special workspace: its `shouldRenderWindow()` counts every window on any
special workspace as drawn as soon as one is shown, so the
`render_unfocused` timer skips them, and the frame draws only the one that is
shown. On `special:kleinagent-<id>`, an agent desktop therefore stands still
whenever you open your scratchpad.

**So it pauses.** While you have a scratchpad or another special
workspace open, agent desktops draw nothing: no screenshots, and a new one
cannot start. The tools say so (`DESKTOP_PAUSED`, with the workspace's name),
the agent is told to wait, and the Computer pane shows why it has no frames;
everything carries on when you close it. A desktop that did not get its
first frame because one opened while it started says so the same way; one
that failed to start for any other reason says why.

**`drawWhileSpecialOpen`**, an option of the library that Klein leaves off and
has no setting for, keeps them drawing, at a cost to the promise that an agent
desktop never shows on your screen. While a special workspace is shown on
any of your monitors, the window of each agent desktop that is **in use**
(a call in flight, a card waiting for you, the desktop under your control,
or its live view open in the Computer pane, and for 30 seconds after) waits
on a hidden **regular** workspace of its own, `kleinagent-<id>`, and goes
back to `special:kleinagent-<id>` when you close the special workspace or
the desktop is no longer in use. Idle desktops stay home and paused, so most
of the time there is nothing of Klein's among your workspaces. A regular
workspace that no monitor shows is drawn by the `render_unfocused` timer
whatever else is open. Klein moves the window (without following it,
unfocusable, as at spawn) when your compositor's event socket says a special
workspace opened or closed, a workspace was switched to or moved, or a
monitor came or went, and checks again every 2 seconds while the window
waits on its regular workspace. Measured in the test host: the next frame
came 51 ms after a special workspace opened, every screenshot during it
showed a fresh frame (16 of 16 over 2 s), and a desktop started meanwhile
drew from the start.

What that costs: agent desktops live on special workspaces because nothing
of yours reaches them, and regular ones are reachable.

- Omarchy's Super+Tab and Super+scroll (`e+1` / `e-1`) cycle through every
  regular workspace with something on it, and Super+Ctrl+Tab (`previous`)
  goes back to the last one you were on, so a normal keypress can land you
  on `kleinagent-<id>` while your scratchpad is open. The agent desktop then
  shows on that monitor, under your pointer, until Klein moves it home; what
  you type or click meanwhile can reach the agent desktop.
- Klein moves it home as soon as the `workspace>>kleinagent-<id>` event
  arrives, by its window's address, before reading anything else from your
  compositor, then reads back where it went (`hyprctl` answers `ok` even to a
  move Hyprland dropped); in the test host, with animations off, it was
  shown for 5–14 ms. That is not measured on your desktop: Omarchy turns
  workspace animations off but keeps window and fade animations on, so the
  window can take longer to disappear than that.
- You are then left on an empty workspace named `kleinagent-<id>`, which
  goes away when you leave it. That desktop stays home, paused, until the
  special workspace closes, so your cycle meets it once, even when you pass
  it without stopping. Should the window fail to go home while you are on
  its workspace, the desktop is stopped, as for a window it cannot hide.
- With several monitors, `e+1` can take you to the monitor that holds
  `kleinagent-<id>`: focus moves there, and since
  Omarchy sets `cursor.warp_on_change_workspace`, so does your cursor.
- Each move onto and off the regular workspace creates and destroys a named
  workspace, which every reader of your compositor's event socket sees
  (`createworkspace`, `destroyworkspace`, `workspace`): bars, scripts and
  other tools. The Omarchy bar lists only workspaces 1–10 and does not show
  it; others may.

All of this depends on your compositor's event socket. Should Klein lose it
(Hyprland drops a reader that falls behind), the agent desktops go home and
pause while a special workspace is open, rather than wait where your cycle
could meet them unannounced. Klein connects again by itself (at once, then
every 10 seconds until it gets through), and they carry on. A popped out
desktop is on a workspace of yours and is left where you put it.

Two other ways round were tried in the test host and not taken:

- **A headless output** (`hyprctl output create headless`) holding the agent
  desktops on a workspace of its own. It is a monitor like any other.
  Hyprland gave it the first free numbered workspace (`2`, which the Omarchy
  bar would show), and `e+1` and "focus the next monitor" (Omarchy's
  Ctrl+Alt+Tab) moved focus and the cursor onto it, where you see nothing.
  Placed apart from your monitors so the cursor cannot walk onto it, one
  fast mouse movement still lands there (more than half the gap in one
  event: 2,500 px across a 4,000 px gap), and the cursor then stays until an
  equally large one takes it back. Omarchy's shell would also put a bar, a
  background and a notification layer on it (it makes them for every
  screen), it would widen the layout that a full-screen `grim` and unbound
  tablets map to, and it would outlive a Klein that crashed.
- **A headless output inside the agent desktop**, which would leave your
  compositor out of it entirely. Aquamarine allocates the buffers of such an
  output linear when its backend is Wayland, and NVIDIA's GBM cannot render
  to linear buffers (an AMD GPU's can), so on NVIDIA it never drew a frame.

## Your own open windows

The agent desktop is the only way to drive *any* app fully in the background.
In windows you already have open (`list_windows` with `scope: "user"`, ids
like `u:0x5660aa01`), the agent works through accessibility alone: it reads
the window's tree, presses a button, fills a field, ticks a box. Each is a
call to that one app, so your cursor, keyboard and focus are never touched.

- **What it may use** is set per app under Settings > Computer use > Apps > *Your
  windows*, separately from the agent desktop's copy. *Ask* (the default)
  asks the first time in each chat. Until you allow an app, the agent sees
  that its windows are open but not their titles.
- **Never the window you are using.** The agent may look at it, but anything
  that would act there waits for you to switch away (`BACKGROUND_UNSUPPORTED`).
- **Never your pointer or keyboard.** Clicks at a point, typing without an
  element, key presses, drags, focus and closing a window are refused in your
  windows, with a hint to launch the agent's own copy of the app or hand the
  step to you. So are fields accessibility can't fill (a web page's, say).
- **Seeing a window.** `grim -T` captures that one window, whatever covers it.
  A window on a workspace no monitor shows may not have redrawn since you
  left it: its state says `stale_possible`.
- **Your accessibility bus is only read.** If it isn't running, Klein doesn't
  start it, and it never turns accessibility on for your session. Apps you
  started without it show no tree, and the agent is told so.

### Experimental: clicks and keys in your windows (Klein's Hyprland plugin)

Accessibility can't do everything: canvas apps, terminals and web pages'
fields need real clicks and keys. Hyprland has one seat, so moving its cursor
or focus there would take them from you. Klein's optional plugin,
`klein-hypr`, instead sends one app its own pointer and keyboard events
(enter, the click or keys, leave) and nothing else: the seat's cursor and
focus, and every other app, stay as they are.

Klein has no setting for it at present, because of the risk below: it is the
library's `windowPlugin` option, always off in the app. With it on, Klein:

1. builds the plugin on your computer against your Hyprland's headers (it
   needs `gcc`; Hyprland's headers come with the `hyprland` package), named
   after that Hyprland build's commit, and rebuilt when Hyprland updates;
2. tests it in a throwaway nested Hyprland: it must load, answer for that
   build, refuse a window that isn't there, and unload, with that Hyprland
   still running;
3. only then loads it into yours (`hyprctl plugin load`), and unloads it when
   you turn the setting off or Klein quits.

If any step fails, the setting turns itself off and says why.

With it on, the agent may click and scroll at a point, press keys and type
plain text in your windows. The same rules hold as for accessibility: only
apps you allow under *Your windows* and never the window you are using. The plugin itself refuses a
window whose app has your pointer or keyboard focus, since that app would see
the events. Text goes as key presses read through your keymap, so it works
with a US layout only; Klein checks and refuses otherwise.

**The risk:** a plugin runs inside Hyprland. A bug in it can end your session,
and a Hyprland update that changes the internals it uses is caught only by its
version check and the self-test. That is why it is off until you turn it on.

## Your own browser (the Klein extension)

The agent desktop's browser runs on an agent profile of its own: it is
signed in to nothing, so a task on a site you use ("find that email in my
Zoho inbox") starts with a login the agent may not do, in a window you only
see in Klein. The Klein extension lets agents work in *your* browser
instead (Chromium, Chrome, Brave, Edge, Vivaldi), signed in as you, much
like the ChatGPT app's Chrome extension does for Codex.

- **Setting it up** (Linux, Windows and macOS): Settings > Computer use > Your browser > *Set up*
  writes a native-messaging host (`dev.klein.browser`) into the
  `NativeMessagingHosts` folder of each browser with a profile here (or registers
  its manifest under `HKCU\Software\…\NativeMessagingHosts` on Windows), allowing
  only the Klein extension's id (`jneeceoopnjhlnkfhbfdigfjlannhgng`, fixed by
  the key in its manifest), and copies the extension to
  `~/.local/share/klein/browser/extension` on Linux,
  `%LOCALAPPDATA%\Klein\browser\extension` on Windows, or
  `~/Library/Application Support/Klein/browser/extension` on macOS. Load that folder once from the
  browser's extensions page (*Developer mode*, *Load unpacked*); it connects
  by itself whenever Klein runs. *Remove* takes the host away again. Klein
  refreshes an existing setup at startup, so it follows Klein's path.
- **How it connects.** On Linux and Windows, the browser starts
  `browser-host.mjs` with Klein's binary as Node. On macOS it starts a
  standalone native relay shipped in Klein.app's `Contents/Helpers`; the
  app's RunAsNode fuse stays disabled. The relay connects to
  `$XDG_RUNTIME_DIR/klein/browser.sock` on Linux, `/tmp/klein-<uid>/klein/browser.sock`
  on macOS (directory `0700`, socket `0600`), or a per-user named pipe on
  Windows. One Klein serves it at a time; a second one beside it leaves it
  to the first. Browser access works independently of native desktop
  dependencies and macOS Accessibility or Screen Recording permissions.
- **Its own tabs.** `browser_open` puts each page in the chat's tab group
  ("Klein · *chat title*") in your window, in the background; your tab stays
  in front. The agent acts only on tabs in its group (`NO_SUCH_TAB`
  otherwise): drag a tab into the group to hand it over. `browser_tabs` with
  `all: true` lists your other tabs' URLs and titles, nothing more. While an
  agent acts, a ring and a label mark the page, and the toolbar icon shows a
  dot; its popup has *Stop all agents*, which is Klein's own Stop.
- **Sites.** Every page is checked before it is read or acted on. The first
  time a chat uses a site, a card asks: *Deny*, *Allow for this chat* or
  *Always allow* (saved under Settings > Computer use > Your browser > Websites,
  where *Never* can be set too). An answer covers the site's subdomains, and
  the most specific saved one wins. Full access skips the card. Password
  vaults (Proton Pass, Bitwarden, 1Password, LastPass...) and extension
  stores are never used (`SITE_BLOCKED`), and neither is anything that is not
  `http(s)` (`file://`, `chrome://`, `data:`, `javascript:`).
- **Reading and acting.** `browser_read` gives the page's interactive
  elements with refs (`r12`), its text (in pages of `max_text`, read on with
  `text_offset`) and a screenshot (at most 1280x800); coordinates are that
  screenshot's pixels. Reading, focusing, scrolling and choosing options run
  in the extension's isolated world. Clicks, typing and keys are real input
  through the debugger (CDP), sent to that tab only. It is attached while an
  agent acts and detached after 20 s idle, which takes the browser's
  "started debugging" bar away again. A background tab draws a frame only
  when something on it changes, and a capture waits for the next one: the
  extension asks for the capture first, then changes one nearly transparent
  pixel until the frame comes.
- **Structured reads.** `browser_extract` returns links, headings, table
  rows or form controls. Use `kind` values `links`, `headings`, `rows`
  or `fields`. Entries include reusable refs. An optional `query` filters
  them. Feed `next_offset` back as `offset` to continue. The extension
  reads rendered content in the main document and open shadow roots. It
  omits form values and non-web links.
- **Hover and drag.** `browser_hover` takes an element ref or screenshot
  coordinates. `browser_drag` takes `x`, `y`, `to_x` and `to_y` on the
  visible screenshot. These gestures stay in the agent's tab. Reload the
  unpacked extension after updating Klein if the browser reports an
  unknown method. These tools need extension 0.1.4 or later.
- **File uploads.** `browser_read` with `query: "type=file"` finds file inputs,
  including hidden ones behind custom buttons. `browser_upload` takes the
  `tab`, the input's `ref` and an array of absolute local `paths` (up to 20
  files on inputs marked `multiple`). The site can read files immediately,
  so Klein asks before attaching them, unless the agent quotes you asking for
  it (`allowed_by`) or you set risky actions to never ask.
  Chrome selects the files directly without opening a picker. The tool
  leaves any separate form submission to the agent.
- **Risky steps and secrets** follow the same rules as on the agent desktop:
  `confirm_action` first, with your words when they cover the step.
  `request_handoff` and `confirm_action` take a `tab`. The handoff card then
  shows that tab and a *Show tab* button that brings it to the front, and you
  sign in in your own browser, where your password manager works. The login
  stays, so the agent can use the site next time.

Handoffs on the agent desktop get a *Show on my screen* button too: it pops
the desktop out onto your watch workspace, or the one you are on if you
haven't chosen one, for your own mouse and keyboard.

## On macOS

On macOS the agent works in your own apps, in the background, the way
Codex's computer use does: it operates one Mac app while you keep working,
in another app or in the same one. There is no private desktop. A small
helper, **Klein Computer.app** (`apps/klein/native/klein-computer-mac`,
Swift), reaches the app it was asked to use in one of these ways, in this
order:

1. **Accessibility** (AXUIElement): press, select, confirm, set a value,
   insert text, select a range of text, show an element's menu, raise. These
   calls go to one element of one app. They never move the pointer or change
   the frontmost app, so they work on a window behind yours, a minimized one,
   or one on another Space.
2. **Events posted to that app's process** (CGEventPostToPid), from a private
   event source, aimed at one window by its window number (mouse events are
   built by AppKit, `NSEvent.mouseEvent(...).cgEvent`, so they carry the
   window number and a point in the window's own coordinates, which is how
   AppKit routes them). They never pass through the system's input stream
   and never move your pointer. Klein uses them for clicks at a point, right
   and middle clicks, clicks with keys held (`modifiers`) or a button held
   down (`hold_ms`), drags (the button goes down, about a dozen moves over
   300 ms, then up), scrolling by lines or pages, keys, and `paste`'s
   Command-V. Keys go to the app's focused window: when the target window is
   not it, Klein makes it the app's main window first (and raises it within
   the app when that app is the one in front), checks again, and only then
   posts. Many apps ignore clicks and keys while they are in the background,
   so Klein checks that the window changed afterwards; when it did not, the
   agent gets `BACKGROUND_UNSUPPORTED` instead of a false success.
3. **`focus_window`**, only when the agent asks for it: the app is unhidden
   and activated and the window raised, so it comes to the front of your
   screen. Its description tells the agent to use it only when background
   input does not work, the audit log notes every use, and Klein does not
   switch back afterwards.
4. Otherwise a **refusal** (`BACKGROUND_UNSUPPORTED`, or `HANDOFF_REQUIRED`
   for passwords) that tells the agent what to do instead.

**The app you are using.** The agent may use it too. Before each step in
the app that is in front, the helper waits until you have paused: no key
press, click, drag or scroll for 1.5 seconds (moving the mouse doesn't
count). It waits at most 10 seconds; if you keep working, the agent gets
`BACKGROUND_UNSUPPORTED` ("the user kept working in Safari") and tries again
in a moment or hands the step to you. Stop ends the wait at once. When it
waited, the result says so ("Waited 2.1 s for the user to pause in
Safari."), and the audit log records that it waited.

**Menus, the clipboard and text.** Right clicks, pop-up buttons, menu
buttons and an element's "show menu" action open real menus. An open menu,
popover or sheet shows up in the next `get_window_state`; the agent picks an
item by its element id, or presses Escape. Copy, cut and paste chords and
Copy and Paste actions work. `paste` puts text on the clipboard (plain, or
Markdown or HTML as rich text with a plain-text fallback), pastes it with
Command-V (or the app's Edit > Paste menu item when a background app ignores
the keys), waits about 300 ms, and puts back every item and type that was on
your clipboard before. `select_text` selects text in a field by what it says
(`prefix` and `suffix` pick one of several matches), or puts the caret
before or after it.

**Looking.** `get_window_state` returns the window's accessibility tree and
a screenshot. Screenshots come from ScreenCaptureKit with a single-window
filter (`SCContentFilter(desktopIndependentWindow:)`): only that window's
pixels, even while other windows cover it. The helper captures the window at
its backing size (2x on Retina) and scales it down itself, so the agent
always sees the whole window, never a cropped corner.

- **Element ids stay put.** The helper keeps one id per element per window,
  so `e12` stays `e12` while that element exists. A step that names an
  element from an older look still works while the element is there;
  `STALE_ELEMENT` comes only once it is gone.
- **Diffs.** After the first look at a window, the tree comes as a diff:
  `+` lines added, `- e12` removed and `~` changed, under a header line, or
  `(no changes since rev 7)`. When most of the tree changed, or the agent
  passes `diff: false`, it gets the whole tree.
- **Settling.** Before it looks, the helper waits until 0.8 seconds have
  passed since the last action in that app, then up to 5 more while a web
  page is loading, a progress or busy indicator is up, or the window is still
  changing. `waited_ms` says how long it waited; `settle: false` skips it.
- **Menus and popovers.** Whatever the app has open over the window (its
  windows above the normal layer, or its other windows that appeared over
  the target, such as menus, popovers and sheets; tooltips excluded) comes
  after the window's own elements in the tree, under a line like
  `menu (open) @x,y,w,h`, and each with its own screenshot and its place in
  the window's screenshot pixels.
- The result also names the focused element and the selected text (never
  from a secure field).
- `app_id` instead of a window looks at that app's front window, and opens
  the app in the background first if it is not running.

**The agent's cursor.** The helper draws a cursor of its own over the
window the agent works in: the Computer pane's arrow in Klein blue
(`#2b66ea`) with a white outline and a soft shadow, in a click-through
overlay ordered directly above the target window, so windows that cover the
target cover the cursor too. It glides to each point before the step is
sent, ripples on clicks, follows drags, and parks on the element for steps
that name one. It never takes focus or mouse events, is in no window's
screenshot, and fades out after 8 seconds without a step, when the window
closes, or on Stop. It is not your pointer, which never moves.

Every Accessibility call gives up after 2 seconds (set for the whole process,
not just per app), so a busy or hung app costs the agent a `TIMEOUT`, not a
stuck helper.

What the helper never does:

- move or warp your pointer, or post to the system-wide event stream;
- bring a window or app to the front, except through `focus_window` and to
  give your focus back (it launches apps with `activates = false`);
- act in the app you are using while you are typing or clicking in it;
- leave your clipboard changed: `paste` puts back what was there;
- read a password field's value back.

CI fails the build when the helper's sources warp or move the pointer or
post to a system-wide event tap (`check-background.sh`). Raising and
activating windows and writing the clipboard are allowed only on lines that
carry `klein-allow:` and a reason: giving your focus back, `focus_window`,
and `paste`. Every launch must still ask macOS not to activate the app.

**Focus.** Around every action the helper samples the frontmost app and
watches app activations while the action settles. If an app came to the
front meanwhile (a link opening your browser, an Open panel, an app
activating itself) and you pressed no key and clicked nothing, Klein gives
the focus back to the app that was in front before, and the result's note
says so. If you were typing or clicking, it leaves the focus where you put
it and only notes what happened. `launch_app` follows the same rule: an app
that comes forward as it opens is sent back unless you clicked or typed
meanwhile (moving the mouse doesn't count). No app is suspended any more.
Helpers before protocol 2 stopped acting on an app whose action took your
focus (`APP_SUSPENDED`, with the app's pid and the reason) until you resumed
it; Klein still keeps such suspensions, hands them to every helper it
starts, and lists them with *Resume*.

Hard blocks come from `klein-kit/packages/computer/assets/macos-policy.json`, which both
the helper and Klein's policy read: Klein itself (also by process id, since a
development build runs as "Electron"), other agent apps, password managers and
the keychain, authentication and permission prompts, the lock screen, and the
Dock, menu bar, Spotlight and launchers. The helper never queries a blocked app
through Accessibility, and `list_windows` reports its windows only as
`{window_id, pid, app_id, app_name, block_reason, blocked}`: no title (a
password manager's entry, Klein's chat title) and no frame. Terminals, file
managers and System Settings are warn-gated. `press_key` looks characters up in your current
keyboard layout (and Command chords in the ASCII-capable one, as AppKit does),
so `cmd+z` is undo on AZERTY too.

### In Klein

The macOS backend sits behind the same `ComputerService` as the agent
desktop (`klein-kit/packages/computer/src/macos/computer.ts`), so everything around
the tools is shared: the master switch, Klein's own approval cards, Stop,
Stop All and Pause, read-only and plan mode, `confirm_action` and
`request_handoff`, the audit log and the action log.

- **How agents reach it.** Klein.app ships with Electron's RunAsNode fuse
  off (see below), so Klein's binary cannot run `computer-mcp.mjs` for an
  agent as it does on Linux. Klein serves the same MCP server itself instead,
  over MCP's Streamable HTTP transport on `127.0.0.1` (`mcp-http.ts`): each
  chat's Claude Code or Codex gets `http://127.0.0.1:<port>/mcp/<token>`,
  the token standing for that chat and revoked when its session ends. Only a
  POST of JSON to a token's path is answered, with Host `127.0.0.1:<port>`
  (no DNS rebinding) and no Origin (no web page), and only over a connection
  whose client is the agent that token was issued to, or a process that agent
  started (`peer.ts`: `lsof` names the process holding the connection's
  other end, `ps` its ancestors). Klein learns the agent's process id the
  moment it spawns it, before the agent can connect; until then the token is
  refused. The token is in the agent's command line, which any of your
  processes can read; without that check, a script you run in a terminal could
  read it and use Klein Computer's Accessibility and Screen Recording grants.
  With it, such a process gets 403, and so does everything else Klein starts
  that is not that agent: the Run panel's commands, and the terminal and
  editor Klein opens for you, with whatever you run in them. What stays open:
  whatever that agent runs (its shell commands, scripts, package installs) is
  its own descendant, so it can reach the tools with the token, under that
  chat's approvals, as the agent itself could. A call's answer comes as a
  server-sent event after a comment every 15 seconds, so a card that waits for
  you for minutes does not time the client out, and a client that goes away
  ends its calls.
- **The tools.** `computer_status`, `list_apps` and `launch_app` (by bundle
  id; the app opens without coming to the front, the one you are using
  included), `list_windows` (your windows, `m:<id>`, with `in_use_by_user`
  for the app you are using), `get_window_state` (the tree, as a diff after
  the first look, and screenshots of the window and of what is open over
  it), `click` (with `button`, `count`, `modifiers` and `hold_ms`),
  `type_text`, `press_key`, `scroll` (by lines or pages) and `drag` (by
  element id, or by a point in the screenshot), `set_value`,
  `perform_action`, `paste`, `select_text`, `focus_window`, `close_window`,
  `wait`, `confirm_action` and `request_handoff`. The agent desktop's
  `clipboard` tool is not offered; `paste` takes its place. A read-only or
  plan-mode chat may only look: `drag`, `paste`, `select_text` and
  `focus_window` act, and so does `get_window_state` with the `app_id` of an
  app that is not running.
- **Approvals** are per app, for your own windows (the `user` setting of
  that bundle id in Settings > Computer use): the first look at or action in an
  app asks, *Always allow* is saved, and terminals, file managers and System
  Settings ask in every chat. Windows of an app you said
  *Never* to are listed without their title. Hard-blocked apps (the
  helper's policy file) are listed only as blocked.
- **Stop** ends a call in flight at once. One helper process serves every
  chat's calls, one at a time: Klein queues them and writes the next only
  once the helper has answered the one before. A stopped call that is still
  queued is dropped; the helper never sees it. For the one under way, Klein
  sends the helper `{"cancel": id}`: it stops before the action starts, or
  between typed keys (never between a key's press and release), and still
  takes its after-sample, so an app that took your focus gets it handed back
  as always. Only a helper that has not answered within
  4 seconds is killed; the calls queued behind go to a new helper, so a Stop
  in one chat never fails another chat's step. A timeout (30 seconds) kills
  the helper the same way. Quitting Klein stops every call the same way and
  then closes the helper's stdin, so it finishes its after-check and exits
  by itself; only one still running 4 seconds later is killed, and Klein's
  exit never waits for that.
- **Suspended apps** (from a helper before protocol 2, when an action took
  your focus) stay suspended across helper restarts, and a suspension the helper reports after its call was
  stopped still counts, even from a helper Klein has already let go (Klein
  reads it until it exits, and hands the suspension to the helper that took
  over). *Check again* waits until the helper has finished such a call. Settings > Computer use and the Computer pane list them,
  each with its own *Resume*; nothing else lifts them, not *Resume* after
  Stop All either.
- **The Computer pane** shows the window the agent last looked at or acted
  in (with any tool), and when that window closes, another one the chat used,
  live (about 6 frames a second while the pane is open), with the agent's
  cursor where it last clicked,
  scrolled or dropped and the ripple of each click. The frames come from a second
  helper process, so they never wait behind an action. There is nothing to
  take over or pop out: the agent works in your own apps, which you can use
  yourself at any time. The pane shows no frame of an app you have since set
  to *Never*.
- **Settings > Computer use** shows Klein Computer's permissions still to grant, each with
  *Request* (macOS's own prompt) and *Open System Settings* (its list under
  Privacy & Security), and *Check again*, which restarts an idle helper so it
  sees a new Screen Recording grant. Accessibility it reads live: a grant
  counts at the next check (within 30 seconds), without *Check again*. Agent logins and the
  Omarchy rows are not shown.
- **Packaging.** `pnpm --filter klein dist:mac` builds the helper for both
  architectures and electron-builder ships it at
  `Klein.app/Contents/Helpers/Klein Computer.app`; Klein finds it there, or
  at `dist/native/` in development (`findMacHelper`).

### Permissions

Klein Computer needs macOS 14 or newer, and two permissions under System
Settings, Privacy & Security, both for **Klein Computer**: Accessibility, and
Screen & System Audio Recording. The helper disclaims Klein as its "responsible"
process, so the grants name the helper alone rather than all of Klein (or, in
development, Electron or your terminal). Klein checks them without prompting;
macOS's prompts appear only when you press the buttons in Settings > Computer use.
Development builds are ad-hoc signed, so macOS may ask again after a rebuild.

Because the grants follow the helper rather than whoever starts it, a signed
helper first checks its parent process and exits (status 77) unless it is
Klein.app's main executable (`com.yvescomputer.klein`) signed by the helper's
own team, or, for its disclaimed re-exec, the helper itself. No other process,
an agent's shell tool included, can start it and use your grants past Klein's
allowlist, approvals, Stop and audit log. Start it from Klein's main process.
Klein.app ships with Electron's `RunAsNode`, `NODE_OPTIONS` and `--inspect`
fuses off and asar integrity on (`apps/klein/build/after-pack.mjs`), so Klein
cannot be turned into a Node shell that would pass that check. An ad-hoc
signed development build has no team and skips the check; its grants belong to
that one build.

### What CI checks, and what needs a real Mac

On `macos-latest`, the `macos-helper` job runs:

- `check-background.sh`, then `swift build -c release` and `swift test`. The
  tests cover every routing decision (`KleinComputerCore`), the wire protocol,
  refusals, event construction (window fields, click state, explicit flags),
  the keyboard layout table, and app and window listing.
- `BackgroundTests`. GitHub's runners grant Accessibility and Screen Recording
  to the process running the tests, so these run there. They open TextEdit
  behind the front app, type into it through Accessibility and read the text
  back, post a click, a key and a scroll to it, double-click a word through
  posted events (which must select it, or be refused as ignored), capture its
  window at its own size and at half size (text recognition must find a
  right-aligned marker in the scaled capture), stop TextEdit with SIGSTOP and
  check that an AX call and `list_windows` give up within the timeout, list it
  as a blocked app (no title, no frame), and check that the pointer never
  moved and the frontmost app stayed the one in front. TextEdit brings
  itself to the front as it opens, despite `activates = false`; the helper gives the
  focus back, and the tests check that it did.
- The universal `Klein Computer.app`, with checks on its Info.plist,
  architectures and code signature, and two smoke runs of the real binary over
  stdin and stdout (`klein-computer-mac/smoke.mjs`): ad-hoc signed, then
  re-signed with hardened runtime. The smoke run also checks that the helper's
  permissions are its own. The runner has grants, the disclaimed helper has
  none, and the same binary started without the disclaim reports the runner's
  grants. It also runs the launcher check with a test requirement: a parent
  that fails it gets exit status 77 and no answers, setting
  `KLEIN_COMPUTER_DISCLAIMED` by hand does not skip it, and a parent that
  meets it is served through the disclaimed re-exec.

The job then runs Klein's macOS backend (`ComputerService`) against that
built helper (`klein-kit/packages/computer/test/unit/service-mac-real.test.ts`, with
`KLEIN_MAC_HELPER` set): status and permissions, apps by bundle id with the
policy's verdicts, your windows, and a look at one (or `PERMISSION_REQUIRED`,
since a helper started by a test has no grants of its own).

`swift-core-linux` runs `KleinComputerCore`'s tests on `ubuntu-latest`. The
TypeScript client, the shared policy cases, and the backend against a fake
helper that speaks the real protocol (`service-mac.test.ts`,
`fixtures/fake-mac.mjs`, and Klein's host and HTTP endpoint in
`apps/klein/test/computer.test.ts`) run in every `check` leg.

These still need a real Mac with a person at it:

- telling the user's own typing and mouse apart from Klein's (CI has no user);
- apps other than TextEdit, especially Electron apps, browsers and web fields
  (whether a posted click or key lands, and whether `AXSelectedText` fires the
  page's input events);
- menus opened in background apps (right clicks, pop-up buttons) showing up
  in `get_window_state`, and picking their items;
- waiting for you to pause in the app you are using, and focus going back
  when an app comes forward on its own;
- `paste` in rich-text apps and web fields, and your clipboard coming back
  intact;
- the agent cursor above the target window, across Spaces and displays;
- non-US keyboard layouts on a real keyboard;
- Spaces, several displays, minimized and hidden windows;
- the permission prompts naming "Klein Computer", and grants surviving updates
  of a Developer ID signed and notarized Klein.app;
- the helper inside a packaged Klein.app (`Contents/Helpers`): the launcher
  check against a real team (CI's builds are ad-hoc, so only the test
  requirement path runs there) and the Electron fuses;
- Retina capture (CI's display is 1x; the scaling path is covered by the
  half-size capture test);
- posted clicks in apps other than TextEdit;
- Claude Code and Codex on a Mac reaching the tools over the HTTP endpoint,
  and the Computer pane's live view of a real window.

To check it on a Mac:

1. `cd apps/klein && node native/build-native.mjs` builds
   `dist/native/Klein Computer.app` for this Mac (Xcode or the Command Line
   Tools).
2. Development builds only (ad-hoc signed; a signed helper refuses any parent
   but Klein): run `"dist/native/Klein Computer.app/Contents/MacOS/klein-computer-mac"`
   in Terminal and send `{"id":1,"cmd":"status"}`. Send
   `{"id":2,"cmd":"request_permission","args":{"permission":"accessibility"}}`
   and the same with `"screen_recording"`, grant both to Klein Computer, and
   start the helper again.
3. Open a document in TextEdit, then put another app in front and keep typing
   in it. Send `{"id":3,"cmd":"list_windows"}`, then `get_window_state` with
   TextEdit's `window_id`, then `type_text` with the text area's element id.
   The text appears in TextEdit; your typing, your pointer and the frontmost
   app never change.
4. Right-click in TextEdit's text area: the next `get_window_state` shows the
   menu (`menu (open) ...`) with a screenshot of its own; press an item by
   its element id, or send `press_key` with `"Escape"`. `paste` some
   Markdown, then check that your clipboard holds what it held before. Put
   TextEdit in front and keep typing in it: a `type_text` into it waits
   until you stop, and its result says how long it waited.
5. A click by coordinates in a background Finder or Safari window either works
   or comes back `BACKGROUND_UNSUPPORTED` ("the app ignored the click"); it
   never moves your pointer or brings the app forward. The blue agent cursor
   glides to the point, above that window.
6. From a terminal that has both permissions:
   `swift test --package-path apps/klein/native/klein-computer-mac --filter BackgroundTests`.
7. After `pnpm --filter klein dist:mac` with a Developer ID, `codesign -dv --verbose=2
   "release/mac-arm64/Klein.app/Contents/Helpers/Klein Computer.app"` shows
   Klein's signature, with the identifier `com.yvescomputer.klein.computer`.
   Starting that helper from Terminal exits with status 77 ("Only Klein starts
   Klein Computer"); started by Klein it answers. `npx @electron/fuses read
   --app release/mac-arm64/Klein.app` shows RunAsNode, NODE_OPTIONS and
   --inspect disabled.
8. On a Retina display, `get_window_state` on a TextEdit window whose last
   line is near the bottom-right corner shows that line in the screenshot.
9. In Klein (a development build, or a packaged one with the helper in
   `Contents/Helpers`): Settings > Computer use asks for no
   permission; turn on *Let agents use this computer*. In a new Claude Code
   chat, ask the agent to write a line into an open TextEdit document while
   you keep typing in another app. A card asks for TextEdit; the blue agent
   cursor moves over the TextEdit window; the Computer pane shows the window
   with the agent's cursor; Stop ends a step
   at once; the audit log has every call.

## Requirements

Klein checks these and shows what is missing, with the command to install it:

| Needed for | Package |
|---|---|
| The agent desktop (Hyprland 0.56 or newer, running) | `hyprland` |
| Keeping agent apps from asking for administrator rights (`setpriv`) | `util-linux` |
| Screenshots | `grim` |
| Typing and key presses | `wtype` |
| The agent desktop's clipboard | `wl-clipboard` |
| App isolation (the private session bus) | `dbus` |
| Accessibility actions | `at-spi2-core`, `python-gobject` |
| Clicking, scrolling and dragging | the bundled `klein-input` helper |

When something is missing the tool that needs it answers
`MISSING_DEPENDENCY` with the install command.

The Arch package lists all of them as optional dependencies:

```sh
sudo pacman -S --needed hyprland grim wtype wl-clipboard at-spi2-core python-gobject dbus
```

When something is missing, the feature that needs it says so. It never falls
back to anything that would use your seat.

## Building

`apps/klein/build.mjs` builds Klein Computer's native helpers into
`dist/native/`. On Linux, `klein-input` needs `wayland-scanner`, the
`libwayland-client` development files (pkg-config `wayland-client`) and a C
compiler; `klein-nnp` needs only the compiler. The Wayland protocol XML is
vendored in `apps/klein/native/klein-input/`. `klein-screen`, the helper behind
[remote control](remote-control.md), needs the same tools as `klein-input`,
vendors its protocols in `apps/klein/native/klein-screen/protocols/` and runs
`ffmpeg` to encode video. Packaged builds ship all three in
`resources/native/`.

On macOS it builds `Klein Computer.app` with Swift, from Xcode or just the
Command Line Tools: one `swift build --arch` per architecture, joined with
`lipo`. Development builds target this Mac's architecture; `dist:mac` sets
`KLEIN_MAC_ARCHS="arm64 x86_64"` for a universal binary. electron-builder ships
it at `Klein.app/Contents/Helpers/Klein Computer.app`, signed with Klein's
identity and hardened runtime. Without a toolchain or SDK, or on Windows, the
build prints a warning and skips the helper; a compile error in the helper
fails the build.

## Testing

`pnpm test` runs the unit tests everywhere and needs no compositor.

The GUI tests are opt-in and run only on Linux under Hyprland:

```sh
# in a klein-kit checkout
pnpm --filter @klein-kit/computer test:gui
pnpm --filter klein test:gui
```

They never drive your desktop. Each run starts a disposable "test host", a
nested Hyprland on a hidden special workspace of your compositor, and runs
agent desktops inside it, with the test host standing in for your compositor
(and a private bus of its own standing in for your session bus). The tests
launch `foot` and other apps in the agent desktop, click, scroll and drag with
`klein-input`, type with `wtype`, take screenshots, check the private bus and
runtime directory, the system bus, `pkexec` and `no_new_privs`, the clipboard,
`xdg-open`, `systemctl --user` and single-instance apps (on the bus and in `$TMPDIR`), hang a desktop on
purpose to see the watchdog end it, force a second output on a desktop to see
the host watcher move its window away, start two desktops with the same id,
and stop, reap and orphan desktops. They assert that the test host's cursor,
active window and workspace never change, and a guard listening to your
compositor's events fails the run if a test window was ever focused, shown or
placed on a normal workspace, or if your accessibility bus directory changed.
Everything a run starts carries Klein's markers, so a run that is killed is
cleaned up by the next one, its desktops' temporary directories in `/tmp`
included.

The desktop tests also open a special workspace on the test host, as your
scratchpad would, and check that an agent desktop without the setting stays
home and paused (and that one cannot start), that one in use with it keeps
drawing (a fresh frame for every screenshot), that one starts meanwhile, and
that a desktop whose hidden regular workspace the test host switches to goes
home and reports itself paused until the special workspace closes, even
while every read of the test host fails, and is stopped as leaked when the
test host drops the move home. A desktop whose frames are no longer wanted
goes home within one tick of its 2-second timer, and its regular workspace
goes away. Losing and regaining the event socket is covered by the unit
tests, against a fake event socket.

Klein's Computer pane test (`computer-pane.gui.test.ts`) runs the live
view's frame pump against a real agent desktop (measured: 12 fps for the
open pane, 1 fps for the thumbnail, none while hidden), checks the action
events, Pause, Take over with clicks and Unicode keys forwarded into the
app, Hand back answering a handoff, and Pop out / Send back onto one of the
test host's workspaces (focusable while out, unfocusable and hidden again
after), with the test host's view never following.

Klein's own GUI test drives the `klein-computer` MCP server as an agent
would: the built `computer-mcp.mjs`, run with Electron's binary as Node (as
Klein's own runs it when it ships), speaking MCP on stdio and forwarding over
the bridge to agent desktops inside the test host. It launches foot through
`launch_app` (answering the access card), types Unicode text and presses
keys, clicks at window coordinates, checks the window screenshot, the
clipboard (and that the test host's stayed as it was), `wait`,
`confirm_action`, `request_handoff`, Stop and Resume, and the audit log.

The test host itself sits on a hidden special workspace of your compositor
and does not move out of the way: while a special workspace is open on your
screen it cannot render (see above). The runs wait up to 40 seconds for it to
close and otherwise say so. They never close it for you.

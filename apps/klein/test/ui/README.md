# Background UI checks

Run from `apps/klein` on Linux with the workspace dependencies installed.
The runner needs Bubblewrap with user namespaces, Xvfb, xvfb-run and xauth.
It also looks for extracted Xvfb binaries in
`$XDG_CACHE_HOME/klein-ui/usr/bin` (default `~/.cache/klein-ui/usr/bin`).

```sh
pnpm test:ui
UI_GALLERY=1 pnpm test:ui
UI_ONBOARDING=1 pnpm test:ui
UI_THEME=light pnpm test:ui
UI_THEME=dark UI_CAPTURE=1 pnpm test:ui /path/to/workspace.json
```

The default input is `test/ui/workspace.json`. To supply another
workspace, pass a path to a snapshot with an open local chat.
The first local chat becomes active. The copy opens with the sidebar visible and Vim enabled.
The test never attaches to a running Klein window.

With `UI_ONBOARDING=1` the runner uses an empty profile and a throwaway home
with no agents. It connects an account by keyboard: a stand-in `curl` installs
a sample Codex, whose sign-in waits as the real one does. The setup service is
Klein's own. The check covers that nothing runs before it is confirmed, the
sign-in page, stopping and retrying, both themes, narrow and short windows,
and whether the telemetry opt-out survives until the first chat. Add
`UI_CAPTURE=1 UI_FILM=1` to keep numbered frames of the flow for a video.

- `seed.mjs` reads the projects, chats, layout and appearance from one JSON
  snapshot. Chat text and paths are private. Server configuration, mobile
  pairing, provider homes and browser storage are excluded.
- `run.sh` builds in a fresh directory and launches Electron with a private
  home, display and network namespace. The checkout is mounted read-only.
  The temporary profile, build and screenshots are removed on exit.
  With `UI_CAPTURE=1` only PNGs remain in the printed private directory.
  Treat them as chat history and delete them after review.
- `probe.cjs` stubs session startup, model discovery and device pairing.
  It exercises real layout and keyboard input, including searching for a
  phone, switching device type, hiding the token and returning to Machines.
  Provider responses, remote sessions and native desktop integration need
  separate tests.

## Component gallery

Run `pnpm ui:gallery` to build the offline preview in `out/ui-gallery` and
open the printed URL. Try each theme, the dialog actions and the keyboard
controls. The gallery uses the [desktop components](../../COMPONENTS.md)
and bundled fonts.

Run `UI_GALLERY=1 pnpm test:ui` for the Electron check. It compares primary
buttons to Send, measures the painted text above and below the center line
at all four button sizes and checks theme variants with axe. Add
`UI_CAPTURE=1` for light and dark reference images.

## Accessibility checks

The runner loads axe-core inside the disposable app and checks the workspace,
model, reasoning and permission menus, usage, chat actions, search, settings, Help and
the project and connection pickers. At 200% zoom it walks every settings
section and checks for horizontal overflow. The first-launch scenario checks
each step. Failures report a scenario, rule ID and count without screen text.
Use the synthetic fixture when reproducing issues with screenshots enabled.

The Help check activates **Report issue** with Enter and verifies the GitHub
draft and private email link. It intercepts Electron’s external opener inside
the disposable app so the check never contacts GitHub or a mail service.

Keep the [manual review](../../../../docs/1.0/accessibility-audit.md) alongside
these tests for assistive technology, contrast themes and native dialogs.

## Adding a scenario

Use `ready` for a visible element, `key` for Electron keyboard events and
`capture` for a named screenshot and bounds check. Add a hit test for a new
popup. A rectangle can fit inside the window while another surface covers it.
The caret check also samples the rendered pixels because geometry alone
cannot catch a transparent cursor. Keep logs free of chat text and paths.

The current checks cover a wide chat, a wrapped draft, a narrow window,
Vim Normal, Insert and command entry, model and permission menus, chat
search, settings, sidebar keyboard navigation, hiding and restoring the sidebar, the overflow list, new chat, folders and connections. Failures exit nonzero.

## Session continuity on Linux

Run `pnpm build && bash test/ui/restart.sh`. The test runs a disposable copy of the build with the server test suite's Pi adapter and a synthetic workspace. It exercises a window reload, an upgraded desktop reconnecting while approval is pending, a renderer crash, a queued prompt, and replacement of the background process after work finishes. It uses the same isolation and display tools as `run.sh`.

Run `bash test/ui/restart.sh retry` to cancel a follow-up, deny an approval, retry the original message, stop at the fresh approval and recover after a simulated failure. The final reply must remain visible across a late checklist update. It then stops a turn with messages queued and checks that they wait, follow the next message in order, and can be sent from their row.

Run `bash test/ui/restart.sh handoff` after the build to test switching from Pi to Codex and back. Both providers are simulated. The test covers a busy chat, cancellation, launch failure, and a permission change. It compares the inputs Codex received with the saved transcript and timeline to verify that the new agent gets the conversation once.

Run `bash test/ui/restart.sh idle` after the build to check that Klein ends an agent that sits idle and off screen, and only that one: the chat on screen, one with a server its agent started and one with a wake-up set keep theirs. Nothing in the sidebar may change, a draft must stay, and the chat must go on when it is opened, when another chat's agent sends to it, and when prompts arrive just as the agent ends. Claude Code is simulated.

Run `bash test/ui/restart.sh accounts` after the build to use up a plan, add another account from the chat, label it and go on with it. It covers a browser still signed in to the first account, cancelling, a switch in the middle of a chat, manual switching with a turn that stops halfway, picking an account in the model picker, and the sign-in of every provider. Klein, its engine and its account store are real. The agents and their sign-ins are simulated. Add `UI_CAPTURE=1 UI_FILM=1` to keep numbered frames for a video.

Run `bash test/ui/restart.sh remove` after the build to check that removing a project ends its agents, one at work and one that waits for an answer, that none of their last words bring a chat back, and that Reopen Closed Tab returns the project with every chat. Claude Code is simulated.

Run `bash test/ui/restart.sh history` after the build to check the move into the databases: a chat saved by an older Klein is read in without being written back, a folded row and a diff show their whole text once opened, find reaches text inside folded rows, and a new turn is saved beside the old rows and is there after a restart.

Run `bash test/ui/restart.sh projectless` after the build to start from an empty workspace, send messages in two chats without a project, reload the window, restart the app, and check that each chat keeps its own folder.

To exercise a rolling upgrade, set `KLEIN_TEST_OLD_HOST` to a previous build's `dist/main.js` when running the projectless scenario. The first service uses that bundle through the reload. The full restart switches to the current build and checks the same folders and conversations.

## Machines

Run `pnpm build && bash test/ui/machines.sh` from the app directory. This
starts a disposable Electron profile with a fake Pi adapter, a real Git
project and a loopback Klein server in a private network namespace. The test
starts from a profile saved by an older Klein, opens Settings → Machines at
normal size, in a narrow window and at 200% zoom, and pairs a second local
server through the page. It covers search, pasting a pairing link, what the
paired computer may do, a refused screen, queued moves, a remote turn, a
local fork, the moved chat's Files, Changes (apply and undo) and Terminal in
the side panel, and moving it back through the dialog.
The terminal checks run Bash with a throwaway home, exercise a paired
and a local PTY, verify working directories, paste, Ctrl+C, keyboard
focus, exit and restart, and compare the shell's grid before and after
expanding the terminal. When Neovim is installed in `/usr/bin`, the test
also opens a sample file, edits and saves it, then checks that the shell
screen was restored.
Use `UI_THEME=light` or `UI_THEME=dark` to choose the appearance and
`UI_CAPTURE=1` to keep screenshots in the temporary test directory.

Run `bash test/ui/machines.sh remote-media` after the build to check media in
a chat on a paired computer: images its agent reads open in their rows while
the turn runs and show under the reply, a picture and a page the agent shows
are fetched once, and a computer that allows chats only leaves no broken tiles.

## Packaged privacy check on Linux

Build the desktop and unpack it with `pnpm exec electron-builder --linux --dir --publish never`. Run `bash test/ui/privacy.sh` from the app directory, optionally passing the unpacked Linux directory. This check also requires OpenSSL and Node on the system path.

Each run has a private home and a loopback HTTPS receiver. Only the test namespace resolves the analytics host to that receiver and trusts the temporary certificate. The packaged app runs unchanged. The test checks for one launch event and one flag request with sharing enabled. It requires zero connections during setup, with sharing disabled, after an old workspace is restored over an opt-out, with DO_NOT_TRACK set, and in internal mode. A synthetic marker in the project and chat must stay out of requests and process output. This exercises startup. The analytics unit tests cover events during a turn.

`bash test/ui/restart.sh attention` checks Needs you, a project-wide approval, the line shown after
days away, and an unsent message and stash across a quit. Set `UI_CAPTURE=1` for screenshots.

## Looking at everything

`studio/` opens Klein offline and out of sight to photograph it. Run `test/ui/studio/tour.sh <out>`
to walk every menu, panel, dialog and settings page of the synthetic workspace. It saves a picture of each part and the role and
name of every control it met. Pass the folder of an earlier run as the second argument to list the
controls that are gone. `studio/run.sh <scenario.cjs> <out>` runs a scenario of your own, and
`studio/perf.cjs` measures a streaming reply. `DATA=empty studio/run.sh studio/new-chat.cjs <out>` picks folders and
a computer for a new chat, against a real Klein server on loopback. Without `DATA` these open a private copy of a
profile in `~/.cache/klein-redesign/snapshot`. Treat its pictures as
chat history.

`DATA=empty SIZE=1100x720 test/ui/studio/run.sh test/ui/studio/permissions.cjs <out>` checks and photographs the
permission in the composer, its menu and Settings, and a second computer that only allows more access. It uses no
private data. `TOUR_PART=film` saves the frames of a walk through it instead.

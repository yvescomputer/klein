# Klein's window, in Hayai

Klein's window is a native program written with [Hayai](https://github.com/yvescomputer/hayai). It replaces the React page
in `../src/renderer`. Everything behind the window stays as it is: `../src/main` runs in Electron, without a window of its own,
and answers the same channels it answered the page on.

```
Electron (src/main)                                   klein-window (this folder)
  handlers registered on windowIpc  <-- requests --   klein-wire  the connection, types of src/shared
  deliver(channel, payload)         --- events  -->   klein-app   signals and actions (was app.tsx, hooks)
  offscreen web pages               --- pictures ->   klein-web   browser tabs, visualizations, HTML documents, PDF
```

## Running it

Klein opens the React page unless told otherwise. To get this window in a checkout:

```sh
pnpm install
cargo build --release --manifest-path apps/klein/window/Cargo.toml -p klein-window
KLEIN_WINDOW=hayai pnpm app          # PowerShell: $env:KLEIN_WINDOW = "hayai"; pnpm app
```

It needs Rust 1.93 or newer, and on Linux pkg-config and Wayland's development files: `libwayland-dev` on Debian and Ubuntu,
`wayland-devel` on Fedora, `wayland` on Arch. Like `pnpm app` always does, it uses the Klein-dev profile, which both windows share.
Leave the variable away to go back.

`HAYAI_PLATFORM=x11` picks X11 where there is Wayland too. `KLEIN_WINDOW_BIN` takes a program from elsewhere, such as from a
`CARGO_TARGET_DIR` of your own. A packaged Klein has this window only if it was built with `KLEIN_BUILD_WINDOW=1`.

## Crates

| Crate | Has | From |
|---|---|---|
| `look` | tokens, colour themes, fonts, text helpers that sit where Chromium puts them, icons, springs | `ui/css/tokens.css`, `styles.css`, `icons/`, `shared/themes.ts` |
| `wire` | serde types of `src/shared`, `Bridge` (socket and fake) | `shared/*.ts`, `preload.ts` |
| `model` | timeline reducer, tabs, attention, sorting, shelves, groups, search, drafts: no Hayai | the `.ts` files of `renderer` |
| `kit` | buttons, menus, select, switch, dialog, tooltip, collapse, fields, scroll areas, spinners | `controls.tsx`, `menu.tsx`, `dialog.tsx`, `ui/` |
| `prose` | Markdown, code, diff, ANSI, KaTeX-like formulas | `markdown.ts`, `diff.tsx`, `ansi.ts` |
| `web` | an element that shows a page drawn by the service | `viz-frames.ts`, `panel-browser.tsx` |
| `app` | the stores and everything a click can do | `app.tsx`, `hooks.ts`, `state.ts` |
| `list`, `thread`, `composer`, `panel`, `settings`, `dialogs` | the parts of the window | the matching `.tsx` and `ui/` |
| `window` | `main`, the shell, shortcuts, window state | `renderer.tsx`, `ui/shell.tsx` |
| `parity` | draws the demo workspace as the tour does and compares it with Electron | `test/ui/parity` |

## Rules

* The reference is what Electron shows, not what reads well in code: geometry, colours, words, accessible names, keys and timing are the same.
* Sizes, colours and durations come from `look`. A number in a surface has the rule it came from beside it only when that is not obvious.
* A surface never talks to the wire. It reads signals of `app` and calls its actions.
* `model` has no Hayai in it, and its tests are the ones the TypeScript had.
* Names for assistive technology are the `aria-label`s and roles of the page.

## Checking

`test/ui/parity/reference.sh <dir>` (THEME, SIZE, PARTS) writes Electron's picture and layout of each state.
`cargo run -p klein-parity -- <dir>` draws the same states here and lists what differs. Both are drawn at twice the size:
at 1 Chromium on Linux rounds the width of every letter to whole pixels.

`pnpm test:window` (`test/ui/native-window.sh`) starts the real service with `KLEIN_WINDOW=hayai` and a window without a
picture, `crates/app/examples/service.rs`. It goes through the start, a turn, an approval, bytes both ways, a reload and
closing, in a few seconds.

`test/ui/window-picture.sh [picture.png]` (THEME, KLEIN_WINDOW_BIN) starts the same service and the real klein-window under
Xvfb, and saves a picture of the screen.

`test/ui/bench/run.sh [results.json]` starts Klein with each window in turn and measures both from outside: the time until the
window stands, memory, load at rest, and the time from a key to its letter on the screen.

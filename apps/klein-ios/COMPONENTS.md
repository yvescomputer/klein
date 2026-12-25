# Klein for iOS: how it is put together

The app is built from the system's own parts: navigation bars, plain and grouped lists, menus, sheets, alerts, swipe actions, pickers and switches stay native and unstyled. Only what the system has no part for is drawn here, in `Sources/Design`.

| Folder | What is in it |
| --- | --- |
| `Design` | Sizes, theme colours, glass, button styles and a few shared pieces |
| `Threads` | The list of threads, its rows, and what can be done to a thread |
| `Chat` | One thread: messages, the work behind a reply, and the agent's questions |
| `Compose` | The composer, its options, attachments, and starting a thread |
| `Settings` | Computers, appearance, and what can be set on a computer from here |
| `Pairing` | The first page and the pairing sheet |
| `Remote` | A computer's screen and keyboard |
| `Duo` | The folding phone: two pages side by side, and the crease |

## Rules

- **Colour says something.** Text and controls are black, white and grey. `Theme.fill` is for the one main action on a page or panel, `Theme.tint` for links and for what waits on the reader, `Theme.red` for problems and for what can't be undone. Nothing else has a colour.
- **Glass floats.** Only what lies over scrolling content is glass: the composer, the agent's questions, notices, and buttons over a picture. Use `.glassPanel()`, `.glass(_:)` or `.kleinFloating`. Nothing on glass is glass again. Before iOS 26 a material stands in.
- **Outremer, in the system's text styles.** `.font(.klein(.body))`, `.klein(.subheadline)` and `.klein(.footnote)` set Klein's own typeface at the system's sizes, so Dynamic Type works. `.kleinCode(...)` is for code only. Menus, alerts and the share sheet are the system's and keep its font.
- **One line first, everything a tap away.** A finished turn is one line that opens a sheet with every step. A page never drops a detail; it moves it one level down.

## Buttons

| Purpose | Style |
| --- | --- |
| The one main action | `.klein(.primary)` |
| The other choice beside it | `.klein(.secondary)` |
| An action beside text | `.klein(.plain, size: .small)` |
| A symbol | `Label` with `.labelStyle(.iconOnly)` and `size: .icon` |
| Content that is itself the button | `.kleinContent` |
| A symbol over the page | `.kleinFloating` |

`wide: true` fills a panel's width. `role: .destructive` and `.disabled(...)` are handled by the style. The default fill is `#1B4ED8` in light mode and `#346BF1` in dark mode; a theme brings its own.

A page with a line under its title uses `.title(_:subtitle:)`. In dark mode the ground, cards and bubbles are a step lighter on a sheet than on the page below it; `Theme` does that by itself, so a sheet needs no colours of its own.

`GroupedList`, `Header`, `ValueRow`, `ChoiceRow`, `CopyButton`, `ProblemText`, `Notice` and `DoneButton` cover what several pages share.

## Screens

`Sources/Remote` opens a computer's real screen (the protocol is in `docs/remote-control-internals.md`). The parts that decide something use no UIKit and are covered by `Tests/RemoteChecks.swift`:

| File | What it decides |
| --- | --- |
| `RemoteWire` | Messages, the video header, and Annex B to length-prefixed H.264 |
| `ScreenPlace` | What a screen is called, and how long a passed Face ID check counts |
| `KeyLayouts`, `KeyHands`, `TypingEngine` | The keyboards, which finger is on which key, and what that becomes: text, keys, chords, repeats |
| `PointerEngine` | Taps, drags, scrolling, zooming, and how the picture follows the pointer |
| `ScreenLayout` | Where the picture, keys and trackpad go in every posture |

`ScreenSession` owns the connection, `ScreenLink` the socket and the video, `ScreenCanvas` and `KeyboardView` the touches, and `ScreenView` puts them together. Characters go out as text, so the computer's keyboard layout doesn't matter; keys that act and chords go out as keys. A modifier is sent only once something uses it. Holding Command or Super by itself for a moment presses it alone, which opens launchers on Linux.

A computer is always named as it was paired, never as it names itself. A screen reached through another computer, or an agent's own desktop, says so in the toolbar, where the agent asks for you, in the Face ID prompt and wherever a password is typed. A relayed computer never replaces the line of a paired one.

Face ID is asked before a screen opens and again whenever the app has been away for more than a minute. Until then a cover hides the computer and nothing typed is sent. Turning the setting off asks as well.

The password panel takes the keys' place and leaves the picture in sight. Anything that needs text over a computer's screen belongs inside `ScreenView`, not in a sheet: the cover can't hide a sheet from the app switcher.

Only this screen turns with the phone: `OrientationGate` keeps the rest upright. The Info.plist still lists landscape, because a Duo's inner display otherwise letterboxes the app.

Simulators have no hinge. `-fakeLaptop` pretends a crease across the middle and `-fakeCrease` one down it. To see the inner display's size, run `xcrun devicectl device appResize start --device ID --preferred-size 669x951`. `-screen-asks-first NO` skips Face ID.

Nothing typed is logged, stored or put on the clipboard, and the app switcher shows a cover instead of the computer.

## Pictures, videos and pages under a reply

A turn's result lists its `media`: what the agent showed, then the images it looked at. The paired computer keeps a copy from the moment each was shown, and the app downloads it by id. `MediaFiles` keeps the files in the caches folder and draws small copies. `ReplyMediaView` lays them out and opens the system's own viewer. `PageCard` draws a visualization in a web view that reaches only the script libraries the desktop allows and can't leave its page: a link opens the browser, and a question it asks lands in the composer. Only a computer with a Klein that sends `media` shows any.

## Files that replies link to

`FileLink` reads a link the way the computer does (`packages/server/src/linked-files.ts`; both have the same test cases). `OpensFiles` makes the links in its content open: put it around anything that shows replies. `FileViewer` picks the view: a page or drawing in `PageView`, a PDF at its page, Markdown, text at its line, and Quick Look for the rest. The computer sends only files a reply of that thread links to, as they are now; `LinkedFiles` keeps the last copy for when the computer is away. Without the `linked-files` capability a path stays plain text.

## Checks

Run `Tests/check-components.sh` with a Swift toolchain. It parses app sources, verifies Xcode target membership, checks that styles come from `Design`, and runs portable checks for tap targets, contrast, permission changes, the GitHub issue draft and screen control. Draft checks run offline.

For native verification, build the Klein scheme in Xcode. Look at a busy thread, a question from the agent and the thread list in light and dark, with a custom theme, at the largest text size, and on a Duo folded and open. Check VoiceOver on the list and the composer, Send and Stop from a keyboard, and reconnecting a paired computer.

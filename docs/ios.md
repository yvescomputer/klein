# Klein for iOS

`apps/klein-ios` is a native SwiftUI companion app. Open **… → Settings → Pair a Computer** on iOS and scan the QR code
from `klein serve` in a terminal or **Settings → Machines → Connections → Remote Access** on
desktop. Klein stores the server URL and token in the Keychain and
reconnects automatically.

The thread list covers every paired computer. Threads that need you come
first, then recent ones. **Working** and **Earlier** open the rest. Tap the
title to show one computer or project. Each row carries its agent's icon. Hold
a row for the time it was last active, its computer and its actions. In a new
thread, tap the title to change the computer or project, and the model to
change the agent, model, effort or permissions.

**Settings** holds the paired computers, the app's appearance and Face ID for
screens. Change the desktop app's own settings on the computer.

Use **Settings → Report an Issue** to open a GitHub draft with the Klein
version and iOS filled in. For private feedback or if you lack repository
access, choose the email there.

Sessions stream live over klein-remote/1: rendered markdown (headings, lists,
tables, highlighted code), a compact tool log, approvals, interrupt, and
transcript history restored from the server on reattach. The connection looks after itself: a keepalive closes sockets that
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

## Build it

You need a Mac with Xcode and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
cd apps/klein-ios
xcodegen generate
open Klein.xcodeproj
```

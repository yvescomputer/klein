# Remote control internals

`klein-kit/packages/protocol/src/remote.ts` is the wire, `klein-kit/packages/server/src/remote-control.ts`
what an application plugs into the server, `klein-kit/packages/computer/src/remote/`
the part that runs a screen. This page covers what those types don't: how the
native helper talks, how video is paced, and what must stay true.
What only a person at a Mac can check is in
[Five minutes at a real Mac](remote-control-mac-check.md).

## The native helper

One process per open session, started by `ScreenHost`:

- Linux: `klein-screen` (`apps/klein/native/klein-screen`), for `$WAYLAND_DISPLAY`.
- macOS: `Klein Computer.app`'s executable with `--remote-screen`, so it uses
  the Screen Recording and Accessibility grants Klein Computer already has.
- `--status` as an additional argument: print one `status` message and exit.

**stdin**: one JSON object per line. Everything in `RemoteClientMessage`
except `ack`, `ping`, `pause` and `resume`, which `ScreenHost` handles, plus:

| Message | Meaning |
| --- | --- |
| `{"t":"start","display"?,"viewOnly","nested","relock"?}` | Always first. `relock`: lock the screen at the end even if it wasn't locked now, for the session this one takes over from. |
| `{"t":"credit","n":1}` | May send `n` more frames. |
| `{"t":"bitrate","kbps"}` | New target. |
| `{"t":"stop","relock"?}` | Release everything held and exit. End of stdin does the same. `relock: false`: the session taking over will lock the screen. |

`start` may be followed by `stop` at once: a session that ends before its
picture came up can still owe the lock of the one it took over from.

**stdout**: records of `u8 kind, u32 big-endian length, payload`.

- kind 1: one complete binary wire frame, `encodeRemoteVideo`'s layout.
- kind 2: one JSON message, UTF-8. Everything in `RemoteHostMessage` except
  `hello`, `pong` and `end`, plus:
  - `{"t":"status","platform","available","unavailable"?,"message"?,"locked","displays":[RemoteDisplay]}`
    first after `start`, and for `--status`. After `start` it may add
    `display`, the one it starts with, and `cursor`, for `hello` (default true).
    macOS adds the booleans `accessibility` and `screenRecording`.
  - `{"t":"fatal","message"}` before exiting on its own.

**stderr**: diagnostics. Never a key, text, password or window title.

## Keys

- Viewers send plain characters as `text`, never as `key`: the host's layout
  must not decide what a password contains. The helper types `text` with the
  real key and modifiers that produce each character in the current layout
  when there is one, and as a Unicode event otherwise.
- The helper repeats a held non-modifier `key` itself where the system
  doesn't do that for synthetic keys (macOS): after 400 ms, every 35 ms.
- Dead man's switch: while a viewer holds a key or button it sends at least a
  `ping` every 250 ms. After 1 s of silence with something held, `ScreenHost`
  sends the helper `release`. A stalled link never deletes a paragraph.
- The phone pings every 2 s when idle. After 3.5 s without an answer it says so
  over the picture, and after 7 s it gives the link up and opens another.

## Pacing

The helper encodes the newest screen contents only when it holds a credit and
something changed, so a slow link lowers the frame rate and never builds up
lag. TCP is reliable and frames are never skipped once encoded, so a keyframe
is needed only at the start, after `refresh` or `resume`, and when the size or
encoder changes. `ScreenHost` grants credits so that unacknowledged frames
cover about one round trip (2 at least, 8 at most), and moves the bitrate with
the measured delivery rate. The first big frame already tells how fast the
link is, so a slow one is not flooded while the rate settles.

The pointer is sent apart from the picture only where the helper knows the
picture doesn't contain it. On Sway, in a nested compositor and with Hyprland's
`no_hardware_cursors` it is drawn into the picture, and `hello` says
`cursor: false`.

## One screen, one controller

The newest controlling session on a screen ends the one before with
"replaced", once its media socket is up; that is how a phone gets back in after
changing networks. The ended session hands on its duty to lock the computer
instead of locking it in the new one's face. A view-only session stays, unless
it comes from the same `device`.

"The same device" is the `deviceId` a viewer sends in `remote.open`: random,
made once and kept. Without one it is the name and, for telling the person at
the computer that someone new came in, the address too.

## Locking again

A screen that was locked when a session came, and that a key, a button, text or
`unlock` was sent to, is owed a lock. `ScreenHost` keeps that debt per screen,
not per session: it goes to the next session if there is one, and the last one
to leave pays it. A new session that begins while the old helper is still at it
starts with `relock: true`.

A password sent just before the end may still be under check, and a screen
that is still locked can't be locked. So `klein-screen` waits up to 6 s after
the last typing for the locker to accept it, then locks. `ScreenHost` gives a
helper 20 s to exit after `stop` before it kills it; the helper's own alarms
are at 20 and 22 s.

## Sessions nobody uses

A controlling session closes after 10 minutes without a key, button, pointer,
scroll, text or button press in the viewer (lock, wake, another display), even
while someone watches. A view-only session has no input, so there any message
counts, a `ping` too.

## Handoffs

A device is shown one handoff per chat, the first that still waits; the next
appears when that one is finished. A screen opened for a handoff is bound to
it and closes with it, and one that is already finished can't be opened.

An `end` with `closed` or `failed` is nobody's decision: a connection went, or
Klein or its helper is restarting. Viewers open the screen again by themselves,
waiting longer each time, and give up when it keeps closing within ten seconds.
Every other reason ends it until the person asks again.

## Whom to believe

A paired computer is another machine. What it says about itself and what its
screen sends is parsed field by field in `remote.ts` (`parseRemoteComputer`,
`parseRemoteHostMessage`), by the viewer and by a computer passing it on. A new
field or message needs its line there too, or relays drop it.

Input that comes too fast slows its socket down and is never dropped: a missing
character is a wrong password.

`RemoteComputer.host` is the certificate fingerprint, so a device that reaches
one computer both directly and through another shows it once.

## What must stay true

- Off until its owner turns it on, at that computer. No remote setting, agent
  tool or paired client can turn it on.
- TLS only.
- Nothing typed is logged, stored, put in an error message, sent to an agent
  or written to a clipboard. This covers `key`, `text` and `unlock`.
- Agents can ask for a handoff. They can't open a session, see its video or
  send input through it.
- The person at the computer sees who is controlling it and can stop it.
- When a session ends for any reason, including a killed process at either
  end, no key or button stays down.
- A computer that was locked when a session began is locked again after it, if
  that session typed or clicked at its lock screen. This includes a password
  still being checked when the session ends. If someone at the computer
  unlocked it instead, it stays open.

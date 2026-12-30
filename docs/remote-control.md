# Remote control

See and use your own Mac or Linux computer from your iPhone, or from Klein on
another computer: the live screen, a pointer and a keyboard. It is made for
the moment something at home wants a password while you are out.

This is you at the controls. Agents using apps is something else, described in
[Klein Computer](computer-use.md).

## Turn it on

1. On the computer you want to reach, open **Settings → Machines** and set
   **Paired devices may** to **Chat, work and use the screen**. Klein asks once
   more before it does. The screen is off until then, and only that choice, made
   at that computer, opens it: not your phone, not another computer and not an
   agent. It comes with work, since whoever uses your screen can run anything.
2. If you haven't paired anything yet, press **Pair a device…** on the same page.
   Devices reach each other over Tailscale.
3. On a Mac, allow **Screen Recording** and **Accessibility** for *Klein
   Computer*. The same page shows which one is missing, and its **Allow…**
   button brings up the system's own prompt. Grant them while you are at the
   Mac: nobody can press that button from afar.

Every device you paired with that computer can then open its screen. If you
gave a device away, revoke it in Remote Access. A computer where only the
screen was on in an older Klein keeps just that, shown as **As set before**.

## Use it

**From your iPhone**, open **… → Screens** and choose the computer. Computers this
one is paired with are listed too, if remote control is on at both. They say
*through* which computer they are reached.

- On an iPhone Duo, half open, the screen stands above the fold and a full
  keyboard with a trackpad lies below it.
- Klein asks for Face ID before it shows a screen, and again when you have been
  away for more than a minute. You can turn that off in the app's **Settings**.
- A tap on the picture clicks at once, and two fingers zoom.

**From Klein on another computer**, open **Settings → Machines** and press
**Open screen** on its row.

- Click into the picture and type. Everything you type goes there, Klein's own
  shortcuts included. **Shift Esc** gives you the keyboard back.
- Between a Mac and Linux, Ctrl and ⌘ trade places, so Copy stays the same keys
  under your fingers. The checkbox below the picture turns that off.
- With more than one display, pick which one you see.
- One device controls a computer at a time. The newest one wins, so a phone
  that changed networks gets straight back in.
- A lost connection comes back by itself. Nothing you were holding down stays
  down there.
- A screen nobody types or points at closes after 10 minutes, even if you are
  still watching. One you may only look at stays open.

## Passwords

Press **Password**, type it, and Klein types it into whatever has the keyboard
on that computer, with Return after it if you like. It works with any
keyboard layout, never goes through the clipboard, and is gone from Klein as
soon as it is sent.

When the computer is locked, the same place says so and offers **Unlock**. A
computer you unlock this way is locked again when you leave. If someone
sitting at it unlocks it, it stays open.
Whether a Mac lets its lock screen be seen and typed into from outside depends
on the version of macOS and how it is managed. When it doesn't, Klein tells
you, and somebody has to unlock that Mac in person.

After a restart, a Mac with FileVault or a Linux machine at its login screen
can't be reached: Klein isn't running yet.

## When an agent needs you

Agents know about this. When one is stopped by a password, a code, a system
dialog or a lock screen, on this computer or on a paired one, it can hand you
the step instead of giving up:

- Its chat shows **Your turn on Studio: …** with what it needs, and your
  devices get the same request while remote control is on here.
- Do the step at the computer, on your phone, or with **Open screen** right
  from the card.
- Press **Done**, or **I can't**. From the phone you can add a note. Answering
  in one place settles it everywhere, and the screen opened for it closes.

The agent waits up to 25 minutes, then says what it needed and stops. Closing
or interrupting the chat takes the request back. On Linux, a step in the
agent's own private desktop opens that desktop on your phone rather than your
real screen.

The agent never gets the picture, what you type or a way in. It hears that you
are done, declined or didn't answer, plus your note.

## Who can see what

- Everything is encrypted from end to end of each connection (TLS), and only
  devices you paired get that far. When your phone reaches a second computer
  through this one, this one passes the picture and your typing along: it
  doesn't keep or look at either, but it is in the middle, so pair only
  computers you trust.
- Keys, text and passwords are never written to a log, a file, an error
  message or the clipboard, and no agent sees them.
- The person at the computer gets a notification when someone new comes in. As
  long as a screen is open, Klein's window says who has it, with **Stop**, and
  a look your agents gave Klein steps aside so it can't cover that.
  Choosing less ends every session at once.
- **Who used this screen** keeps the last 50, on that computer only: when, which
  device and its address. Never what was done.
- If Remote Access only allows read-only chats, devices can look but not type.
- Pairing is the key to all this. Whoever has an unlocked, paired phone in hand
  has your computer in hand too.
- A program already running as you on that computer could do all of this
  without Klein. The choice protects against devices and agents using Klein,
  not against software you run yourself.

## Limits

- Klein has to be running on the computer, awake and online. It can't wake a
  sleeping one.
- Macs need macOS 14 or newer. On Linux it needs Hyprland or Sway. GNOME, KDE and
  Windows screens aren't supported yet; the Machines page says so there.
  Windows can still be the computer you look from.
- A headless `klein serve` has no screen to offer.
- No sound, no file transfer and no shared clipboard.
- Through a second computer means one stop, not two: it only passes on
  screens of computers it is paired with itself.

How it works inside: [Remote control internals](remote-control-internals.md).

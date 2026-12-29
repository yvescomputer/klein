# Remote control: five minutes at a real Mac

The tests run Klein's real Mac helper against a made-up Mac: drawn pictures,
input that is only written down. What macOS itself allows can only be seen by a
person at a Mac. Do this once on every new version of macOS, and before a
release that touches `KleinRemoteScreen`.

You need the Mac with the Klein you are checking, open and in front of you, its
login password, and an iPhone paired with it (**Settings →
Machines**). Use a signed build, from the DMG: macOS ties a development
build's permissions to that one build. Start it from Terminal with
`/Applications/Klein.app/Contents/MacOS/Klein` to see the helper's messages;
they start with `klein remote control:` and never contain what you type.

## 1. Permissions

1. Open **Settings → Machines** and set **Paired devices may** to **Chat, work
   and use the screen**.
   - *Should:* Klein asks first, and no system prompt appears by itself.
     **Screen Recording** and **Accessibility** each have an **Allow…** row
     while they are missing, and no row once granted.
2. If one is missing, look at the Mac on the phone: **… → Screens** in the
   thread list.
   - *Should:* the Mac can't be opened, and the line under it says what to
     allow for *Klein Computer*.
3. Press **Allow…**, turn both on in System Settings, then **Check again**.
   - *Should:* the prompts and both lists in System Settings say **Klein
     Computer**, not Klein, Electron or Terminal. Both rows go
     away.
   - *Report:* the name you saw, or that a row stays on **Allow…** after you
     granted it, and whether restarting Klein changes that.

## 2. The picture

1. On the phone, open **Screens** and choose the Mac.
   - *Should:* Face ID, then the Mac's screen within about two seconds. The Mac
     shows a notification, and Klein's window says who is controlling it, with
     **Stop**. Text is sharp a moment after things stop moving.
2. Open a large window on the Mac, then drag it around.
   - *Should:* it follows smoothly. **More** (•••) shows *Responds in … ms*.
   - *Report:* a black picture, wrong colours, a picture that stops or stays
     blurry, with that number and the kind of connection (same Wi-Fi, mobile).
3. If there is a second display, choose it on the phone.
   - *Should:* clicks land where you tap, on that display.

macOS may ask, now or weeks later, whether Klein Computer may go on recording
the screen. Answer **Allow**, and note when it asked.

## 3. Typing

1. In TextEdit, click into a new document **from the phone** and type
   `aA1! @\{}€ß é` with the phone's keyboard. Then hold Backspace.
   - *Should:* exactly these characters, whatever keyboard layout the Mac uses,
     and Backspace repeats until you let go, not a moment longer.
   - *Report:* what came out, and the Mac's layout (**System Settings →
     Keyboard → Input Sources**).
2. Press ⌘A and ⌘C on the phone's keys, then ⌘V.
   - *Should:* they do what they do on the Mac.
3. In Safari, open any website's sign-in page and click into its password field
   from the phone.
   - *Should:* the phone's **Password** key lights up within a second.
4. Press **Password**, turn off **Press Return after**, and send the made-up
   password `Test-€ß{1}`. Let the page show it.
   - *Should:* the same text in the field. Paste into TextEdit: the clipboard
     still holds what it held before.

## 4. A system password dialog

1. In Terminal on the Mac, run this. It asks for an administrator and then does
   nothing:

   ```sh
   osascript -e 'do shell script "true" with administrator privileges'
   ```

   - *Should:* the dialog is visible on the phone, and **Password** lights up.
2. From the phone, click into its password field, press **Password** and send
   the Mac's real password, with Return.
   - *Should:* the dialog closes and Terminal shows no error.
   - *Report, separately:* whether the dialog was visible, whether a tap reached
     it, and whether the text did.

## 5. Lock, unlock, lock again

This decides whether you can get in while you are away, so do it with nobody
touching the Mac.

1. Lock the Mac with ⌃⌘Q on its own keyboard, then open its screen from the
   phone.
   - *Should:* the phone says **Locked** and asks for the password. **Use the
     Live Screen** shows the lock screen, or says that macOS doesn't show it.
     Both are fine: note which one.
2. Enter a wrong password.
   - *Should:* after about six seconds, the phone says the Mac stayed locked.
3. Enter the right one.
   - *Should:* the Mac unlocks within a few seconds and its desktop appears on
     the phone.
   - *Report:* the exact message if it doesn't. *Doesn't let Klein type at its
     lock screen* means macOS refused the keys; *stayed locked* means they
     arrived but weren't accepted. Say which macOS it is, whether the Mac is
     managed, and whether the display was off.
4. Close the screen on the phone.
   - *Should:* the Mac locks again within about two seconds.
5. Do 1 and 3 once more, then turn on Airplane Mode on the phone instead of
   closing the screen.
   - *Should:* the Mac locks by itself within half a minute.
   - *Report:* **a Mac that stays unlocked in step 4 or 5 is a release
     blocker.**
6. Unlock it by hand, open its screen from the phone, and close it.
   - *Should:* it stays unlocked. Only a Mac you unlocked from the phone is
     locked when you leave.
7. Lock the Mac, open its screen from the phone and type nothing. Unlock it by
   hand, then close the screen on the phone.
   - *Should:* it stays unlocked: the phone didn't open it.
8. Turn the display off (**Apple menu → Lock Screen**, then wait, or
   `pmset displaysleepnow`), and open it from the phone.
   - *Should:* the display wakes, and step 3 works.

## 6. Stopping it

1. With the screen open on the phone, hold Shift there and press **Stop** in
   Klein's window on the Mac.
   - *Should:* the phone says that someone at the Mac ended it, and typing on
     the Mac's own keyboard gives small letters.
2. Turn **Let me control this computer from my devices** off.
   - *Should:* the phone can't open the Mac any more, and says where to turn it
     on.

## What to send

The step, what happened instead, the macOS version, the Mac's model, its
keyboard layout, and the `klein remote control:` lines from Terminal. Never the
password you typed.

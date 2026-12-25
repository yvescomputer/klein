# Klein Computer bar widget

`klein.computer` puts one icon in the Omarchy bar while a Klein agent uses the
computer, and nothing at all otherwise.

- The icon pulses in the theme's accent while an agent works, and turns amber
  while one waits for you: a card to answer in the chat, a step handed to you,
  or an agent desktop you took over.
- Click it for the panel: each chat using the computer with the app it is in,
  what it did last, and **Watch** (opens the chat's live view in Klein) and
  **Stop** (that chat only). **Stop all** stops every agent; so does a middle
  click on the icon, and `omarchy-shell klein.computer stopAll`.
- `Esc` closes the panel, `Tab` moves to the next bar panel, `j`/`k` scroll.

## Data

The widget is a display only. Each running Klein writes
`~/.local/state/klein/computer/<pid>.json` (atomically, on every change; a
Klein that never used the computer writes none, and removes its file when it
quits):

```json
{
  "version": 1,
  "active": true,
  "paused": false,
  "updatedAt": "2026-10-06T09:41:00.000Z",
  "pid": 12345,
  "klein": ["/usr/bin/klein"],
  "sessions": [
    {
      "chatId": "6f1c…",
      "chatTitle": "Book the train",
      "app": "Agent Chromium",
      "lastAction": "Clicked in Agent Chromium",
      "since": "2026-10-06T09:38:12.000Z",
      "state": "working",
      "waitingForUser": false
    }
  ]
}
```

`state` is one of `working`, `waiting`, `user` (you took the desktop over or
popped it out), `paused`, `stopped` and `idle`. `klein` is the command that
reaches the Klein that wrote the file; Watch and Stop run that chat's own
Klein's command with `--computer-show=<chat>` and `--computer-stop=<chat>`,
and Stop all runs `--computer-stop` for every Klein using the computer. The
widget reads the files every second and skips any whose process is gone, so
a Klein that crashed leaves no icon behind.

## Install

Settings > Computer use > *Bar widget* in Klein copies this folder to
`~/.config/omarchy/plugins/klein.computer` (after `omarchy plugin validate`)
and runs `omarchy plugin enable klein.computer`. To remove it:
`omarchy plugin disable klein.computer`, then delete the folder.

import QtQuick
import Quickshell
import Quickshell.Io

// The display side of Klein Computer. Each running Klein writes who is using
// the computer to ~/.local/state/klein/computer/<pid>.json (atomically, on
// every change; an installed Klein and a dev build each have their own).
// This file only reads them: every second, the files of the Kleins that
// still run (so one that crashed never leaves the icon behind), merged.
// Watch and Stop reach the Klein a chat belongs to.
Item {
  id: root
  visible: false

  readonly property string home: Quickshell.env("HOME") || ""
  readonly property string stateHome: Quickshell.env("XDG_STATE_HOME") || home + "/.local/state"
  readonly property string stateDir: stateHome + "/klein/computer"
  readonly property string themeColorsPath: stateHome + "/omarchy/current/theme/colors.toml"

  // The live Kleins' records, each with its sessions.
  property var records: []

  // Every live Klein's sessions; each carries the command that reaches its Klein.
  readonly property var sessions: {
    var all = []
    for (var i = 0; i < records.length; i++) {
      var list = Array.isArray(records[i].sessions) ? records[i].sessions : []
      for (var j = 0; j < list.length; j++) all.push(Object.assign({}, list[j], { klein: kleinOf(records[i]) }))
    }
    return all
  }
  readonly property bool active: sessions.length > 0
  // Stopped for every chat: every Klein with sessions is stopped.
  readonly property bool paused: active && records.every(function(record) { return !hasSessions(record) || record.paused === true })
  readonly property bool working: active && hasState("working")
  readonly property bool waiting: active && sessions.some(function(session) { return session.waitingForUser === true })

  // Amber for "waiting for you": the theme's yellow, as Klein's own UI uses.
  property color amber: "#e0a030"

  function hasState(state) {
    for (var i = 0; i < sessions.length; i++) if (sessions[i].state === state) return true
    return false
  }

  function hasSessions(record) {
    return Array.isArray(record.sessions) && record.sessions.length > 0
  }

  // How a Klein is reached: the command it wrote, plus --computer-show / --computer-stop.
  function kleinOf(record) {
    return Array.isArray(record.klein) && record.klein.length > 0
      && record.klein.every(function(part) { return typeof part === "string" && part.length > 0 })
      ? record.klein : ["klein"]
  }

  // Chat ids are Klein's UUIDs; anything else never reaches a command line.
  function validChat(chatId) {
    return /^[A-Za-z0-9-]{1,64}$/.test(String(chatId || ""))
  }

  function show(session) {
    if (session && validChat(session.chatId)) Quickshell.execDetached(session.klein.concat(["--computer-show=" + session.chatId]))
  }

  function stop(session) {
    if (session && validChat(session.chatId)) Quickshell.execDetached(session.klein.concat(["--computer-stop=" + session.chatId]))
  }

  // Every Klein using the computer (or, with none, every one that runs).
  function stopAll() {
    var using = records.filter(hasSessions)
    var targets = using.length > 0 ? using : records
    for (var i = 0; i < targets.length; i++) Quickshell.execDetached(kleinOf(targets[i]).concat(["--computer-stop"]))
  }

  function parse(output) {
    var next = []
    var parts = String(output || "").split("\u001e")
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].trim() === "") continue
      try {
        var record = JSON.parse(parts[i])
        if (record && typeof record === "object" && record.version === 1 && Number(record.pid) > 0) next.push(record)
      } catch (e) {
        // Klein renames a finished file into place, so a half-written one is never seen;
        // anything unreadable is simply nothing to show.
      }
    }
    // Same records, same objects: the panel's rows are not rebuilt every second.
    if (JSON.stringify(next) !== JSON.stringify(records)) records = next
  }

  // Each live Klein's file, then an ASCII record separator. A file is named
  // by its Klein's pid; one whose Klein is gone is skipped, and so is one
  // whose pid now names a process started at another time (it records its
  // Klein's start time, field 22 of /proc/<pid>/stat).
  Process {
    id: reader
    running: false
    command: ["sh", "-c",
      "for f in \"$1\"/*.json; do p=${f##*/}; p=${p%.json}; case $p in ''|*[!0-9]*) continue;; esac; " +
      "kill -0 \"$p\" 2>/dev/null || continue; " +
      "s=$(sed -n 's/.*\"started\": *\"\\([0-9]*\\)\".*/\\1/p' \"$f\" | head -n1); " +
      "if [ -n \"$s\" ]; then t=$(sed 's/.*) //' \"/proc/$p/stat\" 2>/dev/null | cut -d' ' -f20); [ \"$t\" = \"$s\" ] || continue; fi; " +
      "cat \"$f\" 2>/dev/null && printf '\\036'; done; true",
      "sh", root.stateDir]

    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.parse(text)
    }
  }

  Timer {
    interval: 1000
    running: true
    repeat: true
    triggeredOnStart: true
    onTriggered: if (!reader.running) reader.running = true
  }

  FileView {
    path: root.themeColorsPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      var match = String(text()).match(/^\s*yellow\s*=\s*["']?(#[0-9A-Fa-f]{6})/m)
      if (match) root.amber = match[1]
    }
  }
}

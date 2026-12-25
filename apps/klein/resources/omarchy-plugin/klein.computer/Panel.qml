import QtQuick
import QtQuick.Controls
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui

// Klein Computer in the Omarchy bar: an icon only while a Klein agent uses
// the computer. It pulses in the theme's accent while an agent works and
// turns amber while one waits for you (a card to answer, a step handed to
// you, or a desktop you took over). The panel lists each chat with Watch
// (opens the chat's live view in Klein) and Stop, plus Stop all.
Panel {
  id: root
  moduleName: "klein.computer"
  ipcTarget: "klein.computer"
  manageIpc: false

  readonly property color foreground: bar ? bar.foreground : Color.foreground
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  readonly property color tone: computer.waiting ? computer.amber : Color.accent

  // 0..1, driven while an agent works; the icon's color breathes with it.
  property real pulse: 1

  visible: computer.active
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  function alpha(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }

  function stateLabel(session) {
    switch (String(session.state || "")) {
      case "working": return "Working"
      case "waiting": return "Waiting for you"
      case "user": return "You have control"
      case "paused": return "Paused"
      case "stopped": return "Stopped"
      default: return "Idle"
    }
  }

  function summary() {
    if (computer.paused) return "Stopped"
    if (computer.waiting) return "Waiting for you"
    if (computer.working) return computer.sessions.length === 1 ? "An agent is working" : computer.sessions.length + " chats are using it"
    return computer.sessions.length === 1 ? "One chat has a desktop" : computer.sessions.length + " chats have desktops"
  }

  onOpenedChanged: if (opened) Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  onVisibleChanged: if (!visible && opened) close()

  Main {
    id: computer
  }

  SequentialAnimation on pulse {
    running: computer.working && !computer.waiting
    loops: Animation.Infinite
    NumberAnimation { to: 0.35; duration: 700; easing.type: Easing.InOutSine }
    NumberAnimation { to: 1; duration: 700; easing.type: Easing.InOutSine }
    onRunningChanged: if (!running) root.pulse = 1
  }

  IpcHandler {
    target: root.ipcTarget
    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
    function stopAll(): string { computer.stopAll(); return "ok" }
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: "󰍹"
    active: computer.working || computer.waiting
    activeColor: root.alpha(root.tone, computer.waiting ? 1 : 0.4 + 0.6 * root.pulse)
    tooltipText: "Klein Computer: " + root.summary()
    onPressed: function(buttonCode) {
      if (buttonCode === Qt.MiddleButton) computer.stopAll()
      else root.toggle()
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(340))
    contentHeight: panel.fittedContentHeight(column.implicitHeight, Style.space(520))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent

      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onMoveRequested: function(dx, dy) {
        if (dy !== 0)
          flick.contentY = Math.max(0, Math.min(flick.contentHeight - flick.height, flick.contentY + dy * Style.space(56)))
      }

      Flickable {
        id: flick
        anchors.fill: parent
        contentWidth: width
        contentHeight: column.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        Column {
          id: column
          width: flick.width
          spacing: Style.space(12)

          PanelHero {
            width: parent.width
            title: "Klein Computer"
            meta: root.summary()
            foreground: root.foreground
            fontFamily: root.fontFamily

            iconComponent: Component {
              Text {
                textFormat: Text.PlainText
                text: button.text
                color: root.tone
                font.family: root.fontFamily
                font.pixelSize: Style.font.display
              }
            }
          }

          PanelSeparator { foreground: root.foreground }

          PanelSectionHeader {
            text: "CHATS"
            foreground: root.foreground
            fontFamily: root.fontFamily
          }

          Repeater {
            model: computer.sessions

            Column {
              id: sessionRow
              required property var modelData
              readonly property bool waiting: modelData.waitingForUser === true

              width: column.width
              spacing: Style.space(6)

              Item {
                width: parent.width
                implicitHeight: Math.max(chatTitle.implicitHeight, chatState.implicitHeight)

                Text {
                  id: chatTitle
                  textFormat: Text.PlainText
                  text: String(sessionRow.modelData.chatTitle || "A Klein chat")
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  font.bold: true
                  elide: Text.ElideRight
                  anchors.left: parent.left
                  anchors.right: chatState.left
                  anchors.rightMargin: Style.spacing.sm
                  anchors.verticalCenter: parent.verticalCenter
                }

                Text {
                  id: chatState
                  textFormat: Text.PlainText
                  text: root.stateLabel(sessionRow.modelData)
                  color: sessionRow.waiting ? computer.amber : (sessionRow.modelData.state === "working" ? Color.accent : root.dim)
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                }
              }

              Text {
                textFormat: Text.PlainText
                visible: text !== ""
                width: parent.width
                text: [sessionRow.modelData.app, sessionRow.modelData.lastAction].filter(function(part) { return !!part }).join(" · ")
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                elide: Text.ElideRight
              }

              Row {
                spacing: Style.spacing.md

                Button {
                  text: "Watch"
                  bordered: true
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  fontSize: Style.font.bodySmall
                  verticalPadding: Style.spacing.controlPaddingY
                  onClicked: {
                    computer.show(sessionRow.modelData)
                    root.close()
                  }
                }

                Button {
                  text: "Stop"
                  bordered: true
                  enabled: sessionRow.modelData.state !== "stopped"
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  fontSize: Style.font.bodySmall
                  verticalPadding: Style.spacing.controlPaddingY
                  onClicked: computer.stop(sessionRow.modelData)
                }
              }
            }
          }

          PanelSeparator { foreground: root.foreground }

          Button {
            width: parent.width
            text: computer.paused ? "Stopped: resume it in Klein" : "Stop all"
            enabled: !computer.paused
            bordered: true
            foreground: Color.urgent
            fontFamily: root.fontFamily
            fontSize: Style.font.bodySmall
            verticalPadding: Style.spacing.controlPaddingY
            onClicked: computer.stopAll()
          }
        }
      }
    }
  }
}

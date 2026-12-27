import { useState } from "react";
import { ArrowUpRight } from "./icons/index.js";
import { Button, Disclosure, Row } from "./controls.js";
import { SUPPORT_EMAIL, type MenuCommand } from "../shared/ipc.js";
import { keysFor, shortcutLabel } from "./shortcuts.js";
import { SupportDiagnostics } from "./support-diagnostics.js";

const MENU_LABELS: Record<MenuCommand, string> = {
  search: "Search chats and commands",
  find: "Find in chat or document",
  "open-project": "Open a project folder",
  "new-tab": "Start a new chat (press again for another project)",
  "close-tab": "Settle this chat, or close one not sent yet",
  "reopen-tab": "Reopen the last settled or closed chat",
  "next-tab": "Back to the chat you were in before, and further with each Tab",
  "prev-tab": "The other way through recent chats",
  "next-attention": "Next chat that needs you",
  review: "Review changes",
  run: "Toggle terminal panel",
  checklist: "Show the checklist",
  "choose-model": "Choose the agent and model",
  dictate: "Start or stop dictating a message",
  "pin-chat": "Pin or unpin this chat",
  "settle-chat": "Settle this chat and open the next unread reply",
  "toggle-history": "Toggle the sidebar",
  "toggle-live-ui": "Pause or resume custom UI when active",
  settings: "Open settings",
  help: "Open help and feedback",
};

function shortcuts(): [string, string][] {
  const commands = Object.keys(MENU_LABELS) as MenuCommand[];
  return [
    ...commands.map((command): [string, string] => [MENU_LABELS[command], keysFor(command)]),
    ["Settle focused sidebar chat", "E"],
    ["Snooze focused sidebar chat", "S"],
    ["Mark focused sidebar chat unread", "U"],
    ["New chat in this project", shortcutLabel("CmdOrCtrl+N")],
    ["Jump to a chat by its number, shown while you hold the first key", shortcutLabel("CmdOrCtrl+1–8")],
    ["Jump to the last chat", shortcutLabel("CmdOrCtrl+9")],
    ["Next chat in the list", shortcutLabel("Ctrl+PageDown")],
    ["Previous chat in the list", shortcutLabel("Ctrl+PageUp")],
    ["Stash or restore a draft", shortcutLabel("CmdOrCtrl+S")],
    ["Bring back an earlier message, from an empty composer", "↑"],
    ["Send, or add to the turn under way (Cursor, OpenCode and Pi queue it)", "Enter"],
    ["Queue for after the turn", shortcutLabel("Alt+Enter")],
    ["Send and jump to the next waiting or finished chat", shortcutLabel("CmdOrCtrl+Enter")],
    ["Reload the window", shortcutLabel("CmdOrCtrl+R")],
  ];
}

const TROUBLESHOOTING = [
  ["My agent is missing", "Choose Show welcome, install or sign in, then select Check again. For remote chats, check the host."],
  ["My chat is waiting", "Check for pending questions or approvals. Deny unexpected requests. If disconnected, check Machines → Connections before retrying."],
  ["The agent is still starting", "Type and send anyway. The message waits above the composer until the agent is ready, and comes back to the composer if it can't start."],
  ["I need to interrupt a task", "Choose Stop in the composer. Earlier edits remain, so review them before retrying. Queued messages wait for your next one."],
  ["I closed a chat", "On the same computer or server, search by title or by words said in it, or reopen the last settled or closed chat."],
  ["My account hit a limit", "Check Usage or your provider’s account page for the reset time."],
] as const;

const WHATS_NEW = "Export chats in General, opt out of analytics during setup and preview diagnostics before sharing.";

// Search the same labels and platform-specific key combinations that appear on screen.
export function helpSearchEntries() {
  return [
    { section: "help" as const, title: "What’s new", text: `What's new ${WHATS_NEW}` },
    { section: "help" as const, title: "Help & feedback", text: "Getting started Show welcome" },
    { section: "help" as const, title: "GitHub issues", text: `Report issue report an issue report a bug suggest a change private feedback support email ${SUPPORT_EMAIL}` },
    { section: "help" as const, title: "Diagnostics", text: "Copy diagnostics preview" },
    { section: "help" as const, title: "Troubleshooting", text: TROUBLESHOOTING.flat().join(" ") },
    { section: "help" as const, title: "Keyboard shortcuts", text: shortcuts().flat().join(" ") },
  ];
}

export function HelpSection({ onShowWelcome }: { onShowWelcome: (() => void) | undefined }) {
  const [failed, setFailed] = useState<"issue" | "email" | null>(null);
  const openDraft = async (kind: "issue" | "email") => {
    setFailed(null);
    try {
      if (kind === "issue") await window.klein.openIssueDraft();
      else await window.klein.openFeedbackDraft();
    } catch {
      setFailed(kind);
    }
  };
  return (
    <section className="settings-section help-section">
      <Row title="Getting started" hint="Choose Just looking for a read-only chat.">
        {() => onShowWelcome && <Button onClick={onShowWelcome}>Show welcome</Button>}
      </Row>
      <Row
        title="GitHub issues"
        hint={<>
          Draft includes Klein version and platform.<br />
          For private feedback, email{" "}
          <Button variant="link" size="sm" onClick={() => void openDraft("email")}>{SUPPORT_EMAIL}</Button>
        </>}
      >
        {(label) => (
          <Button variant="primary" aria-describedby={label["aria-describedby"]} onClick={() => void openDraft("issue")}>
            Report issue <ArrowUpRight aria-hidden size={14} />
          </Button>
        )}
      </Row>
      {failed === "issue" && <p className="settings-note" role="alert">Couldn’t open your browser. Try again or email {SUPPORT_EMAIL}.</p>}
      {failed === "email" && <p className="settings-note" role="alert">Couldn’t open mail. Write to {SUPPORT_EMAIL}.</p>}
      <Disclosure title="Keyboard shortcuts" className="help-shortcuts">
        <p className="settings-note">Close Settings first. Dialogs and remote desktops may capture shortcuts.</p>
        <dl>
          {shortcuts().map(([title, keys]) => (
            <div key={title}>
              <dt>{title}</dt>
              <dd><kbd>{keys}</kbd></dd>
            </div>
          ))}
        </dl>
      </Disclosure>
      <Disclosure title="Troubleshooting">
        {TROUBLESHOOTING.map(([title, description]) => (
          <div className="settings-label" key={title}><span>{title}</span><small>{description}</small></div>
        ))}
      </Disclosure>
      <Disclosure title="Diagnostics" className="help-diagnostics">
        <SupportDiagnostics />
      </Disclosure>
      <Disclosure title="What’s new">
        <p className="settings-blurb">{WHATS_NEW}</p>
      </Disclosure>
    </section>
  );
}

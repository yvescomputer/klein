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
  "new-tab": "Start a new chat",
  "close-tab": "Close this chat",
  "reopen-tab": "Reopen the last closed chat",
  "next-tab": "Next chat",
  "prev-tab": "Previous chat",
  "next-attention": "Next chat that needs you",
  review: "Review changes",
  run: "Toggle terminal panel",
  checklist: "Show the checklist",
  "choose-model": "Choose the agent and model",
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
    ["Settle a focused chat in the sidebar", "E"],
    ["Snooze a focused chat in the sidebar", "S"],
    ["Mark a focused chat as unread in the sidebar", "U"],
    ["New chat in this project", shortcutLabel("CmdOrCtrl+N")],
    ["Jump to a chat by position", shortcutLabel("CmdOrCtrl+1–8")],
    ["Jump to the last chat", shortcutLabel("CmdOrCtrl+9")],
    ["Stash or restore a draft", shortcutLabel("CmdOrCtrl+S")],
    ["Send and go to the next chat that needs you or is done", shortcutLabel("CmdOrCtrl+Enter")],
    ["Stop a turn from the composer", "Esc"],
    ["Reload the window", shortcutLabel("CmdOrCtrl+R")],
  ];
}

const TROUBLESHOOTING = [
  ["My agent is missing", "Open the welcome screen, follow the install and sign-in steps in a terminal, then choose Check again. For a remote chat, check the agent on the other computer."],
  ["My chat is waiting", "Look for an approval or question. Read the requested action and choose Deny if it looks wrong. If the server disconnected, check Settings → Machines → Connections before sending the task again."],
  ["I need to interrupt a task", "Choose Stop in the composer. Review changes and check for completed actions before you retry. Stopping a turn leaves earlier edits in place."],
  ["I closed a chat", "Search for its title or use Reopen the last closed chat. Check that you’re on the same computer or server."],
  ["My account hit a limit", "Check Settings → Usage for the provider’s reset time when available. Check the provider’s own account page if there’s no estimate."],
] as const;

const WHATS_NEW = "You can now export chat history in General, switch off usage sharing during setup and preview diagnostics here before sharing them.";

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
      <Row title="Getting started" hint="Sign in to an agent and open a folder you trust. Choose Just looking for a read-only first chat.">
        {() => onShowWelcome && <Button onClick={onShowWelcome}>Show welcome</Button>}
      </Row>
      <Row
        title="GitHub issues"
        hint={<>
          Opens a draft with your Klein version and platform.<br />
          Private feedback or no access?{" "}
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
      {failed === "email" && <p className="settings-note" role="alert">Couldn’t open a mail app. Email {SUPPORT_EMAIL} from your preferred service.</p>}
      <Disclosure title="Keyboard shortcuts" className="help-shortcuts">
        <p className="settings-note">Close Settings to use these shortcuts. Dialogs and remote desktops can take over the keyboard.</p>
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

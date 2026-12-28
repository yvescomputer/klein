// Klein Computer in the chat: the cards Klein shows when the agent's tool
// call needs the user (an app's first use, a risky step, a handoff). Watching
// and stopping the agent desktop is the Computer pane's (computer-pane.tsx).

import { AskLine } from "./ask-line.js";
import { Facts } from "./facts.js";
import { Button } from "./controls.js";
import { MenuButton } from "./menu.js";
import { useState } from "react";
import { AppWindow, CircleStop, Globe, Hand, Monitor, MonitorUp, ShieldAlert } from "./icons/index.js";
import type { ChatComputerState, PromptAnswer } from "../shared/ipc.js";
import { REMOTE_SELF } from "../shared/remote.js";
import { showMachines } from "./machine-status.js";
import type { TimelineItem } from "./timeline.js";

/** What the chat's cards ask the app to do with its agent desktop. */
export type ComputerControl = "take-over" | "pop-out";

type ComputerItem = Extract<TimelineItem, { kind: "permission" }> & { computer: NonNullable<Extract<TimelineItem, { kind: "permission" }>["computer"]> };

const CATEGORY_LABELS: Record<string, string> = {
  delete: "Deletes something",
  send: "Sends or posts",
  pay: "Pays or buys",
  submit: "Submits final work",
  install: "Installs software",
  settings: "Changes settings",
  credentials: "Uses credentials",
  other: "A risky step",
};

const ANSWER_LABELS: Record<PromptAnswer | "closed", string> = {
  deny: "Denied",
  allow: "Allowed",
  chat: "Allowed for this chat",
  always: "Always allowed",
  done: "Handed back",
  closed: "No longer needed",
};

/** What a card's yes means, in a sentence or two. */
function promptNote(prompt: ComputerItem["computer"]): string {
  switch (prompt.kind) {
    case "access":
      return prompt.scope === "agent"
        ? "The agent uses a separate profile on its private desktop."
        : prompt.platform === "macos"
          ? "The agent uses this app with your documents and logins. It waits while you work and never moves your pointer."
          : "Uses accessibility to press buttons and fill fields without your mouse or keyboard.";
    case "action":
      return `${CATEGORY_LABELS[prompt.category] ?? "A risky step"}${prompt.app !== undefined ? ` in ${prompt.app.name}` : ""}`;
    case "enable":
      return `${prompt.platform === "browser"
        ? "The Klein extension uses your login in separate tabs. The agent asks before visiting sites outside your request."
        : prompt.platform === "macos"
          ? "The agent works in your Mac apps without moving your pointer. It waits while you type or click and asks about apps outside your request."
          : "Apps run on a private desktop. The agent asks before using apps outside your request."} Disable in Settings → Computer use.`;
    case "site":
      return `The agent uses your login on all pages of ${prompt.site} in this chat. Always allow saves access in Settings → Computer use.`;
    case "screen":
      return prompt.computer === REMOTE_SELF
        ? "Continue here or on your phone. The agent never sees what you type."
        : `Continue here, on ${prompt.computerName} or on your phone. The agent never sees what you type.`;
    default:
      return prompt.tab !== undefined
        ? "Complete this step in your browser’s Klein tab group, then hand control back."
        : "Complete this step, then hand control back.";
  }
}

export function ComputerCard({
  item,
  onAnswer,
  onTakeOver,
  onPopOut,
  onShowTab,
}: {
  item: ComputerItem;
  onAnswer: (promptId: string, answer: PromptAnswer) => void;
  /** Take the agent desktop over in the Computer pane, to do a handed-off step there. */
  onTakeOver?: (() => void) | undefined;
  /** Put the agent desktop on the user's screen, for their own mouse and keyboard. */
  onPopOut?: (() => void) | undefined;
  /** Bring the agent's tab to the front in the user's own browser. */
  onShowTab?: ((tab: number) => void) | undefined;
}) {
  const prompt = item.computer;
  const answer = (value: PromptAnswer) => () => onAnswer(prompt.id, value);
  const preview = "preview" in prompt && prompt.preview ? `data:image/jpeg;base64,${prompt.preview}` : undefined;
  const handoff = prompt.kind === "handoff";
  /** The step happens in the user's own browser, in one of the agent's tabs. */
  const tab = (prompt.kind === "handoff" || prompt.kind === "action") && prompt.tab !== undefined ? prompt.tab : undefined;
  const showTab = tab !== undefined && onShowTab !== undefined ? () => onShowTab(Number(tab.id.slice(1))) : undefined;
  const Icon = handoff || prompt.kind === "screen" ? Hand
    : prompt.kind === "action" ? ShieldAlert
      : prompt.kind === "site" ? Globe : Monitor;
  const place = prompt.kind === "site" ? (prompt.title ? `${prompt.title} · ${prompt.url}` : prompt.url)
    : tab !== undefined ? (tab.title ? `${tab.title} · ${tab.url}` : tab.url) : undefined;
  if (item.answer !== undefined) {
    return (
      <div className="permission computer-card" data-kind={prompt.kind} role="group" aria-label={item.request.title}>
        <div className="permission-head"><Icon size={14} /><span>{item.request.title}</span></div>
        {prompt.kind === "access" && prompt.detail !== undefined && <div className="permission-command">{prompt.detail}</div>}
        {prompt.kind === "site" && place !== undefined && <div className="permission-command"><Facts text={place} /></div>}
        <div className="permission-resolved">
          {prompt.kind === "enable" && item.answer !== "closed" ? (item.answer === "allow" ? "Turned on" : "Not now") : ANSWER_LABELS[item.answer]}
        </div>
      </div>
    );
  }
  const note = promptNote(prompt);
  const warning = prompt.kind === "access" ? prompt.warning : undefined;
  const actions = prompt.kind === "access" || prompt.kind === "site" ? (
      <>
        <Button size="sm" variant="ghost" onClick={answer("deny")}>Deny</Button>
        <span className="split-button">
          <Button
            size="sm"
            variant="primary"
            onClick={answer("chat")}
            title={prompt.kind === "site" ? "Don't ask again for this site in this chat" : "Don't ask again for this app in this chat"}
          >
            Allow for this chat
          </Button>
          {/* A window with no installed app behind it has nothing to save the choice under. */}
          {(prompt.kind === "site" || prompt.persistable !== false) && (
            <MenuButton
              items={[{ label: "Always allow", hint: "Saved in Settings > Computer use", onSelect: answer("always") }]}
              label="More ways to allow"
              split
            />
          )}
        </span>
      </>
    ) : prompt.kind === "enable" ? (
      <>
        <Button size="sm" variant="ghost" onClick={answer("deny")} title="Not in this chat">
          Not now
        </Button>
        <Button size="sm" variant="primary" onClick={answer("allow")} title="Saved in Settings > Computer use">
          Turn on
        </Button>
      </>
    ) : prompt.kind === "action" ? (
      <>
        <Button size="sm" variant="ghost" onClick={answer("deny")}>Deny</Button>
        {showTab !== undefined && (
          <Button size="sm" variant="ghost" onClick={showTab} title="Show the agent's tab in your browser">
            <AppWindow size={12} /> Show tab
          </Button>
        )}
        <Button size="sm" variant="primary" onClick={answer("allow")}>
          Allow
        </Button>
      </>
    ) : prompt.kind === "screen" ? (
      <>
        <Button size="sm" variant="ghost" onClick={answer("deny")} title="The agent will not try this step itself">
          I can't
        </Button>
        {prompt.computer !== REMOTE_SELF && (
          <Button size="sm" variant="ghost" onClick={() => showMachines({ section: "Screen", id: prompt.computer, handoff: { id: prompt.id, reason: prompt.reason } })}>
            <Monitor size={12} /> Open screen
          </Button>
        )}
        <Button size="sm" variant="primary" onClick={answer("done")}>
          Done
        </Button>
      </>
    ) : (
      <>
        <Button size="sm" variant="ghost" onClick={answer("deny")} title="The agent will not try this step itself">
          I can't
        </Button>
        {showTab !== undefined ? (
          <Button size="sm" variant="ghost" onClick={showTab} title="Bring the agent's tab to the front in your browser">
            <AppWindow size={12} /> Show tab
          </Button>
        ) : (
          <>
            {onTakeOver !== undefined && (
              <Button size="sm" variant="ghost" onClick={onTakeOver} title="Use the agent desktop yourself, in the Computer pane">
                Take over
              </Button>
            )}
            {onPopOut !== undefined && (
              <Button size="sm" variant="ghost" onClick={onPopOut} title="Put the agent desktop on your screen, for your own mouse and keyboard">
                <MonitorUp size={12} /> Show on my screen
              </Button>
            )}
          </>
        )}
        <Button size="sm" variant="primary" onClick={answer("done")}>
          Hand back
        </Button>
      </>
    );
  return (
    <AskLine
      actions={actions}
      busy={item.responding}
      details={
        <>
          {warning !== undefined && <div className="computer-card-warning">{warning}</div>}
          <div className="computer-card-note">{note}</div>
          {prompt.kind === "access" && prompt.detail !== undefined && <div className="permission-command">{prompt.detail}</div>}
          {place !== undefined && <div className="permission-command"><Facts text={place} /></div>}
          {preview !== undefined && (
            <img alt={prompt.kind === "handoff" ? (tab !== undefined ? "The agent's tab" : "The agent's window") : "Where it happens"} className="computer-card-preview" src={preview} />
          )}
        </>
      }
      icon={<Icon size={14} />}
      kind={prompt.kind}
      label={item.request.title}
      summary={warning ?? (prompt.kind === "access" ? prompt.detail : prompt.kind === "site" ? prompt.url : undefined) ?? note}
      title={item.request.title}
      warning={warning !== undefined}
    />
  );
}

/** Paired sessions have no chat tab on the receiving computer. Keep the
 * operator visible and revocation one click away across tab changes. */
export function PairedComputerAccess({ chats }: { chats: ChatComputerState[] }) {
  const [error, setError] = useState<string>();
  const incoming = chats.filter((chat) => chat.pairedFrom);
  if (!incoming.length) return null;
  return (
    <section className="computer-incoming" aria-label="Paired Computer access">
      {incoming.map((chat) => (
        <div className="computer-suspended" key={chat.chatId}>
          <Monitor size={14} />
          <span>
            <Facts text={`${chat.pairedViewing ? "Sharing live view" : "Computer access"} · ${chat.pairedFrom} · ${chat.pairedReadOnly ? "View only" : "Control"}${chat.busy ? ` · ${chat.lastAction || "Working"}` : ""}`} />
          </span>
          <Button size="sm" onClick={() => {
            setError(undefined);
            void window.klein.stopComputer(chat.chatId).catch(() => setError("Couldn’t end access. Try Stop all in the Computer menu."));
          }}>
            <CircleStop size={12} /> End access
          </Button>
        </div>
      ))}
      {error && <div className="review-error" role="alert">{error}</div>}
    </section>
  );
}

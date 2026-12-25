import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Bookmark, File, X } from "./icons/index.js";
import { useMenuPlacement, type MenuPlacement } from "./composer-extras.js";
import { IconButton, ItemButton } from "./controls.js";
import { useDismiss, useMinuteClock } from "./hooks.js";
import { formatAge } from "./state.js";
import type { ComposerContextItem } from "./composer-context.js";

export interface StashedMessage {
  id: string;
  text: string;
  createdAt: number;
  context: readonly ComposerContextItem[];
  owner: string;
  start: number;
  end: number;
}

export function discardStash(message: StashedMessage) {
  for (const item of message.context) {
    if (item.kind === "attachment") {
      void window.klein.discardAttachment(message.owner, item.attachment).catch(() => undefined);
    }
  }
}

// A tab outlives its composer, both on first send and while a session reconnects.
const TabStash = createContext<{ current: StashedMessage[] } | null>(null);

/** Each open tab's stash, for saving it with the tab's draft. */
const stashes = new Map<string, { current: StashedMessage[] }>();
export const stashOf = (tabId: string): readonly StashedMessage[] => stashes.get(tabId)?.current ?? [];

export const MessageStashProvider = memo(
  function MessageStashProvider({
    tabId,
    initial,
    active: _active,
    children,
  }: {
    tabId: string;
    /** What the tab held before a restart. */
    initial: readonly StashedMessage[];
    /** When false across renders, skip re-rendering hidden pane subtrees. */
    active?: boolean;
    children: ReactNode;
  }) {
    const stash = useRef<StashedMessage[] | undefined>(undefined);
    stash.current ??= [...initial];
    useLayoutEffect(() => {
      stashes.set(tabId, stash as { current: StashedMessage[] });
      return () => { stashes.delete(tabId); };
    }, [tabId]);
    useEffect(() => () => stash.current?.forEach(discardStash), []);
    return <TabStash.Provider value={stash as { current: StashedMessage[] }}>{children}</TabStash.Provider>;
  },
  (prev, next) => prev.active === false && next.active === false && prev.tabId === next.tabId,
);

export function useMessageStash() {
  const tab = useContext(TabStash);
  const state = useState<StashedMessage[]>(tab?.current ?? []);
  const [messages] = state;
  useLayoutEffect(() => {
    if (tab) tab.current = messages;
  }, [tab, messages]);
  return state;
}

// Files set aside on the start page still belong to the draft after another
// message starts the chat. Move only the files being restored.
export async function adoptStash(message: StashedMessage, sessionId: string) {
  const files = message.context.flatMap((item) => item.kind === "attachment" ? [item.attachment] : []);
  const adopted = await window.klein.adoptAttachments(message.owner, sessionId, files);
  let index = 0;
  return message.context.map((item) =>
    item.kind === "attachment" ? { ...item, attachment: adopted[index++]! } : item,
  );
}

function preview(message: StashedMessage) {
  const text = message.text.trim() || message.context.map((item) => {
    if (item.kind === "attachment") return item.attachment.name;
    if (item.kind === "thread-reference") return `@${item.title}`;
    if (item.kind === "mention") return `@${item.reference.label}`;
    return item.text;
  }).join(" · ");
  const line = text.replace(/\s+/g, " ");
  if (line.length <= 200) return line;
  const end = new Intl.Segmenter().segment(line).containing(200)?.index ?? 200;
  return line.slice(0, end).trimEnd() + "…";
}

interface StashProps {
  messages: readonly StashedMessage[];
  selected: number | null;
  onSelect: (index: number | null) => void;
  disabled: boolean;
  shortcut: string;
  onRestore: (message: StashedMessage) => void;
  onDiscard: (message: StashedMessage) => void;
}

/** Over the composer, at the right, while something is stashed: a word, and the list over it. */
export function StashMenu(props: StashProps) {
  const { messages, selected, onSelect, disabled } = props;
  const root = useRef<HTMLDivElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const open = selected !== null;
  const placement = useMenuPlacement(open, root, drawer, "end");
  useDismiss(open, root, () => onSelect(null));
  if (!messages.length && !open) return null;
  return (
    <div ref={root} className="stash">
      {messages.length > 0 && (
        <ItemButton
          kind="trigger"
          className="stash-badge"
          aria-expanded={open}
          aria-label={`Stashed messages, ${messages.length}`}
          title={messages.length === 1 ? "1 stashed message" : `${messages.length} stashed messages`}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onSelect(open ? null : 0)} disabled={disabled}>
          <Bookmark size={14} /> <span key={messages[0]!.id} className="stash-name">Stash</span>
        </ItemButton>
      )}
      {open && <StashDrawer {...props} drawer={drawer} placement={placement} />}
    </div>
  );
}

function StashDrawer({ messages, selected, onSelect, shortcut, disabled, onRestore, onDiscard, drawer, placement }: StashProps & {
  drawer: RefObject<HTMLDivElement>;
  placement: MenuPlacement | undefined;
}) {
  const now = useMinuteClock();
  useLayoutEffect(() => {
    drawer.current?.querySelector('[data-highlighted]')?.scrollIntoView({ block: "nearest" });
  }, [selected, drawer]);

  return (
    <div className="stash-drawer" ref={drawer} data-side={placement?.side} style={placement?.style}
      onPointerDown={(event) => event.preventDefault()}>
      <ul aria-label="Stashed messages" aria-live="polite">
        {!messages.length && <li className="stash-empty">Press {shortcut} to stash a draft</li>}
        {messages.map((message, index) => {
          const files = message.context.flatMap((item) => item.kind === "attachment" ? [item.attachment] : []);
          const images = files.filter((file) => file.kind === "image");
          const others = files.length - images.length;
          const snippet = preview(message);
          return (
            <li key={message.id} className="stash-row" data-highlighted={selected === index || undefined}
              onMouseMove={() => onSelect(index)} onFocus={() => onSelect(index)}>
              <ItemButton
                kind="row"
                className="stash-restore"
                disabled={disabled}
                aria-label={`Restore stashed message ${snippet}`} onClick={() => onRestore(message)}>
                <span className="stash-preview" dir="auto">{snippet}</span>
                {images.slice(0, 3).map((file) => <img key={file.id} src={file.previewUrl} alt="" />)}
                {others > 0 && <span className="stash-files"><File size={12} /> {others}</span>}
                <time dateTime={new Date(message.createdAt).toISOString()}>{formatAge(now - message.createdAt)}</time>
              </ItemButton>
              <IconButton
                danger
                size="sm"
                className="stash-delete"
                disabled={disabled}
                aria-label={`Delete stashed message ${snippet}`} onClick={() => onDiscard(message)}>
                <X size={14} />
              </IconButton>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

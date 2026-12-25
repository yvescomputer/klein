import { useCallback, useMemo, useState } from "react";
import { EyeOff, FileText, ImageOff, MessagesSquare, Reply, X } from "./icons/index.js";
import { IconButton, ItemButton } from "./controls.js";
import type { Attachment, PromptInput } from "../shared/ipc.js";
import {
  isInlineReference,
  isMention,
  isThreadReference,
  referenceNote,
  referenceText,
  toReference,
  withQuotes,
  type InlineReference,
  type Mention,
  type Reference,
} from "../shared/references.js";
import { mentionsIn } from "../shared/mentions.js";
import { isPassage } from "../shared/passages.js";
import { sameAttachment } from "./composer-attachments.js";
import { markdownSearchText } from "./find.js";
import { isPdfPath, openDocument } from "./document-links.js";

/** A reply being answered, or a passage of one in the prompt's text with what the user said about it. */
export interface MessageReferenceContextItem {
  id: string;
  kind: "message-reference";
  text: string;
  note?: string;
  /** How the prompt's text has the passage (shared/passages.ts); without one the reply shows above the text. */
  label?: string;
}

export interface AttachmentContextItem {
  id: string;
  kind: "attachment";
  attachment: Attachment;
}

/** Another thread, picked from the `@` menu: the agent gets its latest messages. */
export interface ThreadReferenceContextItem {
  id: string;
  kind: "thread-reference";
  thread: string;
  title: string;
  /** Its `@label` in the prompt's text; without one it shows as a chip above it. */
  label?: string;
}

/** A model, computer or file picked from the `@` menu; the prompt's text has its `@label`. */
export interface MentionContextItem {
  id: string;
  kind: "mention";
  reference: Mention;
}

export type ComposerContextItem = MessageReferenceContextItem | AttachmentContextItem | ThreadReferenceContextItem | MentionContextItem;
export type ComposerContextDraft =
  | Omit<MessageReferenceContextItem, "id">
  | Omit<AttachmentContextItem, "id">
  | Omit<ThreadReferenceContextItem, "id">
  | Omit<MentionContextItem, "id">;

interface ComposerContextDescriptor {
  isDuplicate: (existing: ComposerContextItem, candidate: ComposerContextItem) => boolean;
}

const CONTEXT_DESCRIPTORS: Record<ComposerContextItem["kind"], ComposerContextDescriptor> = {
  "message-reference": {
    isDuplicate: (existing, candidate) =>
      existing.kind === "message-reference"
      && candidate.kind === "message-reference"
      && existing.text === candidate.text
      && existing.note === candidate.note
      && existing.label === candidate.label,
  },
  attachment: {
    isDuplicate: (existing, candidate) =>
      existing.kind === "attachment"
      && candidate.kind === "attachment"
      && sameAttachment(existing.attachment, candidate.attachment),
  },
  "thread-reference": {
    isDuplicate: (existing, candidate) =>
      existing.kind === "thread-reference"
      && candidate.kind === "thread-reference"
      && existing.thread === candidate.thread
      && existing.label === candidate.label,
  },
  // The same label picked again replaces the earlier one (withContextItem).
  mention: { isDuplicate: () => false },
};

function descriptorFor(item: ComposerContextItem): ComposerContextDescriptor {
  return CONTEXT_DESCRIPTORS[item.kind];
}

function nextContextId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `context-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** The items with one more, unless it's empty or already there. */
export function withContextItem(
  current: ComposerContextItem[],
  draft: ComposerContextDraft,
): ComposerContextItem[] {
  const note = draft.kind === "message-reference" ? draft.note?.trim() : undefined;
  const candidate: ComposerContextItem = draft.kind === "message-reference"
    ? {
        id: nextContextId(), kind: "message-reference", text: draft.text.trim(),
        ...(note ? { note } : {}),
        ...(draft.label !== undefined ? { label: draft.label } : {}),
      }
    : { ...draft, id: nextContextId() };
  if (candidate.kind === "message-reference" && !candidate.text) return current;
  // Undo can bring back a passage whose comment has changed since, so each label keeps its own.
  if (candidate.kind === "message-reference" && candidate.label !== undefined) {
    return [...current.filter((item) => item.kind !== "message-reference" || item.label !== candidate.label), candidate];
  }
  if (candidate.kind === "mention") {
    const label = candidate.reference.label.toLowerCase();
    return [...current.filter((item) => inlineReference(item)?.label.toLowerCase() !== label), candidate];
  }
  const descriptor = descriptorFor(candidate);
  return current.some((item) => descriptor.isDuplicate(item, candidate))
    ? current
    : [...current, candidate];
}

/** A reference as the composer holds it. */
export function referenceItem(reference: Reference): ComposerContextDraft {
  if (isMention(reference)) return { kind: "mention", reference };
  if (isThreadReference(reference)) {
    return {
      kind: "thread-reference", thread: reference.thread, title: reference.title,
      ...(reference.label !== undefined ? { label: reference.label } : {}),
    };
  }
  const note = referenceNote(reference);
  return {
    kind: "message-reference", text: referenceText(reference),
    ...(note !== undefined ? { note } : {}),
    ...(isPassage(reference) ? { label: reference.label } : {}),
  };
}

/** The reference an item stands for: none for an attachment. */
export function itemReference(item: ComposerContextItem): Reference | undefined {
  if (item.kind === "message-reference") {
    const { text, note, label } = item;
    return label === undefined ? toReference(text, note) : { text, ...(note !== undefined ? { note } : {}), label };
  }
  if (item.kind === "thread-reference") {
    return { thread: item.thread, title: item.title, ...(item.label !== undefined ? { label: item.label } : {}) };
  }
  return item.kind === "mention" ? item.reference : undefined;
}

/** The reference an item stands for, when the prompt's text is where it shows. */
export function inlineReference(item: ComposerContextItem): InlineReference | undefined {
  const reference = itemReference(item);
  return reference !== undefined && isInlineReference(reference) ? reference : undefined;
}

/**
 * The items that count for this text: a mention or passage only while its label is
 * still there. A deleted one stays with the composer, so undo brings it back
 * whole, but it isn't shown, counted or sent.
 */
export function itemsInText(items: readonly ComposerContextItem[], text: string): readonly ComposerContextItem[] {
  const inline = items.flatMap((item) => inlineReference(item) ?? []);
  if (inline.length === 0) return items;
  const labels = new Set(mentionsIn(text, inline).map((reference) => reference.label));
  return items.filter((item) => {
    const reference = inlineReference(item);
    return reference === undefined || labels.has(reference.label);
  });
}

/** The references among the items, in order. */
export function itemReferences(items: readonly ComposerContextItem[]): Reference[] {
  return items.flatMap((item) => {
    const reference = itemReference(item);
    return reference !== undefined ? [reference] : [];
  });
}

export interface ComposerContextApi {
  items: ComposerContextItem[];
  addItem: (draft: ComposerContextDraft) => void;
  removeItem: (id: string) => void;
  clearItems: () => void;
}

/** Per-chat context that is rendered structurally, then serialized only when sent. */
export function useComposerContext(initial: () => ComposerContextItem[] = () => []): ComposerContextApi {
  const [items, setItems] = useState<ComposerContextItem[]>(initial);

  const addItem = useCallback((draft: ComposerContextDraft) => {
    setItems((current) => withContextItem(current, draft));
  }, []);

  const removeItem = useCallback((id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const clearItems = useCallback(() => setItems([]), []);

  return useMemo(
    () => ({ items, addItem, removeItem, clearItems }),
    [items, addItem, removeItem, clearItems],
  );
}

/**
 * Writes passages and quoted replies out in the text and keeps attachments structured for
 * KleinKit. `typed` is what the user wrote, when `input` is that expanded (a
 * custom command); it and the references are what the conversation shows.
 */
export function buildComposerPayload(
  items: readonly ComposerContextItem[],
  input: string,
  typed: string = input,
  /** Mentions typed out rather than picked, which no item holds. */
  mentions: readonly Reference[] = [],
): PromptInput {
  const references = [...itemReferences(items), ...mentions];
  // The same as the main process works out, so it can tell a command's expansion from quoting.
  const text = withQuotes(input.trim(), references);
  const attachments = items
    .filter((item): item is AttachmentContextItem => item.kind === "attachment")
    .map((item) => item.attachment);
  const shown = typed.trim();
  return {
    text,
    attachments,
    ...(shown !== text ? { shown } : {}),
    ...(references.length > 0 ? { references } : {}),
  };
}

export function ComposerContextStack({
  items,
  onRemove,
  disabled = false,
  imageWarning,
}: {
  items: readonly ComposerContextItem[];
  onRemove: (id: string) => void;
  disabled?: boolean;
  /** Set when the chosen model can't read images: why, for the image tiles. */
  imageWarning?: string | undefined;
}) {
  if (items.length === 0) return null;

  const attachments = items.filter(
    (item): item is AttachmentContextItem => item.kind === "attachment",
  );
  const references = items.filter(
    (item): item is MessageReferenceContextItem => item.kind === "message-reference" && item.label === undefined,
  );
  const threads = items.filter(
    (item): item is ThreadReferenceContextItem => item.kind === "thread-reference" && item.label === undefined,
  );
  if (attachments.length + references.length + threads.length === 0) return null;

  return (
    <div className="composer-context-stack">
      {attachments.length > 0 && (
        <div className="composer-attachment-strip">
          {attachments.map((item) => (
            <ComposerAttachmentPreview
              attachment={item.attachment}
              disabled={disabled}
              imageWarning={imageWarning}
              key={item.id}
              onRemove={() => onRemove(item.id)}
            />
          ))}
        </div>
      )}
      {(references.length > 0 || threads.length > 0) && (
        <div className="composer-reference-row">
          {threads.map((item) => (
            <span className="composer-thread-chip" key={item.id} title={`The agent gets this chat's latest messages: ${item.title}`}>
              <MessagesSquare size={14} />
              <span className="composer-thread-chip-title">{item.title}</span>
              <IconButton
                size="xs"
                aria-label={`Remove ${item.title}`}
                className="composer-context-remove"
                disabled={disabled}
                onClick={() => onRemove(item.id)}
                title="Remove"
              >
                <X size={12} />
              </IconButton>
            </span>
          ))}
          {references.map((item) => (
            <ComposerReply disabled={disabled} item={item} key={item.id} onRemove={() => onRemove(item.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A whole reply the prompt answers: its first line, which opens to all of it. */
function ComposerReply({
  item,
  onRemove,
  disabled,
}: {
  item: MessageReferenceContextItem;
  onRemove: () => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const line = useMemo(() => markdownSearchText(item.text).replace(/\s+/g, " ").trim() || item.text, [item.text]);
  return (
    <div className="composer-reply" data-open={open ? "true" : "false"}>
      <ItemButton
        kind="trigger"
        aria-expanded={open}
        className="composer-reply-open"
        onClick={() => setOpen((current) => !current)}
        title={open ? "Show less" : "Show the whole message"}
      >
        <Reply size={14} />
        <span className="visually-hidden">Replying to: </span>
        <span className="composer-reply-text">{open ? item.text : line}</span>
        {item.note !== undefined && <span className="composer-reply-note">{item.note}</span>}
      </ItemButton>
      <IconButton
        size="xs"
        aria-label="Stop replying"
        className="composer-context-remove"
        disabled={disabled}
        onClick={onRemove}
        title="Stop replying"
      >
        <X size={12} />
      </IconButton>
    </div>
  );
}

function ComposerAttachmentPreview({
  attachment,
  onRemove,
  disabled,
  imageWarning,
}: {
  attachment: Attachment;
  onRemove: () => void;
  disabled: boolean;
  imageWarning: string | undefined;
}) {
  // A preview whose file is gone shows as a file card, not a broken image.
  const [missing, setMissing] = useState(false);
  const dismiss = (
    <IconButton
      overImage
      size="xs"
      aria-label={`Remove ${attachment.name}`}
      className="composer-attachment-dismiss"
      disabled={disabled}
      onClick={onRemove}
      title={`Remove ${attachment.name}`}
    >
      <X size={12} />
    </IconButton>
  );

  const unavailable = attachment.kind === "image" && (missing || !attachment.previewUrl);
  if (attachment.kind === "image" && !unavailable) {
    return (
      <div
        className="composer-attachment-tile"
        data-warning={imageWarning !== undefined ? "true" : "false"}
        title={imageWarning !== undefined ? `${attachment.name}\n${imageWarning}` : attachment.name}
      >
        <img alt={attachment.name} onError={() => setMissing(true)} src={attachment.previewUrl} />
        {imageWarning !== undefined && (
          <span className="composer-attachment-warning">
            <EyeOff size={12} />
          </span>
        )}
        {dismiss}
      </div>
    );
  }

  if (isPdfPath(attachment.name) && attachment.path) {
    // A PDF opens in the document pane, to read it while writing about it.
    return (
      <div className="composer-attachment-card" data-document="true">
        <ItemButton
          kind="trigger"
          className="composer-attachment-card-open"
          onClick={() => openDocument({ path: attachment.path })}
          title={`Open ${attachment.name} beside the chat`}
        >
          <span className="composer-attachment-card-icon">
            <FileText size={16} />
          </span>
          <span className="composer-attachment-card-meta">
            <span className="composer-attachment-card-name">{attachment.name}</span>
            <small>{formatBytes(attachment.size)}</small>
          </span>
        </ItemButton>
        {dismiss}
      </div>
    );
  }

  return (
    <div className="composer-attachment-card" title={attachment.name}>
      <span className="composer-attachment-card-icon">
        {unavailable ? <ImageOff size={16} /> : <FileText size={16} />}
      </span>
      <span className="composer-attachment-card-meta">
        <span className="composer-attachment-card-name">{attachment.name}</span>
        <small>{unavailable ? "Unavailable" : formatBytes(attachment.size)}</small>
      </span>
      {dismiss}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

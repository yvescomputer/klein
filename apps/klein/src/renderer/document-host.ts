import { useCallback, useEffect, useRef, useState } from "react";
import type { AttachmentOwner, DirTarget } from "../shared/ipc.js";
import type { Reference } from "../shared/references.js";
import {
  chatDocument,
  setChatDocument,
  documentLabel,
  documentLink,
  OPEN_DOCUMENT_EVENT,
  passageQuote,
  regionFileName,
  regionQuote,
  type DocumentRequest,
} from "./document-links.js";
import type { DocumentAsk, DocumentOpen } from "./document-pane.js";
import { draftAttachmentsId, onStartPage, type Prefill, type Tab } from "./state.js";

/** The active chat, as the document pane needs it. */
export interface DocumentChat {
  tab: Tab | undefined;
  /** Where a relative link in it points; null where its files aren't on this machine. */
  target: DirTarget | null;
  /** Its folder on disk, to name a file inside it by its relative path. */
  folder: string | undefined;
}

/** A draft has its own document even when other drafts share its project. */
function chatKey(tab: Tab | undefined): string | undefined {
  if (tab === undefined) return undefined;
  return tab.chatId ?? `draft:${tab.id}`;
}

/** What goes to the composer, added to anything already on its way there. */
function withPrefill(current: Prefill | undefined, references: Reference[], attachments: Prefill["attachments"] = []): Prefill {
  return {
    text: current?.text ?? "",
    references: [...(current?.references ?? []), ...references],
    attachments: [...(current?.attachments ?? []), ...attachments],
    nonce: Date.now(),
  };
}

/**
 * The app's side of the document pane: which document it shows, opening one from
 * a link, an attachment or a mention (OPEN_DOCUMENT_EVENT), and "Ask about
 * this", which hands the composer of the chat in front a quote, or a region's
 * image as an attachment, naming the file and page.
 */
export function useDocumentHost({
  activeTab,
  tabIdsKey,
  current,
  updateTab,
  show,
  shown,
}: {
  activeTab: Tab | undefined;
  tabIdsKey: string;
  current: () => DocumentChat;
  updateTab: (tabId: string, update: (tab: Tab) => Tab) => void;
  /** Brings the side panel up on the Document tab. */
  show: () => void;
  /** The Document tab is on screen (after a restart, say): with nothing open it reopens the chat's last document. */
  shown: boolean;
}) {
  const [requests, setRequests] = useState(() => new Map<string, DocumentOpen & { resolved?: boolean }>());
  const tabId = activeTab?.id;
  const key = chatKey(activeTab);
  const request = tabId === undefined ? null : requests.get(tabId) ?? null;
  const nonce = useRef(0);
  const currentRef = useRef(current);
  currentRef.current = current;

  useEffect(() => {
    const ids = new Set(tabIdsKey.split("\n"));
    setRequests((previous) => {
      if ([...previous.keys()].every((id) => ids.has(id))) return previous;
      return new Map([...previous].filter(([id]) => ids.has(id)));
    });
  }, [tabIdsKey]);

  // A switch between two open Document panels doesn't change `shown`.
  useEffect(() => {
    if (!shown || request !== null || tabId === undefined || key === undefined) return;
    const path = chatDocument(key);
    if (path === undefined) return;
    const restored = { path, target: null, nonce: ++nonce.current };
    setRequests((previous) => previous.has(tabId) ? previous : new Map(previous).set(tabId, restored));
  }, [shown, tabId, key, request]);

  // Persist only the accepted request, including when a draft becomes a saved chat.
  useEffect(() => {
    if (request?.resolved && key !== undefined) setChatDocument(key, request.path);
  }, [request, key]);

  const open = useCallback(
    (path: string, target: DirTarget | null, page?: number) => {
      const owner = currentRef.current().tab;
      if (owner === undefined) return;
      const next = { path, target, ...(page !== undefined ? { page } : {}), nonce: ++nonce.current };
      setRequests((previous) => new Map(previous).set(owner.id, next));
      show();
    },
    [show],
  );

  // From anywhere in the renderer: an attachment chip, a mention in a sent prompt.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const { path, page } = (event as CustomEvent<DocumentRequest>).detail;
      open(path, currentRef.current().target, page);
    };
    window.addEventListener(OPEN_DOCUMENT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_DOCUMENT_EVENT, onOpen);
  }, [open]);

  /** A file link a reply's "Open" asked for: true when it was a PDF or HTML file, now in the pane. */
  const openLink = useCallback(
    (link: string, target: DirTarget): boolean => {
      const document = documentLink(link);
      if (document === null) return false;
      open(document.path, target, document.page);
      return true;
    },
    [open],
  );

  const ask = useCallback(
    async (asked: DocumentAsk): Promise<string | undefined> => {
      const { tab, folder } = currentRef.current();
      if (tab === undefined) return "Open a chat to ask about this.";
      const label = documentLabel(asked.path, folder);
      if (asked.kind === "text") {
        const quote = passageQuote(asked.text, label, asked.page);
        updateTab(tab.id, (now) => ({ ...now, prefill: withPrefill(now.prefill, [quote]) }));
        return undefined;
      }
      if (!tab.attachmentsSupported) return "This chat can't take images.";
      // A new chat's files wait under its draft id until its first prompt starts it.
      const owner: AttachmentOwner | null = onStartPage(tab)
        ? { draftId: draftAttachmentsId(tab.id) }
        : tab.sessionId !== undefined && tab.status === "live"
          ? { sessionId: tab.sessionId }
          : null;
      if (owner === null) return "This chat isn't running; send it a message first.";
      const attachment = await window.klein.stageAttachment(owner, {
        name: regionFileName(asked.name, asked.page),
        mimeType: "image/png",
        data: asked.image,
      });
      updateTab(tab.id, (now) => ({
        ...now,
        prefill: withPrefill(now.prefill, [regionQuote(label, asked.page)], [attachment]),
      }));
      return undefined;
    },
    [updateTab],
  );

  return {
    request,
    open,
    openLink,
    ask,
    /** The request's file turned out to be at this absolute path: it no longer depends on a chat. */
    resolved: useCallback((path: string) => {
      if (tabId === undefined || request === null) return;
      setRequests((previous) => {
        if (previous.get(tabId)?.nonce !== request.nonce) return previous;
        if (request.resolved && request.path === path) return previous;
        // The initial page jump is consumed. On return use the reader's saved position.
        return new Map(previous).set(tabId, { path, target: null, nonce: request.nonce, resolved: true });
      });
    }, [tabId, request]),
    close: useCallback(() => {
      if (tabId === undefined || key === undefined) return;
      setChatDocument(key, null);
      setRequests((previous) => {
        const next = new Map(previous);
        next.delete(tabId);
        return next;
      });
    }, [tabId, key]),
  };
}

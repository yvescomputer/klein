// Klein Sites in the window: the question Klein asks in a chat before a site
// goes anywhere (the agent's own question card, answered to Klein), the card
// under a reply for a site it published, and Settings › Sites.

import { Facts } from "./facts.js";
import { Button, ButtonLink, TextField } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "./menu.js";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject } from "react";
import { ExternalLink, Globe, KeyRound, Loader2, Lock } from "./icons/index.js";
import { SITE_HOST_LABELS, type ShownSite, type SiteHost, type SiteQuestion, type SiteSummary } from "../shared/sites.js";
import { nextId, resolvePermission, type TimelineItem } from "./timeline.js";

// ---- the sites, shared by every card and Settings ---------------------------------------------

type SitesSnapshot = SiteSummary[] | "unavailable" | null;
let known: SitesSnapshot = null;
const listeners = new Set<() => void>();
let loading: Promise<void> | undefined;

function setKnown(sites: SitesSnapshot): void {
  known = sites;
  for (const listener of listeners) listener();
}

function load(): void {
  loading ??= window.klein.sites
    .list()
    .then(
      (sites) => { if (known === null) setKnown(sites); },
      () => { if (known === null) setKnown("unavailable"); },
    )
    .finally(() => (loading = undefined));
}

/** A failed request says nothing about whether a site was unpublished. */
export function useSites(): SitesSnapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      if (known === null) load();
      return () => listeners.delete(listener);
    },
    () => known,
  );
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "");
}

function relative(time: number): string {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return new Date(time).toLocaleDateString();
}

export function hostLabel(host: SiteHost): string {
  return host === "tailnet" ? "Tailscale, your devices" : host === "funnel" ? "Tailscale Funnel" : SITE_HOST_LABELS[host];
}

/** The address without its scheme or trailing slash, as a person reads it out. */
function shortUrl(url: string): string {
  return url.replace(/^https:\/\//, "").replace(/\/$/, "");
}

// ---- the question cards ------------------------------------------------------------------------

interface QuestionTab {
  id: string;
  chatId?: string;
  items: TimelineItem[];
}

/** A Klein question at the end of a chat's timeline, drawn as the agent's own question card is. */
export function addSiteQuestion(items: TimelineItem[], question: SiteQuestion): TimelineItem[] {
  if (items.some((item) => item.kind === "permission" && item.request.id === question.id)) return items;
  return [
    ...items,
    {
      kind: "permission",
      id: nextId(),
      request: {
        id: question.id,
        kind: "question",
        title: question.title,
        questions: question.questions,
        ...(question.detail !== undefined ? { detail: question.detail } : {}),
      },
      klein: "sites",
    },
  ];
}

/** Puts Klein's questions in their chats, and the sites list in step, for as long as the window is open. */
export function useSiteEvents<T extends QuestionTab>(
  tabsRef: MutableRefObject<T[]>,
  updateTab: (tabId: string, update: (tab: T) => T) => void,
): void {
  useEffect(
    () =>
      window.klein.sites.onEvent((event) => {
        if (event.type === "list") return setKnown(event.sites);
        if (event.type === "question") {
          const tab = tabsRef.current.find((entry) => entry.chatId === event.question.chatId);
          // No tab shows this chat: nobody can answer, so the call ends now rather than in twenty minutes.
          if (tab === undefined) return void window.klein.sites.answer(event.question.id, null);
          updateTab(tab.id, (current) => ({ ...current, items: addSiteQuestion(current.items, event.question) }));
          return;
        }
        for (const tab of tabsRef.current) {
          if (!tab.items.some((item) => item.kind === "permission" && item.request.id === event.id)) continue;
          updateTab(tab.id, (current) => ({ ...current, items: resolvePermission(current.items, event.id, { resolved: "deny", expired: true }) }));
        }
      }),
    [tabsRef, updateTab],
  );
}

/** Answers a Klein question card, if that's what `requestId` is: true when it was. */
export function answerSiteQuestion<T extends QuestionTab>(
  tab: T | undefined,
  requestId: string,
  allow: boolean,
  answers: Record<string, string[]> | undefined,
  updateTab: (tabId: string, update: (tab: T) => T) => void,
): boolean {
  const card = tab?.items.find(
    (item): item is Extract<TimelineItem, { kind: "permission" }> => item.kind === "permission" && item.request.id === requestId && item.klein === "sites",
  );
  if (tab === undefined || card === undefined) return false;
  if (card.resolved !== undefined) return true;
  updateTab(tab.id, (current) => ({
    ...current,
    items: resolvePermission(current.items, requestId, { resolved: allow ? "allow" : "deny", ...(allow && answers !== undefined ? { answers } : {}) }),
  }));
  void window.klein.sites.answer(requestId, allow ? (answers ?? {}) : null).catch(() => undefined);
  return true;
}

// ---- the card under a reply --------------------------------------------------------------------

function CopyPassword({ id }: { id: string }) {
  return <CopyButton icon={KeyRound} label="Copy password" text={() => window.klein.sites.password(id)} />;
}

/** A site a turn published: where it is, who can open it, and the link. */
export function SiteCard({ site }: { site: ShownSite }) {
  const sites = useSites();
  const current = Array.isArray(sites) ? sites.find((entry) => entry.id === site.id) : undefined;
  // Gone from the list once it's unpublished; while the list loads, as the reply left it.
  const gone = Array.isArray(sites) && current === undefined;
  const url = current?.url ?? site.url;
  const access = current?.access ?? site.access;
  const host = current?.host ?? site.host;
  return (
    <div className="site-card" role="group" aria-label={current?.title ?? site.title} data-gone={gone ? "true" : undefined}>
      <span className="site-card-icon">{access === "password" ? <Lock size={14} /> : <Globe size={14} />}</span>
      <span className="site-card-text">
        <span className="site-card-title">{current?.title ?? site.title}</span>
        <span className="site-card-meta">
          {gone ? (
            "Unpublished"
          ) : (
            <>
              <a href={url} rel="noreferrer" target="_blank" title={url}>
                {shortUrl(url)}
              </a>
              <span aria-hidden="true">·</span>
              <span>{hostLabel(host)}</span>
              <span aria-hidden="true">·</span>
              <span>{access === "password" ? "Password" : "Public"}</span>
            </>
          )}
        </span>
      </span>
      {!gone && (
        <span className="site-card-actions">
          {current?.passwordKept === true && <CopyPassword id={site.id} />}
          <CopyButton label="Copy link" text={url} />
          {/* Opens in the browser: main sends every http(s) navigation there. */}
          <ButtonLink size="sm" href={url} rel="noreferrer" target="_blank">
            Open <ExternalLink size={12} />
          </ButtonLink>
        </span>
      )}
    </div>
  );
}

// ---- Settings › Sites --------------------------------------------------------------------------

function SiteRow({ site, onNote }: { site: SiteSummary; onNote: (note: string) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"unpublish" | "password" | null>(null);
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const endEditing = () => {
    setEditing(false);
    setPassword("");
    requestAnimationFrame(() => changeButton.current?.focus());
  };

  const unpublish = useCallback(() => {
    setBusy("unpublish");
    setMessage(null);
    window.klein.sites
      .unpublish(site.id)
      .then(
        // The row goes with the list; what was left behind (a repository) is said above it.
        (result) => result.note !== undefined && onNote(result.note),
        (error: unknown) => setMessage({ error: true, text: describe(error) }),
      )
      .finally(() => {
        setBusy(null);
        setConfirming(false);
      });
  }, [onNote, site.id]);

  const changePassword = (generate: boolean) => {
    if (!generate && password.length < 4) return;
    setBusy("password");
    setMessage(null);
    window.klein.sites
      .changePassword(site.id, generate ? undefined : password)
      .then(
        (result) => {
          endEditing();
          setMessage({ error: false, text: result.password !== undefined ? "New password published. Use Copy password to share it." : "New password published." });
        },
        (error: unknown) => setMessage({ error: true, text: describe(error) }),
      )
      .finally(() => setBusy(null));
  };

  return (
    <div className="settings-row site-row" role="group" aria-label={site.title} data-editing={editing ? "true" : undefined}>
      <div className="site-row-main">
        <div className="settings-label">
          <span title={site.title}>{site.title}</span>
          <small className="site-row-url" title={site.url}>
            <a href={site.url} rel="noreferrer" target="_blank">
              {shortUrl(site.url)}
            </a>
          </small>
          <small>
            <Facts text={`${hostLabel(site.host)} · ${site.access === "password" ? "Password" : "Public"} · published ${relative(site.publishedAt)}`} />
          </small>
        </div>
        <div className="site-row-actions">
          {site.access === "password" && (
            <Button
              size="sm"
              disabled={busy !== null}
              ref={changeButton}
              aria-expanded={editing}
              onClick={() => {
                if (editing) endEditing();
                else setEditing(true);
                setMessage(null);
              }}
            >
              Change password
            </Button>
          )}
          <Button
            size="sm"
            aria-haspopup="dialog"
            disabled={busy !== null}
            onClick={() => setConfirming(true)}
          >
            {busy === "unpublish" && <Loader2 className="spin" size={14} />}
            Unpublish
          </Button>
          {/* The icons keep their places from row to row: a site without a kept password keeps the key's slot empty. */}
          {site.passwordKept === true ? <CopyPassword id={site.id} /> : <span aria-hidden="true" className="site-row-slot" />}
          <CopyButton label="Copy link" text={site.url} />
          <ButtonLink icon aria-label="Open" href={site.url} rel="noreferrer" target="_blank" title="Open">
            <ExternalLink size={14} />
          </ButtonLink>
        </div>
      </div>
      {confirming && createPortal(
        <ConfirmDialog
          title={`Unpublish ${site.title}?`}
          body={`This takes the site offline at ${site.url}`}
          danger
          confirmLabel="Unpublish"
          onClose={() => setConfirming(false)}
          onConfirm={unpublish}
        />,
        document.body,
      )}
      {editing && (
        <div className="site-row-password">
          <TextField
            aria-label={`New password for ${site.title}`}
            autoFocus
            disabled={busy !== null}
            autoComplete="new-password"
            minLength={4}
            placeholder="New password (at least 4 characters)"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") changePassword(false);
              if (event.key === "Escape") {
                event.preventDefault();
                endEditing();
              }
            }}
          />
          <Button variant="ghost" disabled={busy !== null} onClick={() => changePassword(true)}>
            Generate and publish
          </Button>
          <Button variant="primary" disabled={busy !== null || password.length < 4} onClick={() => changePassword(false)}>
            {busy === "password" ? <Loader2 className="spin" size={14} /> : null}
            Save and publish
          </Button>
        </div>
      )}
      {message !== null && (
        <div className={message.error ? "dialog-error site-row-message" : "site-row-message"} role={message.error ? "alert" : "status"}>
          {message.text}
        </div>
      )}
    </div>
  );
}

export const SITES_BLURB =
  "Pages your agents published, when you asked them to. Each one asks you where it goes and who can open it before anything is uploaded.";

export function SitesSection() {
  const sites = useSites();
  const [note, setNote] = useState<string | null>(null);
  const noted = note !== null && (
    <div className="dialog-error site-note" role="status">
      {note}
    </div>
  );
  if (sites === "unavailable") {
    return (
      <section className="settings-section">
        <p className="dialog-error" role="alert">Couldn’t load published sites.</p>
        <Button onClick={() => { setKnown(null); load(); }}>Try again</Button>
      </section>
    );
  }
  if (sites === null) {
    return (
      <section className="settings-section">
        <div className="settings-group">
          <div className="settings-row settings-loading" role="status">
            <Loader2 className="spin" size={14} /> Loading…
          </div>
        </div>
      </section>
    );
  }
  if (sites.length === 0) {
    return (
      <section className="settings-section">
        {noted}
        <div className="settings-empty">
          <Globe size={20} />
          <p>
            No sites yet. Ask an agent to publish a page or a folder, and choose Cloudflare Pages, GitHub Pages or Tailscale when it asks.
          </p>
        </div>
      </section>
    );
  }
  return (
    <section className="settings-section">
      {noted}
      <div className="settings-group">
        {sites.map((site) => (
          <SiteRow key={site.id} site={site} onNote={setNote} />
        ))}
      </div>
      <p className="settings-note">
        Klein serves Tailscale sites in the background while this computer is on and connected. Password protection encrypts the page in the browser.
        Images and other files remain public to anyone who can reach their links. Klein saves generated passwords in your keyring and never stores passwords you type.
      </p>
    </section>
  );
}
export { Globe as SitesIcon } from "./icons/index.js";

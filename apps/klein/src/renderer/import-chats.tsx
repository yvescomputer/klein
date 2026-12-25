import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Download, Loader2, Search } from "./icons/index.js";
import { Facts } from "./facts.js";
import { Button, Checkbox, Segmented, TextField } from "./controls.js";
import { Dialog, DialogHeader } from "./dialog.js";
import type { ImportableChat, ImportList, ImportProvider } from "../shared/ipc.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { useMinuteClock } from "./hooks.js";
import { formatAge, PROVIDER_LABELS, shortenPath } from "./state.js";

type Shown = "all" | ImportProvider;

/** Imported this many at a time, so a long list shows how far it has got. */
const BATCH = 6;

const key = (chat: Pick<ImportableChat, "provider" | "nativeSessionId">) => `${chat.provider}:${chat.nativeSessionId}`;

/**
 * Bring chats from Claude Code and Codex into Klein. Each becomes a chat in
 * the project for its folder that goes on in the same agent session, so the
 * agent remembers it; ones Klein already has open from here instead.
 */
export function ImportChatsDialog({
  homeDir,
  folder,
  onOpen,
  onClose,
}: {
  homeDir: string;
  /** Opened from a project: only that folder's chats, until the user widens it. */
  folder?: string;
  onOpen: (chatId: string) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<ImportList | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown>("all");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState(folder);
  /** Chats Klein already holds are listed only when asked for. */
  const [showHeld, setShowHeld] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [imported, setImported] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const titleId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const now = useMinuteClock();

  const load = useCallback(() => {
    void window.klein.listImportableChats().then(setList, (error: unknown) => {
      setList({ chats: [], errors: [] });
      setFailure(error instanceof Error ? error.message : String(error));
    });
  }, []);
  useEffect(load, [load]);
  useEffect(() => searchRef.current?.focus(), []);

  // A chat whose folder is gone has nowhere to go on in; it is only counted.
  const gone = useMemo(
    () => (list?.chats ?? []).filter((chat) => chat.missingFolder === true && (scope === undefined || chat.cwd === scope)).length,
    [list, scope],
  );
  const held = useMemo(
    () => (list?.chats ?? []).filter((chat) => chat.chatId !== undefined && !imported.includes(chat.chatId) && chat.missingFolder !== true && (scope === undefined || chat.cwd === scope)).length,
    [list, scope, imported],
  );
  const counts = useMemo(() => {
    const inScope = (list?.chats ?? []).filter(
      (chat) =>
        chat.missingFolder !== true &&
        (showHeld || chat.chatId === undefined || imported.includes(chat.chatId)) &&
        (scope === undefined || chat.cwd === scope),
    );
    return {
      all: inScope.length,
      claude: inScope.filter((chat) => chat.provider === "claude").length,
      codex: inScope.filter((chat) => chat.provider === "codex").length,
    };
  }, [list, scope]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (list?.chats ?? []).filter(
      (chat) =>
        chat.missingFolder !== true &&
        (showHeld || chat.chatId === undefined || imported.includes(chat.chatId)) &&
        (shown === "all" || chat.provider === shown) &&
        (scope === undefined || chat.cwd === scope) &&
        (needle === "" ||
          [chat.title, chat.preview ?? "", chat.cwd, chat.branch ?? ""].some((text) => text.toLowerCase().includes(needle))),
    );
  }, [list, shown, scope, query, showHeld, imported]);

  const importable = (chat: ImportableChat) => chat.chatId === undefined;
  const choices = visible.filter(importable);
  const chosen = choices.filter((chat) => picked.has(key(chat)));
  const allChosen = choices.length > 0 && chosen.length === choices.length;

  const toggle = (chat: ImportableChat) => {
    if (!importable(chat) || progress !== null) return;
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(key(chat))) next.add(key(chat));
      return next;
    });
  };

  const run = async () => {
    // Oldest first, so they land in the sidebar in the order they happened.
    const queue = [...chosen].sort((a, b) => a.updatedAt - b.updatedAt);
    if (queue.length === 0) return;
    setErrors([]);
    setProgress({ done: 0, total: queue.length });
    const done: string[] = [];
    const failed: string[] = [];
    for (let start = 0; start < queue.length; start += BATCH) {
      const batch = queue.slice(start, start + BATCH);
      try {
        const result = await window.klein.importChats(
          batch.map((chat) => ({ provider: chat.provider, nativeSessionId: chat.nativeSessionId })),
        );
        done.push(...result.chats.map((entry) => entry.chat.id));
        for (const miss of result.failed) {
          const chat = batch.find((entry) => key(entry) === key(miss));
          failed.push(`${chat?.title ?? miss.nativeSessionId}: ${miss.message}`);
        }
        // What came in is in Klein now: its row offers to open it.
        const taken = new Map(result.chats.map((entry) => [key(entry), entry.chat.id]));
        setImported((current) => [...current, ...taken.values()]);
        setList((current) =>
          current === null
            ? current
            : { ...current, chats: current.chats.map((chat) => (taken.has(key(chat)) ? { ...chat, chatId: taken.get(key(chat))! } : chat)) },
        );
      } catch (error) {
        failed.push(...batch.map((chat) => `${chat.title}: ${error instanceof Error ? error.message : String(error)}`));
      }
      setProgress({ done: Math.min(start + BATCH, queue.length), total: queue.length });
    }
    setProgress(null);
    setPicked(new Set());
    setErrors(failed);
    // One chat is what the user came for: open it. Several stay listed, each a click away.
    if (done.length === 1 && failed.length === 0) {
      onOpen(done[0]!);
      onClose();
    }
  };

  const scopeName = scope !== undefined ? shortenPath(scope, homeDir) : undefined;
  return (
    <Dialog
      aria-labelledby={titleId}
      className="import-dialog"
      onClose={progress === null ? onClose : undefined}
    >
      <DialogHeader id={titleId} icon={<Download size={16} />} onClose={progress === null ? onClose : undefined}>Import chats</DialogHeader>
      <p className="settings-note">
        Chats from Claude Code and Codex on this computer. An imported chat shows everything that happened in it and
        goes on in the same session, so the agent remembers it.
      </p>
      <div className="import-filters">
        <Segmented
          aria-label="Agent"
          options={[
            { value: "all", label: `All ${counts.all}` },
            { value: "claude", label: `${PROVIDER_LABELS.claude} ${counts.claude}` },
            { value: "codex", label: `${PROVIDER_LABELS.codex} ${counts.codex}` },
          ]}
          value={shown}
          onChange={setShown}
        />
        <label className="import-search">
          <Search size={14} />
          <TextField
            inline
            aria-label="Search chats to import"
            placeholder="Search"
            ref={searchRef}
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      {scopeName !== undefined && (
        <div className="import-scope">
          <span>
            In <span className="import-scope-path">{scopeName}</span>
          </span>
          <Button size="sm" variant="link" onClick={() => setScope(undefined)}>
            Show all folders
          </Button>
        </div>
      )}
      {list === null ? (
        <div className="import-empty" role="status">
          <Loader2 className="spin" size={14} /> Reading your Claude Code and Codex chats…
        </div>
      ) : visible.length === 0 ? (
        <div className="import-empty" role="status">
          {(list.chats.length === 0 && failure === null && list.errors.length === 0)
            ? "No Claude Code or Codex chats on this computer."
            : query.trim() !== ""
              ? "No chats match."
              : scope !== undefined
                ? "None from this folder."
                : "None here."}
        </div>
      ) : (
        <div aria-label="Chats" className="import-list" role="list">
          {visible.map((chat) => {
            const id = key(chat);
            const meta = [
              scope === undefined ? shortenPath(chat.cwd, homeDir) : undefined,
              chat.branch,
              formatAge(now - chat.updatedAt, true),
            ].filter((part): part is string => part !== undefined && part !== "");
            return (
              <div
                className="import-row"
                data-disabled={importable(chat) ? undefined : "true"}
                key={id}
                role="listitem"
                onClick={() => toggle(chat)}
              >
                {importable(chat) ? (
                  <Checkbox
                    aria-label={`Import ${chat.title}`}
                    checked={picked.has(id)}
                    disabled={progress !== null}
                    onChange={() => toggle(chat)}
                    onClick={(event) => event.stopPropagation()}
                  />
                ) : (
                  <span className="import-row-gap" />
                )}
                <BrandIcon brand={PROVIDER_BRANDS[chat.provider]} size={14} title={PROVIDER_LABELS[chat.provider]} />
                <div className="server-text">
                  <span className="server-label import-title" title={chat.preview ?? chat.title}>
                    {chat.title}
                  </span>
                  <span className="server-meta" title={`${chat.cwd} · ${new Date(chat.updatedAt).toLocaleString()}`}>
                    <Facts text={meta.join(" · ")} />
                  </span>
                </div>
                {chat.chatId !== undefined && (
                  <Button
                    size="sm"
                    aria-label={`Open ${chat.title}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpen(chat.chatId!);
                      onClose();
                    }}
                  >
                    Open
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {held > 0 && (
        <div className="import-gone">
          {held === 1 ? "1 is in Klein already." : `${held} are in Klein already.`}{" "}
          <Button size="sm" variant="link" aria-expanded={showHeld} onClick={() => setShowHeld((current) => !current)}>
            {showHeld ? "Hide" : "Show"}
          </Button>
        </div>
      )}
      {gone > 0 && (
        <div className="import-gone">
          {gone === 1 ? "1 more chat ran in a folder" : `${gone} more chats ran in folders`} that no longer exist, so
          {gone === 1 ? " it" : " they"} can't go on here.
        </div>
      )}
      {(failure !== null || (list?.errors.length ?? 0) > 0 || errors.length > 0) && (
        <div className="dialog-error import-errors" role="alert">
          {[...(failure !== null ? [failure] : []), ...(list?.errors.map((error) => error.message) ?? []), ...errors].join("\n")}
        </div>
      )}
      <div className="dialog-actions">
        <span className="dialog-hint" aria-live="polite">
          {progress !== null ? (
            <>
              <Loader2 className="spin" size={12} /> Importing {progress.done + 1 > progress.total ? progress.total : progress.done + 1} of{" "}
              {progress.total}…
            </>
          ) : imported.length > 0 ? (
            `Imported ${imported.length === 1 ? "1 chat" : `${imported.length} chats`}. They're in the sidebar under their projects.`
          ) : choices.length > 1 ? (
            <Button size="sm" variant="link" onClick={() => setPicked(allChosen ? new Set() : new Set(choices.map(key)))}>
              {allChosen ? "Select none" : `Select all ${choices.length}`}
            </Button>
          ) : null}
        </span>
        <Button disabled={progress !== null} onClick={onClose}>
          {imported.length > 0 ? "Done" : "Cancel"}
        </Button>
        <Button variant="primary" disabled={chosen.length === 0 || progress !== null} onClick={() => void run()}>
          {chosen.length > 1 ? `Import ${chosen.length} chats` : "Import"}
        </Button>
      </div>
    </Dialog>
  );
}

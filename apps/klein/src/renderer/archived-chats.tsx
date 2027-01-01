// Settings › Archived chats: the one place that lists what was archived, and
// the only one that deletes a chat.

import { useMemo, useState } from "react";
import { Button, Checkbox, ItemButton, TextField } from "./controls.js";
import { Search } from "./icons/index.js";
import { formatAge } from "./state.js";
import { useMinuteClock } from "./hooks.js";
import { NO_PROJECT, type ChatSummary, type Project } from "../shared/ipc.js";
import { archivedUnder } from "../shared/put-away.js";

const PAGE = 50;

export interface ArchivedChatsProps {
  chats: readonly ChatSummary[];
  projects: readonly Project[];
  onOpen: (chat: ChatSummary) => void;
  onRestore: (chats: readonly ChatSummary[]) => void;
  /** Asks first. */
  onDelete: (chats: readonly ChatSummary[]) => void;
}

export function ArchivedChats({ chats, projects, onOpen, onRestore, onDelete }: ArchivedChatsProps) {
  const now = useMinuteClock();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const { archived, threads } = useMemo(() => {
    const away = chats.filter((chat) => chat.archived);
    const threads = new Map<string, number>();
    for (const chat of away) {
      const parent = archivedUnder(away, chat);
      if (parent !== chat) threads.set(parent.id, (threads.get(parent.id) ?? 0) + 1);
    }
    const when = (chat: ChatSummary) => chat.archivedAt ?? chat.updatedAt;
    return { archived: away.filter((chat) => archivedUnder(away, chat) === chat).sort((a, b) => when(b) - when(a)), threads };
  }, [chats]);
  const names = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const projectOf = (chat: ChatSummary) => (chat.projectId === NO_PROJECT ? "No project" : names.get(chat.projectId) ?? "");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = archived.filter((chat) => {
    const text = `${chat.title} ${projectOf(chat)}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  // Only what the search shows is acted on, never one picked and since filtered away.
  const chosen = found.filter((chat) => picked.has(chat.id));
  const act = (run: (chats: readonly ChatSummary[]) => void) => () => run(chosen);

  if (archived.length === 0) {
    return <p className="settings-note">Nothing archived. An archived chat waits here until you restore or delete it.</p>;
  }
  return (
    <section className="settings-section archived-chats">
      <label className="import-search">
        <Search size={14} />
        <TextField inline aria-label="Search archived chats" placeholder="Search archived chats" spellCheck={false}
          value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} />
      </label>
      {found.length === 0 ? <p className="settings-note" role="status">No archived chats match.</p> : <>
        <div className="archived-bar">
          <label>
            <Checkbox checked={chosen.length === found.length} indeterminate={chosen.length > 0 && chosen.length < found.length}
              onChange={() => setPicked(chosen.length === found.length ? new Set() : new Set(found.map((chat) => chat.id)))} />
            <span>{chosen.length > 0 ? `${chosen.length} selected` : `Select all ${found.length}`}</span>
          </label>
          {chosen.length > 0 && <>
            <Button size="sm" onClick={act(onRestore)}>Restore</Button>
            <Button size="sm" variant="danger-ghost" onClick={act(onDelete)}>Delete permanently…</Button>
          </>}
        </div>
        <div className="archived-list" role="list" aria-label="Archived chats">
          {found.slice(0, limit).map((chat) => {
            const under = threads.get(chat.id) ?? 0;
            const at = chat.archivedAt ?? chat.updatedAt;
            const when = now - at < 7 * 86_400_000 ? formatAge(now - at, true)
              : new Date(at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
            return (
              <div className="archived-row" key={chat.id} role="listitem">
                <Checkbox aria-label={`Select “${chat.title}”`} checked={picked.has(chat.id)} onChange={() => setPicked((current) => {
                  const next = new Set(current);
                  if (!next.delete(chat.id)) next.add(chat.id);
                  return next;
                })} />
                <ItemButton kind="inline" className="archived-open" title="Open and restore" onClick={() => onOpen(chat)}>
                  <span className="archived-title">{chat.title}</span>
                  <span className="archived-meta" title={new Date(at).toLocaleString()}>
                    {[projectOf(chat), under > 0 ? `${under} ${under === 1 ? "subthread" : "subthreads"}` : "", when].filter(Boolean).join(", ")}
                  </span>
                </ItemButton>
                <Button size="sm" variant="ghost" aria-label={`Restore “${chat.title}”`} onClick={() => onRestore([chat])}>Restore</Button>
                <Button size="sm" variant="ghost" aria-label={`Delete “${chat.title}” permanently`} onClick={() => onDelete([chat])}>Delete…</Button>
              </div>
            );
          })}
        </div>
        {found.length > limit && <Button size="sm" variant="link" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, found.length - limit)} more</Button>}
      </>}
    </section>
  );
}

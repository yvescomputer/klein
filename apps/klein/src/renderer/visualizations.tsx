import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ImageViewer } from "./image-viewer.js";
import { Button, ItemButton } from "./controls.js";
import { isVizTool, shownViz, vizSnapshotUrl, type ShownViz } from "../shared/visualizations.js";
import { isSiteTool, shownSite } from "../shared/sites.js";
import { SiteCard } from "./sites.js";
import type { TimelineItem } from "./timeline.js";
import { vizFrameElement } from "./viz-frames.js";
import type { TimelineRow } from "./workgroups.js";

/**
 * Every visualization a turn's work showed, subagents' included, in the
 * order shown; the same one shown twice, once.
 */
export function turnVisualizations(rows: readonly TimelineRow[]): ShownViz[] {
  const shown = new Map<string, ShownViz>();
  const visit = (item: TimelineRow | TimelineItem) => {
    if (item.kind === "group") item.entries.forEach(visit);
    else if (item.kind === "subagent") item.items.forEach(visit);
    else if (item.kind === "tool" && item.status === "success" && isVizTool(item.name)) {
      const viz = shownViz(item.input, item.output);
      if (viz !== undefined) shown.set(viz.id, viz);
    } else if (item.kind === "tool" && item.status === "success" && isSiteTool(item.name)) {
      // A site published (or updated) more than once in a turn: one card, the latest.
      const site = shownSite(item.output);
      if (site !== undefined) {
        shown.delete(`site:${site.id}`);
        shown.set(`site:${site.id}`, { id: `site:${site.id}`, title: site.title, wide: false, site });
      }
    }
  };
  rows.forEach(visit);
  return [...shown.values()];
}

/** One visualization's frame; built outside React, as Markdown builds Codex's. */
export function VizFrame({ src, title, wide }: { src: string; title: string; wide: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const frame = vizFrameElement(src, title, wide);
    ref.current?.append(frame);
    return () => frame.remove();
  }, [src, title, wide]);
  return <div className="viz-host" ref={ref} />;
}

/** The chat on screen, when it runs on a paired computer: its media is there, not here. */
export const RemoteChatContext = createContext<string | undefined>(undefined);

/** Draws `children` once what they show has been fetched from the chat's computer. */
function Fetched({ chatId, viz, children }: { chatId: string; viz: ShownViz; children: ReactNode }) {
  const [state, setState] = useState<"loading" | "ready" | "missing">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setState("loading");
    window.klein.loadRemoteMedia(chatId, viz.id).catch(() => false).then((ready) => {
      if (current) setState(ready ? "ready" : "missing");
    });
    return () => {
      current = false;
    };
  }, [chatId, viz.id, attempt]);
  if (state === "ready") return children;
  return (
    <p className="viz-elsewhere" role="status">
      {state === "loading" ? `Loading ${viz.title}…` : <>
        {viz.title} couldn’t be loaded from the computer this chat runs on.{" "}
        <Button size="sm" variant="link" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>
      </>}
    </p>
  );
}

/** A turn's visualizations, under its final reply. */
export function VizBoard({ visualizations }: { visualizations: readonly ShownViz[] }) {
  const remoteChatId = useContext(RemoteChatContext);
  return (
    <div className="viz-board">
      {visualizations.map((viz) => {
        if (viz.site) return <SiteCard key={viz.id} site={viz.site} />;
        const shown = viz.media ? <MediaCard key={viz.id} viz={viz} /> : <VizFrame key={viz.id} src={vizSnapshotUrl(viz.id)} title={viz.title} wide={viz.wide} />;
        // A web address loads from anywhere.
        const onComputer = viz.media === undefined || viz.media.source.startsWith("klein-media:");
        return remoteChatId !== undefined && onComputer ? <Fetched chatId={remoteChatId} key={viz.id} viz={viz}>{shown}</Fetched> : shown;
      })}
    </div>
  );
}

function MediaCard({ viz }: { viz: ShownViz }) {
  const [failed, setFailed] = useState(false);
  const [viewing, setViewing] = useState(false);
  const media = viz.media!;
  return <figure className="media-card">
    <figcaption>{viz.title}</figcaption>
    {failed ? <p role="status">This media could not be loaded. The source may be unavailable or its format unsupported.</p> : media.kind === "video"
      ? <video src={media.source} controls playsInline preload="metadata" aria-label={viz.title} onError={() => setFailed(true)} />
      : <ItemButton kind="tile" aria-label={`Enlarge ${viz.title}`} onClick={() => setViewing(true)}><img src={media.source} alt={viz.title} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} /></ItemButton>}
    {viewing && <ImageViewer name={viz.title} src={media.source} onClose={() => setViewing(false)} />}
    {media.caption && <p>{media.caption}</p>}
  </figure>;
}

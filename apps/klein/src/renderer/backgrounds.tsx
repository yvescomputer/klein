import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Contrast, ImageOff, LoaderCircle, Plus, Search, Shuffle, Star, X } from "./icons/index.js";
import { Button, IconButton, ItemButton, Segmented, Slider, TextField } from "./controls.js";
import { Dialog } from "./dialog.js";
import type {
  BackdropBlur,
  BackdropDensity,
  BackdropEntry,
  BackdropRendering,
  BackdropSetting,
  BackdropStyle,
  WallhavenWallpaper,
} from "../shared/ipc.js";
import { backdropActive } from "../shared/presets.js";
import { forgetBackdrop, makeThumbnail } from "./backdrop.js";

/** Wallhaven's page size; the library pages the same way so the grid never changes shape. */
const PAGE_SIZE = 24;

type View = "search" | "library";

interface Tile {
  key: string;
  /** The background id this tile becomes when used. */
  id: string;
  thumb: string;
  /** Present when the image is starred. */
  entry: BackdropEntry | undefined;
  wallpaper: WallhavenWallpaper | undefined;
}

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * Pick the image shown behind the chat. Type to search wallhaven.cc,
 * click to try one, star to keep it. Saved holds starred images only; trying
 * one leaves nothing behind. Every change applies at once.
 */
export function BackgroundsDialog({
  backdrop,
  onChange,
  onClose,
}: {
  backdrop: BackdropSetting;
  onChange: (backdrop: BackdropSetting) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>("search");
  const [query, setQuery] = useState("");
  const [random, setRandom] = useState(false);
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<{ wallpapers: WallhavenWallpaper[]; lastPage: number; seed?: string }>({
    wallpapers: [],
    lastPage: 1,
  });
  const [loading, setLoading] = useState(false);
  const [library, setLibrary] = useState<BackdropEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seedRef = useRef<string | undefined>(undefined);
  // A slow download lands after later changes: it applies to the latest settings, and only if
  // nothing was picked since.
  const backdropRef = useRef(backdrop);
  backdropRef.current = backdrop;
  const active = backdropActive(backdrop);
  const pickRef = useRef(0);
  // Closing the picker must also cancel a pending selection. Otherwise a late
  // preview can switch the background back on after it was disabled in Settings.
  useEffect(() => () => { pickRef.current++; }, []);
  const starringRef = useRef(new Set<string>());
  const thumbedRef = useRef(new Set<string>());

  useEffect(() => {
    void window.klein.listBackdrops().then(setLibrary).catch(() => undefined);
  }, []);

  // Search as you type, a beat after the last key (wallhaven allows 45 requests a minute).
  useEffect(() => {
    if (view !== "search") return;
    let live = true;
    const timer = window.setTimeout(
      () => {
        setLoading(true);
        setError(null);
        const trimmed = query.trim();
        const seed = page > 1 ? seedRef.current : undefined;
        window.klein
          .searchWallhaven({
            query: trimmed,
            sorting: random ? "random" : trimmed === "" ? "toplist" : "relevance",
            page,
            landscape: true,
            ...(seed !== undefined ? { seed } : {}),
          })
          .then((found) => {
            if (!live) return;
            seedRef.current = found.seed;
            setResults({ wallpapers: found.wallpapers, lastPage: Math.max(1, found.lastPage) });
          })
          .catch((failure: unknown) => {
            if (live) setError(message(failure));
          })
          .finally(() => {
            if (live) setLoading(false);
          });
      },
      page === 1 ? 350 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
      setLoading(false);
    };
  }, [view, query, random, page]);

  // Images the main process can't decode (WebP, GIF) come without a thumbnail; make one here, once.
  useEffect(() => {
    const missing = library.filter((entry) => entry.thumb === "" && !thumbedRef.current.has(entry.id));
    if (missing.length === 0) return;
    for (const entry of missing) thumbedRef.current.add(entry.id);
    void (async () => {
      for (const entry of missing) {
        const made = await makeThumbnail(entry.id).catch(() => null);
        const saved = made && (await window.klein.saveBackdropThumb(entry.id, made.jpeg, made.resolution).catch(() => null));
        if (saved) setLibrary((current) => current.map((candidate) => (candidate.id === saved.id ? saved : candidate)));
      }
    })();
  }, [library]);

  const byWallhavenId = useMemo(
    () => new Map(library.filter((entry) => entry.wallhavenId).map((entry) => [entry.wallhavenId, entry])),
    [library],
  );

  const sortedLibrary = useMemo(() => [...library].sort((a, b) => b.savedAt - a.savedAt), [library]);

  const lastPage =
    view === "search" ? results.lastPage : Math.max(1, Math.ceil((sortedLibrary.length + 1) / PAGE_SIZE));

  const tiles: Tile[] =
    view === "search"
      ? results.wallpapers.map((wallpaper) => ({
          key: wallpaper.id,
          id: `wh-${wallpaper.id.toLowerCase()}`,
          thumb: wallpaper.thumb,
          entry: byWallhavenId.get(wallpaper.id),
          wallpaper,
        }))
      : sortedLibrary
          .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
          .map((entry) => ({ key: entry.id, id: entry.id, thumb: entry.thumb, entry, wallpaper: undefined }));

  const run = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(message(failure));
    } finally {
      // A later click owns the spinner now.
      setBusy((current) => (current === key ? null : current));
    }
  };

  const remember = (entry: BackdropEntry) =>
    setLibrary((current) => [entry, ...current.filter((candidate) => candidate.id !== entry.id)]);

  /** Apply an image, unless another was picked while it loaded. */
  const pick = () => {
    const token = ++pickRef.current;
    return (image: string) => {
      if (token === pickRef.current) onChange({ ...backdropRef.current, image, enabled: true });
    };
  };

  const use = (tile: Tile) => {
    const apply = pick();
    return run(tile.key, async () => {
      const id = tile.entry?.id ?? (tile.wallpaper ? await window.klein.previewWallhaven(tile.wallpaper) : undefined);
      if (id !== undefined) apply(id);
    });
  };

  const toggleStar = (tile: Tile) => {
    // A second click while the first is saving would star it twice.
    if (starringRef.current.has(tile.key)) return;
    starringRef.current.add(tile.key);
    return run(tile.key, async () => {
      if (tile.entry) {
        const id = tile.entry.id;
        await window.klein.removeBackdrop(id);
        // The background in use stays on screen; anything else is gone from disk.
        setLibrary((current) => current.filter((entry) => entry.id !== id));
        if (backdrop.image !== id) forgetBackdrop(id);
      } else if (tile.wallpaper) {
        remember(await window.klein.starWallhaven(tile.wallpaper));
      }
    }).finally(() => starringRef.current.delete(tile.key));
  };

  const addFromDisk = () => {
    const apply = pick();
    return run("import", async () => {
      const entry = await window.klein.importBackdrop();
      if (entry === null) return;
      remember(entry);
      apply(entry.id);
      setPage(1);
    });
  };

  const go = (next: number) => setPage(Math.min(lastPage, Math.max(1, next)));
  const switchView = (next: View) => {
    setView(next);
    setPage(1);
    setError(null);
  };

  const showAdd = view === "library" && page === lastPage;
  const empty = !loading && tiles.length === 0 && !showAdd;

  return (
    <Dialog
      aria-label="Background"
      onKeyDown={(event) => {
          // The arrows belong to the search text once there is some, to the sliders and
          // to the segmented controls (which mark them handled).
          const target = event.target;
          const own =
            event.defaultPrevented
            || (target instanceof HTMLInputElement && (target.type === "range" || query !== ""));
          if (!own && event.key === "ArrowRight") go(page + 1);
          if (!own && event.key === "ArrowLeft") go(page - 1);
        }}
      className="wallpapers"
      onClose={onClose}
    >
      <div className="wallpapers-head">
        <label className="wallpapers-search" data-active={view === "search" ? "true" : "false"}>
          <Search size={14} />
          <TextField
            inline
            autoFocus
            placeholder="Search wallhaven"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
              if (view !== "search") setView("search");
            }}
            onFocus={() => view !== "search" && switchView("search")}
          />
          {loading && <LoaderCircle className="spin" size={14} />}
        </label>
        {view === "search" && (
          <IconButton
            aria-label="Shuffle"
            aria-pressed={random}
            data-on={random ? "true" : "false"}
            onClick={() => {
              setRandom((value) => !value);
              setPage(1);
            }}
            title={random ? "Back to best matches" : "Shuffle"}
          >
            <Shuffle size={14} />
          </IconButton>
        )}
        <ItemButton
          kind="trigger"
          aria-pressed={view === "library"}
          className="wallpapers-tab"
          data-on={view === "library" ? "true" : "false"}
          onClick={() => switchView(view === "library" ? "search" : "library")}
        >
          <Star size={14} />
          Saved
          {library.length > 0 && <span>{library.length}</span>}
        </ItemButton>
        <ItemButton
          kind="trigger"
          aria-pressed={!active}
          className="wallpapers-tab"
          data-on={!active}
          onClick={() => {
            pickRef.current++;
            if (active) onChange({ ...backdrop, enabled: false });
          }}
        >
          <ImageOff size={14} />
          No background
        </ItemButton>
        <IconButton aria-label="Close" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>

      <div className="wallpapers-grid" data-loading={loading ? "true" : "false"}>
        {tiles.map((tile) => {
          const selected = active && tile.id === backdrop.image;
          const starred = tile.entry !== undefined;
          const resolution = tile.wallpaper?.resolution ?? tile.entry?.resolution ?? "";
          return (
            <div
              className="wallpaper"
              data-starred={starred ? "true" : "false"}
              data-selected={selected ? "true" : "false"}
              key={tile.key}
            >
              <ItemButton
                kind="tile"
                aria-label={resolution === "" ? "Image" : `Image, ${resolution}`}
                aria-pressed={selected}
                className="wallpaper-use"
                onClick={() => void use(tile)}
                title={resolution === "" ? undefined : resolution}
              >
                {tile.thumb !== "" && <img alt="" draggable={false} src={tile.thumb} />}
              </ItemButton>
              {busy === tile.key && <LoaderCircle className="spin wallpaper-busy" size={16} />}
              <IconButton
                overImage
                size="xs"
                aria-label={starred ? "Unstar" : "Star"}
                className="wallpaper-star"
                onClick={() => void toggleStar(tile)}
                title={starred ? "Remove from Saved" : "Save"}
              >
                <Star fill={starred ? "currentColor" : "none"} size={12} />
              </IconButton>
            </div>
          );
        })}
        {showAdd && (
          <ItemButton kind="tile" className="wallpaper wallpaper-add" disabled={busy === "import"} onClick={() => void addFromDisk()}>
            <Plus size={16} />
            From disk
          </ItemButton>
        )}
        {empty && (
          <div className="wallpapers-empty">
            {error ?? (view === "library" ? "Nothing saved yet." : "Nothing found.")}
          </div>
        )}
      </div>

      <div className="wallpapers-foot">
        <div className="wallpapers-pager">
          <IconButton aria-label="Previous page" disabled={page <= 1} onClick={() => go(page - 1)}>
            <ChevronLeft size={16} />
          </IconButton>
          <span>
            {page} / {lastPage.toLocaleString()}
          </span>
          <IconButton
            aria-label="Next page"
            disabled={page >= lastPage}
            onClick={() => go(page + 1)}
          >
            <ChevronRight size={16} />
          </IconButton>
        </div>
        {error !== null && !empty && <span className="wallpapers-error" title={error}>{error}</span>}
        <div className="wallpapers-look">
          <Segmented<BackdropRendering>
            aria-label="Background rendering"
            options={[
              { value: "ascii", label: "ASCII" },
              { value: "image", label: "Image" },
            ]}
            value={backdrop.rendering}
            onChange={(rendering) => onChange({ ...backdrop, rendering })}
          />
          {backdrop.rendering === "ascii" && (
            <>
              <Segmented<BackdropStyle>
                aria-label="Character color"
                options={[
                  { value: "color", label: "Color" },
                  { value: "mono", label: "Mono" },
                ]}
                value={backdrop.style}
                onChange={(style) => onChange({ ...backdrop, style })}
              />
              <Segmented<BackdropDensity>
                aria-label="Character size"
                options={[
                  { value: "fine", label: "Fine" },
                  { value: "medium", label: "Medium" },
                  { value: "coarse", label: "Coarse" },
                ]}
                value={backdrop.density}
                onChange={(density) => onChange({ ...backdrop, density })}
              />
            </>
          )}
          <div className="wallpapers-blur">
            <span>Blur</span>
            <Segmented<BackdropBlur>
              aria-label="Background blur"
              options={[
                { value: "content", label: "Behind content" },
                { value: "full", label: "Entire background" },
              ]}
              value={backdrop.blur}
              onChange={(blur) => onChange({ ...backdrop, blur })}
            />
          </div>
          <label className="wallpapers-strength" title="Strength">
            <Contrast aria-hidden="true" size={14} />
            <Slider
              aria-label="Strength"
              max={100}
              min={5}
              value={Math.round(backdrop.strength * 100)}
              onChange={(value) => onChange({ ...backdrop, strength: value / 100 })}
            />
          </label>
          <label className="wallpapers-strength" title={`Dim: ${Math.round(backdrop.dim * 100)}%`}>
            <span>Dim</span>
            <Slider
              aria-label="Dim background"
              max={100}
              min={0}
              value={Math.round(backdrop.dim * 100)}
              onChange={(value) => onChange({ ...backdrop, dim: value / 100 })}
            />
          </label>
          <Button
            size="sm"
            variant="ghost"
            disabled={backdrop.image === ""}
            onClick={() => pick()("")}
          >
            Clear image
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

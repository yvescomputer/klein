// The themes Settings > Appearance offers: Klein's own, the current Omarchy
// theme (followed as `omarchy theme set` switches it), and the user's files in
// <userData>/themes. Theme files are read again whenever the folder changes,
// so a theme being written shows each save.

import { constants as fsConstants, watch, type FSWatcher } from "node:fs";
import { mkdir, open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BUILTIN_THEMES, parseOmarchyColors, parseThemeFile, type ThemeInfo } from "../shared/themes.js";

/** Bigger than any palette has reason to be. */
const MAX_FILE = 256 * 1024;

export interface ThemeLibraryOptions {
  /** <userData>/themes. */
  dir: string;
  /** ~/.local/state/omarchy/current, where Omarchy keeps the theme in use; absent without Omarchy. */
  omarchyDir?: string;
  onChange: (themes: ThemeInfo[]) => void;
}

export class ThemeLibrary {
  readonly dir: string;
  #omarchyDir: string | undefined;
  #onChange: (themes: ThemeInfo[]) => void;
  #themes: ThemeInfo[] = [...BUILTIN_THEMES];
  #watchers: FSWatcher[] = [];
  /** The theme folders copied in whole (`eva01/`), watched each on its own. */
  #folderWatchers = new Map<string, FSWatcher>();
  #timer: NodeJS.Timeout | undefined;

  constructor(options: ThemeLibraryOptions) {
    this.dir = options.dir;
    this.#omarchyDir = options.omarchyDir;
    this.#onChange = options.onChange;
  }

  /** As last read. */
  themes(): ThemeInfo[] {
    return this.#themes;
  }

  /** Reads the Omarchy theme and the theme files again. */
  async refresh(): Promise<ThemeInfo[]> {
    const [omarchy, custom] = await Promise.all([this.#omarchy(), this.#custom()]);
    this.#themes = [...BUILTIN_THEMES, ...(omarchy ? [omarchy] : []), ...custom];
    return this.#themes;
  }

  /** Reads everything, then keeps reading it again as the folders change. */
  async start(): Promise<void> {
    await mkdir(this.dir, { recursive: true }).catch(() => undefined);
    await this.refresh();
    this.#watch(this.dir);
    if (this.#omarchyDir !== undefined) this.#watch(this.#omarchyDir);
    this.#watchFolders();
  }

  stop(): void {
    clearTimeout(this.#timer);
    for (const watcher of [...this.#watchers, ...this.#folderWatchers.values()]) watcher.close();
    this.#watchers = [];
    this.#folderWatchers.clear();
  }

  #changed = (): void => {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      const before = JSON.stringify(this.#themes);
      void this.refresh().then((themes) => {
        this.#watchFolders();
        if (JSON.stringify(themes) !== before) this.#onChange(themes);
      });
    }, 250);
  };

  /**
   * Not `recursive`: on Linux that follows files by inode, and an editor
   * saving by rename (most do) leaves it watching the old file.
   */
  #open(dir: string): FSWatcher | undefined {
    try {
      const watcher = watch(dir, this.#changed);
      watcher.on("error", () => watcher.close());
      return watcher;
    } catch {
      // No such folder (no Omarchy theme set yet): nothing to follow.
      return undefined;
    }
  }

  #watch(dir: string): void {
    const watcher = this.#open(dir);
    if (watcher) this.#watchers.push(watcher);
  }

  /** Follows the folders the themes came from, as they come and go. */
  #watchFolders(): void {
    const folders = new Set(
      this.#themes.flatMap((theme) => (theme.file?.endsWith("/colors.toml") ? [theme.file.slice(0, -"/colors.toml".length)] : [])),
    );
    for (const [folder, watcher] of this.#folderWatchers) {
      if (folders.has(folder)) continue;
      watcher.close();
      this.#folderWatchers.delete(folder);
    }
    for (const folder of folders) {
      if (this.#folderWatchers.has(folder)) continue;
      const watcher = this.#open(join(this.dir, folder));
      if (watcher) this.#folderWatchers.set(folder, watcher);
    }
  }

  async #omarchy(): Promise<ThemeInfo | undefined> {
    if (this.#omarchyDir === undefined) return undefined;
    const text = await readFile(join(this.#omarchyDir, "theme", "colors.toml"), "utf8").catch(() => undefined);
    if (text === undefined) return undefined;
    const name = (await readFile(join(this.#omarchyDir, "theme.name"), "utf8").catch(() => "")).trim();
    try {
      return {
        id: "omarchy",
        name: "Omarchy",
        source: "omarchy",
        ...(name !== "" ? { following: name } : {}),
        ...parseOmarchyColors(text),
      };
    } catch {
      return undefined;
    }
  }

  /** `*.json` and `*.toml` in the folder, and `<theme>/colors.toml` (an Omarchy theme copied in whole). */
  async #custom(): Promise<ThemeInfo[]> {
    const entries = await readdir(this.dir, { withFileTypes: true }).catch(() => []);
    const names: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) names.push(`${entry.name}/colors.toml`);
      else if (/\.(json|toml)$/i.test(entry.name)) names.push(entry.name);
    }
    const themes = await Promise.all(
      names.map(async (name): Promise<ThemeInfo | undefined> => {
        const path = join(this.dir, ...name.split("/"));
        // Open non-blocking and verify regular file on the open fd so a FIFO/device in the themes dir never hangs refresh().
        const handle = await open(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0)).catch(() => undefined);
        if (handle === undefined) return undefined;
        try {
          const info = await handle.stat().catch(() => undefined);
          if (info === undefined || !info.isFile()) return undefined;
          if (info.size > MAX_FILE) return { id: `custom:${name}`, name, source: "custom", file: name, error: "file is too big for a theme" };
          const text = await handle.readFile("utf8").catch(() => undefined);
          return text === undefined ? undefined : parseThemeFile(name, text);
        } finally {
          await handle.close().catch(() => undefined);
        }
      }),
    );
    return themes
      .filter((theme): theme is ThemeInfo => theme !== undefined)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}

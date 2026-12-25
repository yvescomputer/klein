// Paints the colour theme: its palette's tokens set on :root, over the
// stylesheet's own. Klein's theme sets none. The last tokens are kept so the
// next launch paints in the theme from its first frame, before bootstrap.

import { DEFAULT_THEME, themeMode, themeTokens, type ThemeInfo } from "../shared/themes.js";

const STORAGE_KEY = "klein:theme-tokens";

let applied: string[] = [];

function paint(tokens: Record<string, string>): void {
  const style = document.documentElement.style;
  for (const name of applied) if (!(name in tokens)) style.removeProperty(name);
  for (const [name, value] of Object.entries(tokens)) style.setProperty(name, value);
  applied = Object.keys(tokens);
  document.documentElement.toggleAttribute("data-theme-overrides", applied.length > 0);
}

/** Paints `theme` in the mode the window shows (`dark`), or the one it has. */
export function applyTheme(theme: ThemeInfo, dark: boolean): void {
  const mode = themeMode(theme, dark ? "dark" : "light");
  const palette = theme[mode];
  const tokens = theme.id === DEFAULT_THEME || palette === undefined ? {} : themeTokens(palette, mode);
  paint(tokens);
  try {
    if (applied.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(tokens));
  } catch {
    // Storage off: the theme just paints after bootstrap.
  }
}

/** The tokens the theme had last time, until bootstrap says which it is now. */
export function restoreTheme(): void {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (typeof saved !== "object" || saved === null) return;
    paint(
      Object.fromEntries(
        Object.entries(saved).filter(
          (entry): entry is [string, string] =>
            entry[0].startsWith("--") && typeof entry[1] === "string" && /^#[0-9a-f]{6}$/i.test(entry[1]),
        ),
      ),
    );
  } catch {
    // Nothing usable kept.
  }
}

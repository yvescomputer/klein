// Named looks: a colour theme, its mode, and the background, saved together
// and applied as one. The image itself stays in the backdrop library.

import {
  DEFAULT_BACKDROP,
  type AppearancePreset,
  type BackdropSetting,
  type Settings,
  type ThemeSetting,
} from "./ipc.js";
import { DEFAULT_THEME } from "./themes.js";
import { isPetId } from "./pets.js";

/** How many looks Settings keeps. */
export const PRESET_LIMIT = 24;
/** A name has to fit on a card. */
export const PRESET_NAME_MAX = 40;
const PRESET_ID_MAX = 80;

const THEME_SETTINGS: readonly ThemeSetting[] = ["system", "light", "dark"];

/** A backdrop read from disk or from the renderer, with anything unusable replaced. */
export function normalizeBackdrop(input: unknown): BackdropSetting {
  const value = (input ?? {}) as Partial<BackdropSetting>;
  return {
    enabled: value.enabled !== false,
    image: typeof value.image === "string" ? value.image : DEFAULT_BACKDROP.image,
    rendering: value.rendering === "ascii" || value.rendering === "image" ? value.rendering : DEFAULT_BACKDROP.rendering,
    blur: value.blur === "content" || value.blur === "full" ? value.blur : DEFAULT_BACKDROP.blur,
    style: value.style === "mono" || value.style === "color" ? value.style : DEFAULT_BACKDROP.style,
    density:
      value.density === "fine" || value.density === "medium" || value.density === "coarse"
        ? value.density
        : DEFAULT_BACKDROP.density,
    strength:
      typeof value.strength === "number" && Number.isFinite(value.strength)
        ? Math.min(1, Math.max(0.05, value.strength))
        : DEFAULT_BACKDROP.strength,
    dim:
      typeof value.dim === "number" && Number.isFinite(value.dim) ? Math.min(1, Math.max(0, value.dim)) : DEFAULT_BACKDROP.dim,
  };
}

/** Collapse whitespace and keep a name short enough for a card. Empty when nothing is left. */
export function presetName(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, PRESET_NAME_MAX);
}

/**
 * Presets from settings on disk or from the renderer. Drops blanks, duplicates,
 * and anything past the limit; fills in a look that is only partly there.
 */
export function normalizePresets(input: unknown): AppearancePreset[] {
  if (!Array.isArray(input)) return [];
  const presets: AppearancePreset[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (presets.length >= PRESET_LIMIT) break;
    if (item === null || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.id !== "string" || typeof raw.name !== "string") continue;
    const id = raw.id.trim();
    const name = presetName(raw.name);
    if (id === "" || id.length > PRESET_ID_MAX || seen.has(id) || name === "") continue;
    const theme = THEME_SETTINGS.find((mode) => mode === raw.theme) ?? "system";
    const colorTheme =
      typeof raw.colorTheme === "string" && raw.colorTheme !== "" && raw.colorTheme.length < 300
        ? raw.colorTheme
        : DEFAULT_THEME;
    seen.add(id);
    const pet = raw.pet === "" || isPetId(raw.pet) ? { pet: raw.pet as string } : {};
    presets.push({ id, name, theme, colorTheme, backdrop: normalizeBackdrop(raw.backdrop), ...pet });
  }
  return presets;
}

/** Older settings with an image predate the background switch. */
export function backdropActive(backdrop: BackdropSetting): boolean {
  return backdrop.enabled !== false && backdrop.image !== "";
}

export function sameBackdrop(a: BackdropSetting, b: BackdropSetting): boolean {
  return (
    backdropActive(a) === backdropActive(b) &&
    a.image === b.image &&
    a.rendering === b.rendering &&
    a.style === b.style &&
    a.density === b.density &&
    a.blur === b.blur &&
    a.strength === b.strength &&
    a.dim === b.dim
  );
}

/** The preset is the look on screen: same theme, mode, background, and pet (if it has one). */
export function sameAppearance(
  preset: AppearancePreset,
  settings: Pick<Settings, "theme" | "colorTheme" | "backdrop"> & Partial<Pick<Settings, "pet">>,
): boolean {
  return (
    preset.theme === settings.theme &&
    preset.colorTheme === settings.colorTheme &&
    sameBackdrop(preset.backdrop, settings.backdrop) &&
    (preset.pet === undefined || settings.pet === undefined || preset.pet === settings.pet.id)
  );
}

/** The settings that put a preset's look on screen; a preset from before pets leaves the pet alone. */
export function presetLook(preset: AppearancePreset, settings: Pick<Settings, "pet">): Partial<Settings> {
  return {
    theme: preset.theme,
    colorTheme: preset.colorTheme,
    backdrop: { ...preset.backdrop },
    ...(preset.pet !== undefined ? { pet: { ...settings.pet, id: preset.pet } } : {}),
  };
}

/** The theme's name, or "Name 2" when that look is already saved under it. */
export function suggestPresetName(themeName: string, presets: readonly Pick<AppearancePreset, "name">[]): string {
  const base = presetName(themeName) || "Look";
  const taken = new Set(presets.map((preset) => preset.name));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const suffix = ` ${n}`;
    const candidate = `${base.slice(0, Math.max(1, PRESET_NAME_MAX - suffix.length))}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

/** The current theme, mode, background and pet, under `name`. */
export function capturePreset(
  settings: Pick<Settings, "theme" | "colorTheme" | "backdrop"> & Partial<Pick<Settings, "pet">>,
  name: string,
  id: string,
): AppearancePreset {
  return {
    id,
    name: presetName(name),
    theme: settings.theme,
    colorTheme: settings.colorTheme,
    backdrop: { ...settings.backdrop },
    ...(settings.pet !== undefined ? { pet: settings.pet.id } : {}),
  };
}

// Colour themes: the ones Klein ships, the Omarchy theme followed live, and
// the user's own from files. A theme is a palette per mode (light, dark or
// both); Settings > Appearance picks the theme, and the mode setting picks
// which of its palettes shows. A palette names a handful of colours, the same
// vocabulary as Omarchy's colors.toml; everything else the stylesheet derives
// from them (cards, borders, hovers), so a theme can't miss a surface.

export type ThemeMode = "light" | "dark";

/** One mode of a theme, and the format of a theme file's `light` and `dark`. */
export interface ThemePalette {
  /** The chat and its panes. */
  background: string;
  /** Text. */
  foreground: string;
  /** Selection, focus, links, "done" badges. */
  accent?: string;
  /** The sidebar around the chat; derived from the background when absent. */
  sidebar?: string;
  /** Secondary text; derived from foreground and background when absent. */
  muted?: string;
  /** Menus, dropdowns and dialogs. */
  popover?: string;
  red?: string;
  orange?: string;
  yellow?: string;
  green?: string;
  cyan?: string;
  blue?: string;
  magenta?: string;
}

export interface ThemeInfo {
  /** "klein", "catppuccin", "omarchy", or "custom:<file>". */
  id: string;
  name: string;
  source: "builtin" | "omarchy" | "custom";
  light?: ThemePalette;
  dark?: ThemePalette;
  /** Custom themes: the file it was read from. */
  file?: string;
  /** Custom themes: why the file couldn't be used. */
  error?: string;
  /** Omarchy: the theme it follows, e.g. "hatsune-miku". */
  following?: string;
}

export const DEFAULT_THEME = "klein";

/** Folder (under Klein's user data) that custom theme files go in. */
export const THEMES_FOLDER = "themes";

const COLOR_KEYS = ["accent", "sidebar", "muted", "popover", "red", "orange", "yellow", "green", "cyan", "blue", "magenta"] as const;

/** The themes Klein ships. Klein's own palettes repeat the stylesheet's, for its preview; it sets no tokens. */
export const BUILTIN_THEMES: readonly ThemeInfo[] = [
  {
    id: "klein",
    name: "Klein",
    source: "builtin",
    light: {
      background: "#fcfcfc",
      foreground: "#27272a",
      sidebar: "#fafafa",
      muted: "#676773",
      popover: "#ffffff",
      accent: "#1b4ed8",
      red: "#c43066",
      orange: "#ba4610",
      yellow: "#9d5b00",
      green: "#1e7b35",
      cyan: "#067878",
      blue: "#1b4ed8",
      magenta: "#6e4eeb",
    },
    dark: {
      background: "#0a0a0a",
      foreground: "#f5f5f5",
      sidebar: "#000000",
      muted: "#929292",
      popover: "#111111",
      accent: "#487cfe",
      red: "#ff7aa5",
      orange: "#f08a4b",
      yellow: "#eaa63c",
      green: "#5fc46f",
      cyan: "#35bdbd",
      blue: "#6b9bff",
      magenta: "#a58bff",
    },
  },
  {
    id: "catppuccin",
    name: "Catppuccin",
    source: "builtin",
    light: {
      background: "#eff1f5",
      foreground: "#4c4f69",
      sidebar: "#dce0e8",
      accent: "#8839ef",
      red: "#d20f39",
      orange: "#fe640b",
      yellow: "#df8e1d",
      green: "#40a02b",
      cyan: "#179299",
      blue: "#1e66f5",
      magenta: "#8839ef",
    },
    dark: {
      background: "#1e1e2e",
      foreground: "#cdd6f4",
      sidebar: "#11111b",
      accent: "#cba6f7",
      red: "#f38ba8",
      orange: "#fab387",
      yellow: "#f9e2af",
      green: "#a6e3a1",
      cyan: "#94e2d5",
      blue: "#89b4fa",
      magenta: "#cba6f7",
    },
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    source: "builtin",
    light: {
      background: "#e1e2e7",
      foreground: "#3760bf",
      sidebar: "#d0d5e3",
      accent: "#2e7de9",
      red: "#f52a65",
      orange: "#b15c00",
      yellow: "#8c6c3e",
      green: "#587539",
      cyan: "#007197",
      blue: "#2e7de9",
      magenta: "#9854f1",
    },
    dark: {
      background: "#1a1b26",
      foreground: "#c0caf5",
      sidebar: "#16161e",
      accent: "#7aa2f7",
      red: "#f7768e",
      orange: "#ff9e64",
      yellow: "#e0af68",
      green: "#9ece6a",
      cyan: "#7dcfff",
      blue: "#7aa2f7",
      magenta: "#bb9af7",
    },
  },
  {
    id: "rose-pine",
    name: "Rosé Pine",
    source: "builtin",
    light: {
      background: "#faf4ed",
      foreground: "#575279",
      sidebar: "#f2e9e1",
      popover: "#fffaf3",
      accent: "#907aa9",
      red: "#b4637a",
      orange: "#d7827e",
      yellow: "#ea9d34",
      green: "#286983",
      cyan: "#56949f",
      blue: "#286983",
      magenta: "#907aa9",
    },
    dark: {
      background: "#191724",
      foreground: "#e0def4",
      sidebar: "#12101a",
      popover: "#1f1d2e",
      accent: "#c4a7e7",
      red: "#eb6f92",
      orange: "#ebbcba",
      yellow: "#f6c177",
      green: "#31748f",
      cyan: "#9ccfd8",
      blue: "#9ccfd8",
      magenta: "#c4a7e7",
    },
  },
  {
    id: "gruvbox",
    name: "Gruvbox",
    source: "builtin",
    light: {
      background: "#fbf1c7",
      foreground: "#3c3836",
      sidebar: "#ebdbb2",
      popover: "#f9f5d7",
      accent: "#af3a03",
      red: "#9d0006",
      orange: "#af3a03",
      yellow: "#b57614",
      green: "#79740e",
      cyan: "#427b58",
      blue: "#076678",
      magenta: "#8f3f71",
    },
    dark: {
      background: "#282828",
      foreground: "#ebdbb2",
      sidebar: "#1d2021",
      accent: "#fe8019",
      red: "#fb4934",
      orange: "#fe8019",
      yellow: "#fabd2f",
      green: "#b8bb26",
      cyan: "#8ec07c",
      blue: "#83a598",
      magenta: "#d3869b",
    },
  },
  {
    id: "everforest",
    name: "Everforest",
    source: "builtin",
    light: {
      background: "#fdf6e3",
      foreground: "#5c6a72",
      sidebar: "#efebd4",
      accent: "#8da101",
      red: "#f85552",
      orange: "#f57d26",
      yellow: "#dfa000",
      green: "#8da101",
      cyan: "#35a77c",
      blue: "#3a94c5",
      magenta: "#df69ba",
    },
    dark: {
      background: "#2d353b",
      foreground: "#d3c6aa",
      sidebar: "#232a2e",
      accent: "#a7c080",
      red: "#e67e80",
      orange: "#e69875",
      yellow: "#dbbc7f",
      green: "#a7c080",
      cyan: "#83c092",
      blue: "#7fbbb3",
      magenta: "#d699b6",
    },
  },
  {
    id: "kanagawa",
    name: "Kanagawa",
    source: "builtin",
    light: {
      background: "#f2ecbc",
      foreground: "#545464",
      sidebar: "#e5ddb0",
      accent: "#4d699b",
      red: "#c84053",
      orange: "#cc6d00",
      yellow: "#77713f",
      green: "#6f894e",
      cyan: "#597b75",
      blue: "#4d699b",
      magenta: "#624c83",
    },
    dark: {
      background: "#1f1f28",
      foreground: "#dcd7ba",
      sidebar: "#16161d",
      accent: "#7e9cd8",
      red: "#e46876",
      orange: "#ffa066",
      yellow: "#e6c384",
      green: "#98bb6c",
      cyan: "#7aa89f",
      blue: "#7fb4ca",
      magenta: "#957fb8",
    },
  },
  {
    id: "nord",
    name: "Nord",
    source: "builtin",
    dark: {
      background: "#2e3440",
      foreground: "#d8dee9",
      sidebar: "#242933",
      popover: "#3b4252",
      accent: "#88c0d0",
      red: "#bf616a",
      orange: "#d08770",
      yellow: "#ebcb8b",
      green: "#a3be8c",
      cyan: "#8fbcbb",
      blue: "#81a1c1",
      magenta: "#b48ead",
    },
  },
  {
    id: "solarized",
    name: "Solarized",
    source: "builtin",
    light: {
      background: "#fdf6e3",
      foreground: "#586e75",
      sidebar: "#eee8d5",
      accent: "#268bd2",
      red: "#dc322f",
      orange: "#cb4b16",
      yellow: "#b58900",
      green: "#859900",
      cyan: "#2aa198",
      blue: "#268bd2",
      magenta: "#6c71c4",
    },
    dark: {
      background: "#002b36",
      foreground: "#93a1a1",
      sidebar: "#00212b",
      popover: "#073642",
      accent: "#268bd2",
      red: "#dc322f",
      orange: "#cb4b16",
      yellow: "#b58900",
      green: "#859900",
      cyan: "#2aa198",
      blue: "#268bd2",
      magenta: "#6c71c4",
    },
  },
  {
    id: "flexoki",
    name: "Flexoki",
    source: "builtin",
    light: {
      background: "#fffcf0",
      foreground: "#100f0f",
      sidebar: "#f2f0e5",
      accent: "#205ea6",
      red: "#af3029",
      orange: "#bc5215",
      yellow: "#ad8301",
      green: "#66800b",
      cyan: "#24837b",
      blue: "#205ea6",
      magenta: "#5e409d",
    },
    dark: {
      background: "#1c1b1a",
      foreground: "#cecdc3",
      sidebar: "#100f0f",
      accent: "#4385be",
      red: "#d14d41",
      orange: "#da702c",
      yellow: "#d0a215",
      green: "#879a39",
      cyan: "#3aa99f",
      blue: "#4385be",
      magenta: "#8b7ec8",
    },
  },
  {
    id: "dracula",
    name: "Dracula",
    source: "builtin",
    dark: {
      background: "#282a36",
      foreground: "#f8f8f2",
      sidebar: "#21222c",
      popover: "#343746",
      accent: "#bd93f9",
      red: "#ff5555",
      orange: "#ffb86c",
      yellow: "#f1fa8c",
      green: "#50fa7b",
      cyan: "#8be9fd",
      blue: "#8be9fd",
      magenta: "#bd93f9",
    },
  },
];

/** The modes a theme comes in. */
export function themeModes(theme: ThemeInfo): ThemeMode[] {
  return (["light", "dark"] as const).filter((mode) => theme[mode] !== undefined);
}

/** The theme `id` names, or Klein's while it is missing or broken (a custom file deleted, say). */
export function findTheme(themes: readonly ThemeInfo[], id: string): ThemeInfo {
  const theme = themes.find((candidate) => candidate.id === id);
  return theme !== undefined && themeModes(theme).length > 0 ? theme : BUILTIN_THEMES[0]!;
}

/** The mode to show `theme` in: the wanted one if it has it, else the one it has. */
export function themeMode(theme: ThemeInfo, wanted: ThemeMode): ThemeMode {
  return theme[wanted] !== undefined ? wanted : wanted === "dark" ? "light" : "dark";
}

/** A theme in one mode only forces it; otherwise the appearance setting stands. */
export function forcedMode(theme: ThemeInfo): ThemeMode | undefined {
  const modes = themeModes(theme);
  return modes.length === 1 ? modes[0] : undefined;
}

// ---- colour arithmetic ---------------------------------------------------------

type Rgb = [number, number, number];

/** `#abc` or `#aabbcc` (any case) as `#aabbcc`; undefined for anything else. */
export function normalizeHex(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return undefined;
  const hex = match[1]!.toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex}`;
}

function rgb(hex: string): Rgb {
  return [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16)) as Rgb;
}

function hex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, "0")).join("")}`;
}

const linear = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const encode = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function luminance(color: string): number {
  const [r, g, b] = rgb(color);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `color-mix(in oklab, a weight, b)`, as the stylesheet mixes. */
export function mix(a: string, b: string, weight: number): string {
  const toLms = (color: string) => {
    const [lr, lg, lb] = rgb(color).map(linear) as Rgb;
    return [
      Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb),
      Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb),
      Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb),
    ];
  };
  const [la, lb] = [toLms(a), toLms(b)];
  const [l, m, s] = la.map((value, index) => (value * weight + lb[index]! * (1 - weight)) ** 3) as Rgb;
  return hex([
    encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]);
}

/** `color`, pulled toward `ink` just far enough to reach `ratio` against every surface. */
function readable(color: string, surfaces: string[], ink: string, ratio: number): string {
  for (let weight = 1; weight > 0; weight -= 0.02) {
    const candidate = mix(color, ink, weight);
    if (surfaces.every((surface) => contrast(candidate, surface) >= ratio)) return candidate;
  }
  return ink;
}

// ---- palettes to stylesheet tokens ---------------------------------------------

/** The sidebar a palette implies: a step darker than the chat, as Klein's own. */
export function sidebarColor(palette: ThemePalette, mode: ThemeMode): string {
  return palette.sidebar ?? (mode === "dark" ? mix(palette.background, "#000000", 0.55) : mix(palette.background, palette.foreground, 0.9));
}

/**
 * The custom properties (styles.css `:root`) that paint `palette` in `mode`.
 * Text colours that would be hard to read on the theme's surfaces are pulled
 * toward the foreground until they reach 4.5:1, with 7:1 for prose.
 */
export function themeTokens(palette: ThemePalette, mode: ThemeMode): Record<string, string> {
  const { background } = palette;
  const sidebar = sidebarColor(palette, mode);
  const surfaces = [background, sidebar];
  // Text clears 7:1 on the chat and the sidebar, deepened where a theme's
  // own falls short (Tokyo Night Day's blue, Solarized's greys): a chat is
  // mostly prose, and muted text needs room beneath it to stay legible.
  const foreground = readable(palette.foreground, surfaces, mode === "dark" ? "#ffffff" : "#000000", 7);
  const popover = palette.popover ?? (mode === "dark" ? mix(foreground, background, 0.04) : mix(background, "#ffffff", 0.4));
  // Badges, dialog hints, code, and selections also sit on raised or tinted surfaces.
  const textSurfaces = [...surfaces, popover, mix(foreground, background, 0.07)];
  const tint = (color: string | undefined) => color === undefined ? undefined : readable(color, textSurfaces, foreground, 4.5);
  const accent = tint(palette.accent ?? palette.blue);
  // The action fill is read under a white label, independently of link contrast.
  // Retain the composer's dark-theme tint, deepening very bright custom accents as needed.
  const action = accent && (mode === "dark" ? mix(accent, "#000000", 0.68) : accent);
  const tokens: Record<string, string | undefined> = {
    "--background": background,
    "--foreground": foreground,
    "--strip": sidebar,
    // Clears 4.5:1 even on the strip, where inactive tab titles sit.
    "--muted": readable(palette.muted ?? mix(foreground, background, 0.5), textSurfaces, foreground, 4.5),
    "--popover": popover,
    ...(mode === "light" ? { "--raised": mix(background, "#ffffff", 0.25) } : {}),
    "--accent": accent,
    "--action": action && readable(action, ["#ffffff"], "#000000", 4.5),
    "--p-blue": tint(palette.blue ?? palette.accent),
    "--p-violet": tint(palette.magenta),
    "--p-teal": tint(palette.cyan),
    "--p-green": tint(palette.green),
    "--p-amber": tint(palette.yellow ?? palette.orange),
    "--p-orange": tint(palette.orange ?? palette.yellow),
    "--p-rose": tint(palette.red),
    "--p-slate": tint(mix(foreground, background, 0.6)),
    "--danger": tint(palette.red),
    "--on-danger": mode === "dark" ? background : "#ffffff",
  };
  return Object.fromEntries(Object.entries(tokens).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

// ---- theme files ---------------------------------------------------------------

/** A palette from a theme file's object, or why it isn't one. */
export function parsePalette(input: unknown): ThemePalette | string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return "expected an object of colours";
  const value = input as Record<string, unknown>;
  const background = normalizeHex(value["background"]);
  const foreground = normalizeHex(value["foreground"]);
  if (background === undefined) return `"background" must be a colour like "#1e1e2e"`;
  if (foreground === undefined) return `"foreground" must be a colour like "#cdd6f4"`;
  const palette: ThemePalette = { background, foreground };
  for (const key of COLOR_KEYS) {
    if (value[key] === undefined) continue;
    const color = normalizeHex(value[key]);
    if (color === undefined) return `"${key}" must be a colour like "#89b4fa"`;
    palette[key] = color;
  }
  return palette;
}

/** The mode a lone palette is meant for: as it says, else by how dark its background is. */
function paletteMode(said: unknown, palette: ThemePalette): ThemeMode {
  if (said === "light" || said === "dark") return said;
  return luminance(palette.background) < 0.2 ? "dark" : "light";
}

/** "my-theme" → "My Theme". */
function titleFromFile(stem: string): string {
  return stem
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Klein's own format:
 *
 *   { "name": "Paper",
 *     "light": { "background": "#fbfaf7", "foreground": "#1d1c1a", "accent": "#c2410c" },
 *     "dark":  { "background": "#1a1917", "foreground": "#e8e6e1", "accent": "#fb923c" } }
 *
 * One of `light` and `dark` is enough. A theme in one mode can also put its
 * colours at the top level, with `"mode": "dark"`.
 */
export function parseThemeJson(text: string): Pick<ThemeInfo, "light" | "dark"> & { name?: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`not valid JSON (${(error as Error).message})`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("expected a JSON object");
  const object = value as Record<string, unknown>;
  const name = typeof object["name"] === "string" && object["name"].trim() !== "" ? object["name"].trim() : undefined;
  const result: Pick<ThemeInfo, "light" | "dark"> & { name?: string } = name !== undefined ? { name } : {};
  if (object["light"] === undefined && object["dark"] === undefined) {
    const palette = parsePalette(object);
    if (typeof palette === "string") throw new Error(palette);
    result[paletteMode(object["mode"], palette)] = palette;
    return result;
  }
  for (const mode of ["light", "dark"] as const) {
    if (object[mode] === undefined) continue;
    const palette = parsePalette(object[mode]);
    if (typeof palette === "string") throw new Error(`${mode}: ${palette}`);
    result[mode] = palette;
  }
  return result;
}

/**
 * An Omarchy colors.toml: `mode`, `accent`, `background`, `foreground`, the
 * named colours, and the darker backgrounds for the sidebar. Themes from
 * before Omarchy named its colours give the terminal's color0–15 instead.
 */
export function parseOmarchyColors(text: string): Pick<ThemeInfo, "light" | "dark"> {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^\s*([A-Za-z0-9_]+)\s*=\s*["']([^"']*)["']/.exec(line);
    if (match) values.set(match[1]!, match[2]!);
  }
  const get = (...keys: string[]) => keys.map((key) => values.get(key)).find((value) => value !== undefined);
  const palette = parsePalette({
    background: get("background"),
    foreground: get("foreground"),
    accent: get("accent", "blue", "color4"),
    sidebar: get("darker_background", "dark_background"),
    red: get("red", "color1"),
    orange: get("orange"),
    yellow: get("yellow", "color3"),
    green: get("green", "color2"),
    cyan: get("cyan", "color6"),
    blue: get("blue", "color4"),
    magenta: get("magenta", "color5"),
  });
  if (typeof palette === "string") throw new Error(palette);
  return { [paletteMode(values.get("mode"), palette)]: palette };
}

/** A custom theme from file `name` (`paper.json`, `nord.toml`, `eva01/colors.toml`) and its text. */
export function parseThemeFile(name: string, text: string): ThemeInfo {
  const parts = name.split("/");
  const base = parts.at(-1)!;
  const stem = base === "colors.toml" && parts.length > 1 ? parts.at(-2)! : base.replace(/\.(json|toml)$/i, "");
  const theme: ThemeInfo = { id: `custom:${name}`, name: titleFromFile(stem) || stem, source: "custom", file: name };
  try {
    const parsed: ReturnType<typeof parseThemeJson> = /\.toml$/i.test(base) ? parseOmarchyColors(text) : parseThemeJson(text);
    if (parsed.name !== undefined) theme.name = parsed.name;
    if (parsed.light) theme.light = parsed.light;
    if (parsed.dark) theme.dark = parsed.dark;
  } catch (error) {
    theme.error = (error as Error).message;
  }
  return theme;
}

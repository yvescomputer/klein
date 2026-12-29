import type { VizTheme } from "../shared/visualizations.js";

const THEME_SOURCES: Record<string, string> = {
  accent: "--faint",
  background: "--background",
  foreground: "--foreground",
  "muted-foreground": "--muted",
  muted: "--faint",
  card: "--card",
  "card-foreground": "--foreground",
  popover: "--popover",
  "popover-foreground": "--foreground",
  border: "--border",
  input: "--border",
  ring: "--accent",
  primary: "--action",
  "primary-foreground": "--on-action",
  secondary: "--faint",
  "secondary-foreground": "--foreground",
  destructive: "--danger",
  "destructive-foreground": "--on-danger",
  blue: "--p-blue",
  green: "--p-green",
  orange: "--p-orange",
  red: "--p-rose",
  purple: "--p-violet",
  yellow: "--p-amber",
  teal: "--p-teal",
  "viz-series-1": "--accent",
  "viz-series-2": "--p-orange",
  "viz-series-3": "--p-teal",
  "viz-series-4": "--p-violet",
  "viz-series-5": "--p-amber",
  "viz-series-6": "--p-rose",
};

/** Red, green and blue (0–255) of a resolved colour; undefined for anything not rgb(). */
function rgbOf(color: string): [number, number, number] | undefined {
  const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(color.trim());
  if (match === null) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Resolve colors in the host, before sending them into an isolated document. */
export function currentVizTheme(): VizTheme {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.append(probe);
  const vars: Record<string, string> = {};
  for (const [name, source] of Object.entries(THEME_SOURCES)) {
    probe.style.color = `var(${source})`;
    vars[name] = getComputedStyle(probe).color;
  }
  probe.remove();
  const background = rgbOf(vars["background"] ?? "");
  vars["accent-foreground"] = vars["foreground"]!;
  const [r, g, b] = background ?? [255, 255, 255];
  return { dark: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.4, vars };
}

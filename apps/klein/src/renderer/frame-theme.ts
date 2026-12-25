/** Shared frame tokens. Primary actions match Send. The visualization
 * API uses accent for a tinted surface and Live UI uses it for links. */
const THEME_SOURCES: Record<string, string> = {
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

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const linear = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** Resolve colors in the host, before sending them into an isolated document. */
export function frameTheme(kind: "live-ui" | "visualization") {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.append(probe);
  const vars: Record<string, string> = {};
  const sources = { ...THEME_SOURCES, accent: kind === "live-ui" ? "--accent" : "--faint" };
  for (const [name, source] of Object.entries(sources)) {
    probe.style.color = `var(${source})`;
    vars[name] = getComputedStyle(probe).color;
  }
  probe.remove();
  const background = rgbOf(vars["background"] ?? "");
  if (kind === "visualization") {
    vars["accent-foreground"] = vars["foreground"]!;
    const [r, g, b] = background ?? [255, 255, 255];
    return { dark: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.4, vars };
  }
  const accent = rgbOf(vars["accent"] ?? "");
  vars["accent-foreground"] = accent !== undefined && relativeLuminance(accent) > 0.18 ? "#000000" : "#ffffff";
  return { dark: background !== undefined ? relativeLuminance(background) < 0.2 : matchMedia("(prefers-color-scheme: dark)").matches, vars };
}

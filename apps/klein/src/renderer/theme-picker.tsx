import { radioKeys } from "./radio-keys.js";
import { FolderOpen } from "./icons/index.js";
import { Button, ItemButton } from "./controls.js";
import { themeMode, themeModes, themeTokens, type ThemeInfo } from "../shared/themes.js";

/** The accent, then the colours code and badges are drawn in. */
const SWATCHES = ["--accent", "--p-rose", "--p-amber", "--p-green", "--p-teal", "--p-violet"] as const;

/** What a theme card says under its name. */
function themeMeta(theme: ThemeInfo): string {
  if (theme.error !== undefined) return "Couldn't read";
  if (theme.source === "omarchy") return theme.following !== undefined ? `Follows ${theme.following}` : "Follows your desktop";
  const modes = themeModes(theme);
  if (modes.length === 2) return "Light and dark";
  return modes[0] === "dark" ? "Dark only" : "Light only";
}

/** A small window in the theme: the sidebar around the chat, its text, and its colours. */
export function ThemePreview({ theme, dark }: { theme: ThemeInfo; dark: boolean }) {
  const mode = themeMode(theme, dark ? "dark" : "light");
  const palette = theme[mode];
  if (palette === undefined) return <span className="theme-preview" data-empty="true" />;
  const tokens = themeTokens(palette, mode);
  const style = {
    "--tp-strip": tokens["--strip"],
    "--tp-background": palette.background,
    "--tp-foreground": tokens["--foreground"],
    "--tp-muted": tokens["--muted"],
  } as React.CSSProperties;
  return (
    <span aria-hidden="true" className="theme-preview" style={style}>
      <span className="theme-preview-chat">
        <span className="theme-preview-bubble" />
        <span className="theme-preview-line" data-width="long" />
        <span className="theme-preview-line" data-muted="true" data-width="short" />
        <span className="theme-preview-swatches">
          {SWATCHES.flatMap((token) => (tokens[token] === undefined ? [] : [<span key={token} style={{ background: tokens[token] }} />]))}
        </span>
      </span>
    </span>
  );
}

/**
 * Settings > Appearance's themes: a card per theme, previewed in the mode the
 * window is in now (or the one it has), and where custom themes come from.
 */
export function ThemePicker({
  themes,
  value,
  dark,
  onChange,
  labelledBy,
}: {
  themes: readonly ThemeInfo[];
  value: string;
  dark: boolean;
  onChange: (id: string) => void;
  labelledBy: string;
}) {
  const usable = themes.filter((theme) => theme.error === undefined);
  const selected = usable.some((theme) => theme.id === value) ? value : "klein";
  return (
    <div aria-labelledby={labelledBy} className="theme-grid" role="radiogroup" onKeyDown={radioKeys}>
      {themes.map((theme) => {
        const broken = theme.error !== undefined;
        const checked = theme.id === selected;
        return (
          <ItemButton
            kind="tile"
            aria-checked={checked}
            className="theme-card"
            data-selected={checked ? "true" : "false"}
            data-theme-id={theme.id}
            disabled={broken}
            key={theme.id}
            onClick={() => onChange(theme.id)}
            role="radio"
            tabIndex={checked ? 0 : -1}
            title={broken ? `${theme.file ?? theme.name}: ${theme.error}` : [theme.name, themeMeta(theme), theme.file].filter(Boolean).join(" · ")}
          >
            <ThemePreview dark={dark} theme={theme} />
            <span className="theme-card-name">{theme.name}</span>
            <span className={broken ? "theme-card-meta" : "visually-hidden"}>{themeMeta(theme)}</span>
          </ItemButton>
        );
      })}
    </div>
  );
}

/** The folder action belongs next to the palette it extends. */
export function CustomThemes() {
  return (
    <Button
      size="sm"
      variant="ghost"
      title="Add a theme JSON file or Omarchy colors.toml here. Changes appear immediately."
      onClick={() => void window.klein.openThemesFolder()}
    >
      <FolderOpen size={14} />
      Open themes folder
    </Button>
  );
}

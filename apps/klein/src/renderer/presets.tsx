import { useEffect, useState, type KeyboardEvent } from "react";
import { Ellipsis, Plus } from "./icons/index.js";
import { Facts } from "./facts.js";
import { Button, IconButton, ItemButton, Row } from "./controls.js";
import type { AppearancePreset, BackdropEntry, Settings } from "../shared/ipc.js";
import { backdropActive, PRESET_LIMIT, presetLook, sameAppearance } from "../shared/presets.js";
import { findTheme, forcedMode, type ThemeInfo } from "../shared/themes.js";
import { ContextMenu, MENU_SEPARATOR, type MenuEntry } from "./menu.js";
import { ThemePreview } from "./theme-picker.js";

/**
 * Settings > Appearance's saved looks. A card applies its theme, mode, and
 * background; the menu renames it, replaces it with the current look, or
 * deletes it. Save current adds the look on screen.
 */
export function AppearancePresets({
  settings,
  themes,
  dark,
  onChange,
  onSave,
  onRename,
}: {
  settings: Settings;
  themes: readonly ThemeInfo[];
  dark: boolean;
  onChange: (patch: Partial<Settings>) => void;
  /** Asks for a name, then stores the current look. */
  onSave: () => void;
  onRename: (id: string) => void;
}) {
  const [library, setLibrary] = useState<readonly BackdropEntry[] | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; keyboard: boolean } | null>(null);
  const full = settings.presets.length >= PRESET_LIMIT;
  const empty = settings.presets.length === 0;

  useEffect(() => {
    if (empty) return;
    let live = true;
    void window.klein
      .listBackdrops()
      .then((entries) => {
        if (live) setLibrary(entries);
      })
      .catch(() => {
        if (live) setLibrary([]);
      });
    return () => {
      live = false;
    };
  }, [empty]);

  const openMenu = (id: string, x: number, y: number, keyboard: boolean) => setMenu({ id, x, y, keyboard });

  const apply = (preset: AppearancePreset) => {
    if (sameAppearance(preset, settings)) return;
    onChange(presetLook(preset, settings));
  };

  const menuPreset = menu === null ? undefined : settings.presets.find((preset) => preset.id === menu.id);
  const menuItems: MenuEntry[] =
    menuPreset === undefined
      ? []
      : [
          { label: "Rename…", onSelect: () => onRename(menuPreset.id) },
          {
            label: "Update to current look",
            disabled: sameAppearance(menuPreset, settings),
            ...(sameAppearance(menuPreset, settings) ? { hint: "Already this look" } : {}),
            onSelect: () =>
              onChange({
                presets: settings.presets.map((preset) =>
                  preset.id === menuPreset.id
                    ? {
                        ...preset,
                        theme: settings.theme,
                        colorTheme: settings.colorTheme,
                        backdrop: { ...settings.backdrop },
                        pet: settings.pet.id,
                      }
                    : preset,
                ),
              }),
          },
          MENU_SEPARATOR,
          {
            label: "Delete",
            danger: true,
            onSelect: () => onChange({ presets: settings.presets.filter((preset) => preset.id !== menuPreset.id) }),
          },
        ];

  return (
    <>
      <Row title="Presets" hint={full ? `You can save up to ${PRESET_LIMIT} presets.` : "Save your theme, mode, wallpaper and pet together."}>
        {(label) => (
          <Button className="preset-save" aria-describedby={label["aria-describedby"]} disabled={full} onClick={onSave}>
            <Plus size={14} />
            Save current
          </Button>
        )}
      </Row>
      {!empty && <div className="theme-grid preset-grid">
        {settings.presets.map((preset) => {
          const theme = findTheme(themes, preset.colorTheme);
          const selected = sameAppearance(preset, settings);
          const thumb = backdropActive(preset.backdrop) ? library?.find((entry) => entry.id === preset.backdrop.image)?.thumb ?? "" : "";
          return (
            <div
              className="preset-card"
              key={preset.id}
              onContextMenu={(event) => {
                event.preventDefault();
                openMenu(preset.id, event.clientX, event.clientY, false);
              }}
            >
              <ItemButton
                kind="tile"
                aria-pressed={selected}
                className="theme-card"
                data-preset-id={preset.id}
                data-selected={selected ? "true" : "false"}
                onClick={() => apply(preset)}
                onKeyDown={(event) => openMenuFromKey(event, preset.id, openMenu)}
              >
                <ThemePreview dark={previewDark(preset, theme, dark)} theme={theme} />
                <span className="theme-card-name">{preset.name}</span>
                <span className="theme-card-meta">
                  {thumb !== "" && <img alt="" className="preset-thumb" draggable={false} src={thumb} />}
                  <Facts text={presetMeta(preset, theme)} />
                </span>
              </ItemButton>
              <IconButton
                overImage
                size="xs"
                aria-label={`Rename or delete ${preset.name}`}
                className="preset-more"
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  openMenu(preset.id, box.left, box.bottom, false);
                }}
                onKeyDown={(event) => openMenuFromKey(event, preset.id, openMenu)}
              >
                <Ellipsis size={14} />
              </IconButton>
            </div>
          );
        })}
      </div>}
      {menu !== null && menuPreset !== undefined && (
        <ContextMenu
          items={menuItems}
          keyboard={menu.keyboard}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}

function openMenuFromKey(
  event: KeyboardEvent<HTMLElement>,
  id: string,
  open: (id: string, x: number, y: number, keyboard: boolean) => void,
) {
  if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
  event.preventDefault();
  const box = event.currentTarget.getBoundingClientRect();
  open(id, box.left + 8, box.bottom, true);
}

/** Dark when the preset asks for it, or when it follows a dark system. A one-mode theme wins. */
function previewDark(preset: AppearancePreset, theme: ThemeInfo, systemDark: boolean): boolean {
  const mode = forcedMode(theme) ?? (preset.theme === "system" ? (systemDark ? "dark" : "light") : preset.theme);
  return mode === "dark";
}

function presetMeta(preset: AppearancePreset, theme: ThemeInfo): string {
  const image =
    !backdropActive(preset.backdrop) ? "No image" : preset.backdrop.rendering === "ascii" ? "ASCII" : "Image";
  return `${theme.name} · ${image}`;
}

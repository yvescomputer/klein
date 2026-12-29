// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BACKDROP, DEFAULT_SETTINGS, type AppearancePreset } from "../src/shared/ipc.js";
import {
  backdropActive,
  capturePreset,
  normalizeBackdrop,
  normalizePresets,
  PRESET_LIMIT,
  sameAppearance,
  suggestPresetName,
} from "../src/shared/presets.js";
import { BUILTIN_THEMES } from "../src/shared/themes.js";
import { AppearancePresets } from "../src/renderer/presets.js";

const backdrop = { ...DEFAULT_BACKDROP, image: "wh-night", rendering: "image" as const, strength: 0.8, dim: 0.2, blur: "full" as const };

const night: AppearancePreset = {
  id: "night",
  name: "Night",
  theme: "dark",
  colorTheme: "klein",
  backdrop,
};

describe("normalizeBackdrop", () => {
  it("keeps older wallpapers enabled and respects an explicit off switch", () => {
    expect(backdropActive(DEFAULT_BACKDROP)).toBe(false);
    expect(backdropActive(normalizeBackdrop({ image: "wh-night" }))).toBe(true);
    const off = normalizeBackdrop({ ...backdrop, enabled: false });
    expect(backdropActive(off)).toBe(false);
    expect(off.image).toBe(backdrop.image);
    expect(sameAppearance(night, { theme: night.theme, colorTheme: night.colorTheme, backdrop: off })).toBe(false);
  });

  it("defaults older and invalid blur settings to blur behind content", () => {
    expect(normalizeBackdrop({ image: "wh-night" }).blur).toBe("content");
    expect(normalizeBackdrop({ blur: "invalid" }).blur).toBe("content");
  });
});

describe("normalizePresets", () => {
  it("keeps the theme and wallpaper from a preset with obsolete styles", () => {
    const liveUi = { surfaces: [{ kind: "style", css: "body { display: none }" }] };
    expect(normalizePresets([{ ...night, liveUi }])).toEqual([night]);
  });

  it("keeps a complete look and fills in a partial one", () => {
    expect(normalizePresets([night, { id: "day", name: "  Day  ", colorTheme: "catppuccin" }])).toEqual([
      night,
      {
        id: "day",
        name: "Day",
        theme: "system",
        colorTheme: "catppuccin",
        backdrop: DEFAULT_BACKDROP,
      },
    ]);
  });

  it("drops blanks, duplicates, and anything past the limit", () => {
    const many = Array.from({ length: PRESET_LIMIT + 3 }, (_, index) => ({
      id: `p${index}`,
      name: `Look ${index}`,
      theme: "light",
      colorTheme: "klein",
      backdrop: DEFAULT_BACKDROP,
    }));
    const normalized = normalizePresets([
      null,
      { id: "night", name: "   " },
      { id: "", name: "Nope" },
      night,
      { ...night, name: "Again" },
      { name: "No id" },
      ...many,
    ]);
    expect(normalized[0]).toEqual(night);
    expect(normalized.filter((preset) => preset.id === "night")).toHaveLength(1);
    expect(normalized).toHaveLength(PRESET_LIMIT);
  });
});

describe("suggestPresetName", () => {
  it("uses the theme name, then a number when that name is taken", () => {
    expect(suggestPresetName("Klein", [])).toBe("Klein");
    expect(suggestPresetName("Klein", [{ name: "Klein" }])).toBe("Klein 2");
    expect(suggestPresetName("Klein", [{ name: "Klein" }, { name: "Klein 2" }])).toBe("Klein 3");
  });
});

describe("sameAppearance", () => {
  it("matches only when the theme, mode, and background are the same", () => {
    const settings = { ...DEFAULT_SETTINGS, theme: night.theme, colorTheme: night.colorTheme, backdrop: night.backdrop };
    expect(sameAppearance(night, settings)).toBe(true);
    expect(sameAppearance(night, { ...settings, theme: "light" })).toBe(false);
    expect(sameAppearance(night, { ...settings, backdrop: { ...night.backdrop, dim: 0 } })).toBe(false);
    expect(sameAppearance(night, { ...settings, backdrop: { ...night.backdrop, blur: "content" } })).toBe(false);
  });
});

describe("capturePreset", () => {
  it("copies the current look under the given name", () => {
    const settings = { ...DEFAULT_SETTINGS, theme: "dark" as const, colorTheme: "nord", backdrop };
    expect(capturePreset(settings, "  Quiet   night ", "quiet")).toEqual({
      id: "quiet",
      name: "Quiet night",
      theme: "dark",
      colorTheme: "nord",
      backdrop,
      pet: "",
    });
  });
});

describe("AppearancePresets", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (window as unknown as { klein: unknown }).klein = {
      listBackdrops: vi.fn().mockResolvedValue([{ id: "wh-night", thumb: "data:image/jpeg;base64,aa", source: "wallhaven", resolution: "", savedAt: 1 }]),
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function render(settings = { ...DEFAULT_SETTINGS, theme: "light" as const, presets: [night] }) {
    const onChange = vi.fn();
    const onSave = vi.fn();
    const onRename = vi.fn();
    act(() => {
      root.render(
        <AppearancePresets
          dark={false}
          settings={settings}
          themes={BUILTIN_THEMES}
          onChange={onChange}
          onRename={onRename}
          onSave={onSave}
        />,
      );
    });
    return { onChange, onSave, onRename };
  }

  it("applies a preset's theme, mode, and background", () => {
    const { onChange } = render();
    const card = container.querySelector<HTMLButtonElement>('[data-preset-id="night"]')!;
    expect(card.textContent).toContain("Night");
    expect(card.textContent).toContain("Image");
    act(() => card.click());
    expect(onChange).toHaveBeenCalledWith({
      theme: "dark",
      colorTheme: "klein",
      backdrop: night.backdrop,
    });
  });

  it("asks to save the current look and deletes from the menu", () => {
    const { onChange, onSave } = render();
    act(() => container.querySelector<HTMLButtonElement>(".preset-save")!.click());
    expect(onSave).toHaveBeenCalledOnce();

    act(() => container.querySelector<HTMLButtonElement>(".preset-more")!.click());
    const remove = [...container.querySelectorAll<HTMLButtonElement>(".menu-item")].find((button) => button.textContent?.includes("Delete"));
    act(() => remove?.click());
    expect(onChange).toHaveBeenCalledWith({ presets: [] });
  });

  it("replaces a preset with the current look", () => {
    const { onChange } = render();
    act(() => container.querySelector<HTMLButtonElement>(".preset-more")!.click());
    const update = [...container.querySelectorAll<HTMLButtonElement>(".menu-item")].find((button) =>
      button.textContent?.startsWith("Update to current look"),
    );
    act(() => update?.click());
    expect(onChange).toHaveBeenCalledWith({
      presets: [
        {
          ...night,
          theme: "light",
          colorTheme: DEFAULT_SETTINGS.colorTheme,
          backdrop: DEFAULT_SETTINGS.backdrop,
          pet: DEFAULT_SETTINGS.pet.id,
        },
      ],
    });
  });
});

import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ThemeLibrary } from "../src/main/themes.js";
import {
  BUILTIN_THEMES,
  contrast,
  findTheme,
  forcedMode,
  mix,
  normalizeHex,
  parseOmarchyColors,
  parseThemeFile,
  parseThemeJson,
  themeMode,
  themeModes,
  themeTokens,
} from "../src/shared/themes.js";

const MIKU = `# Hatsune Miku
mode = "dark"

accent    = "#39c5bb"
selection = "#1f3d4f"
muted     = "#3d5566"

background         = "#0f1a24"
dark_background    = "#0a121a"
darker_background  = "#060c11"

foreground        = "#d6eef0"

red     = "#ff5c8a"
yellow  = "#f5d76e"
orange  = "#ff9a6b"
green   = "#86e0a8"
cyan    = "#39c5bb"
blue    = "#5fa8e8"
magenta = "#e12885"
`;

describe("built-in themes", () => {
  const variants = BUILTIN_THEMES.flatMap((theme) =>
    themeModes(theme).map((mode) => ({ label: `${theme.name} ${mode}`, mode, palette: theme[mode]! })),
  );

  it("each come in at least one mode, with unique ids", () => {
    for (const theme of BUILTIN_THEMES) expect(themeModes(theme).length).toBeGreaterThan(0);
    expect(new Set(BUILTIN_THEMES.map((theme) => theme.id)).size).toBe(BUILTIN_THEMES.length);
  });

  it.each(variants)("$label: text reads on every surface", ({ mode, palette }) => {
    const tokens = themeTokens(palette, mode);
    const surfaces = [tokens["--background"]!, tokens["--strip"]!, tokens["--popover"]!];
    for (const surface of surfaces) expect(contrast(tokens["--foreground"]!, surface)).toBeGreaterThanOrEqual(4.5);
    for (const surface of [tokens["--background"]!, tokens["--strip"]!]) {
      expect(contrast(tokens["--foreground"]!, surface)).toBeGreaterThanOrEqual(7);
      expect(contrast(tokens["--muted"]!, surface)).toBeGreaterThanOrEqual(4.5);
    }
    if (tokens["--danger"]) expect(contrast(tokens["--danger"], tokens["--on-danger"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens["--action"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    // Muted text still reads as a step down from the text.
    const background = tokens["--background"]!;
    expect(contrast(tokens["--foreground"]!, background) / contrast(tokens["--muted"]!, background)).toBeGreaterThanOrEqual(1.3);
    surfaces.push(mix(tokens["--foreground"]!, background, 0.07));
    for (const name of ["--muted", "--accent", "--p-blue", "--p-violet", "--p-teal", "--p-green", "--p-amber", "--p-rose", "--p-orange", "--p-slate", "--danger"]) {
      // Klein's own leaves what it doesn't name to the stylesheet.
      if (tokens[name] === undefined) continue;
      for (const surface of surfaces) expect(contrast(tokens[name]!, surface), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("preserves a bright link accent while keeping white button labels legible", () => {
    const bright = themeTokens({ background: "#101010", foreground: "#f2f2f2", accent: "#fffa21" }, "dark");
    expect(bright["--accent"]).toBe("#fffa21");
    expect(contrast(bright["--action"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it.each(variants)("$label: the sidebar sits darker than the chat, as Klein's does", ({ mode, palette }) => {
    const tokens = themeTokens(palette, mode);
    expect(contrast(tokens["--strip"]!, "#000000")).toBeLessThanOrEqual(contrast(tokens["--background"]!, "#000000"));
  });
});

describe("choosing a theme", () => {
  it("falls back to Klein's for a theme that is gone or broken", () => {
    expect(findTheme(BUILTIN_THEMES, "custom:gone.json").id).toBe("klein");
    expect(findTheme([...BUILTIN_THEMES, { id: "custom:bad.json", name: "Bad", source: "custom", error: "x" }], "custom:bad.json").id).toBe("klein");
    expect(findTheme(BUILTIN_THEMES, "nord").id).toBe("nord");
  });

  it("shows the wanted mode when the theme has it, the one it has otherwise", () => {
    const nord = findTheme(BUILTIN_THEMES, "nord");
    const catppuccin = findTheme(BUILTIN_THEMES, "catppuccin");
    expect(themeMode(nord, "light")).toBe("dark");
    expect(forcedMode(nord)).toBe("dark");
    expect(themeMode(catppuccin, "light")).toBe("light");
    expect(forcedMode(catppuccin)).toBeUndefined();
  });
});

describe("theme files", () => {
  it("normalizes colours and refuses anything else", () => {
    expect(normalizeHex("#ABC")).toBe("#aabbcc");
    expect(normalizeHex(" #1E1E2E ")).toBe("#1e1e2e");
    expect(normalizeHex("red")).toBeUndefined();
    expect(normalizeHex("#12345")).toBeUndefined();
    expect(normalizeHex("url(https://example.com)")).toBeUndefined();
  });

  it("reads Klein's format with both modes", () => {
    const theme = parseThemeJson(
      JSON.stringify({
        name: "Paper",
        light: { background: "#fbfaf7", foreground: "#1d1c1a", accent: "#c2410c" },
        dark: { background: "#1a1917", foreground: "#e8e6e1", accent: "#FB923C" },
      }),
    );
    expect(theme.name).toBe("Paper");
    expect(theme.light).toEqual({ background: "#fbfaf7", foreground: "#1d1c1a", accent: "#c2410c" });
    expect(theme.dark?.accent).toBe("#fb923c");
  });

  it("reads a one-mode theme given at the top level", () => {
    const said = parseThemeJson(JSON.stringify({ mode: "light", background: "#222222", foreground: "#eeeeee" }));
    expect(said.light).toBeDefined();
    const guessed = parseThemeJson(JSON.stringify({ background: "#101010", foreground: "#eeeeee" }));
    expect(guessed.dark).toBeDefined();
    expect(guessed.light).toBeUndefined();
  });

  it("says what is wrong with a file it can't use", () => {
    expect(parseThemeFile("a.json", "{ nope").error).toMatch(/not valid JSON/);
    expect(parseThemeFile("b.json", JSON.stringify({ dark: { foreground: "#fff" } })).error).toMatch(/dark: "background"/);
    expect(parseThemeFile("c.json", JSON.stringify({ dark: { background: "#000", foreground: "#fff", accent: "blue" } })).error).toMatch(
      /"accent" must be a colour/,
    );
  });

  it("reads Omarchy's colors.toml", () => {
    const { dark, light } = parseOmarchyColors(MIKU);
    expect(light).toBeUndefined();
    expect(dark).toMatchObject({
      background: "#0f1a24",
      foreground: "#d6eef0",
      accent: "#39c5bb",
      sidebar: "#060c11",
      magenta: "#e12885",
    });
  });

  it("reads Omarchy themes from before the named colours", () => {
    const { light } = parseOmarchyColors(
      ['accent = "#1e66f5"', 'background = "#eff1f5"', 'foreground = "#4c4f69"', 'color1 = "#d20f39"', 'color2 = "#40a02b"'].join("\n"),
    );
    expect(light).toMatchObject({ red: "#d20f39", green: "#40a02b", accent: "#1e66f5" });
  });

  it("names a theme by its file, or by the folder an Omarchy theme came in", () => {
    expect(parseThemeFile("my-paper.json", JSON.stringify({ background: "#fff", foreground: "#000" })).name).toBe("My Paper");
    const eva = parseThemeFile("eva01/colors.toml", MIKU);
    expect(eva).toMatchObject({ id: "custom:eva01/colors.toml", name: "Eva01", source: "custom" });
    expect(eva.dark).toBeDefined();
  });
});

describe("ThemeLibrary", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("lists Klein's themes, the Omarchy theme and the user's files", async () => {
    dir = await mkdtemp(join(tmpdir(), "klein-themes-"));
    const themes = join(dir, "themes");
    const omarchy = join(dir, "omarchy", "current");
    await mkdir(join(themes, "eva01"), { recursive: true });
    await mkdir(join(omarchy, "theme"), { recursive: true });
    await writeFile(join(omarchy, "theme", "colors.toml"), MIKU);
    await writeFile(join(omarchy, "theme.name"), "hatsune-miku\n");
    await writeFile(join(themes, "paper.json"), JSON.stringify({ name: "Paper", light: { background: "#fff", foreground: "#111" } }));
    await writeFile(join(themes, "broken.json"), "{");
    await writeFile(join(themes, "notes.txt"), "not a theme");
    await writeFile(join(themes, "eva01", "colors.toml"), MIKU);

    const library = new ThemeLibrary({ dir: themes, omarchyDir: omarchy, onChange: () => {} });
    const list = await library.refresh();
    expect(list.slice(0, BUILTIN_THEMES.length)).toEqual(BUILTIN_THEMES);
    const rest = list.slice(BUILTIN_THEMES.length);
    expect(rest.map((theme) => theme.id)).toEqual(["omarchy", "custom:broken.json", "custom:eva01/colors.toml", "custom:paper.json"]);
    expect(rest[0]).toMatchObject({ name: "Omarchy", following: "hatsune-miku" });
    expect(rest[1]!.error).toBeDefined();
  });

  it("offers no Omarchy theme without Omarchy", async () => {
    dir = await mkdtemp(join(tmpdir(), "klein-themes-"));
    const library = new ThemeLibrary({ dir: join(dir, "themes"), omarchyDir: join(dir, "nowhere"), onChange: () => {} });
    expect(await library.refresh()).toEqual(BUILTIN_THEMES);
  });
});

describe("ThemeLibrary watching", () => {
  let dir: string;
  let library: ThemeLibrary | undefined;
  afterEach(async () => {
    library?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("reads a theme again when an editor saves it by rename", async () => {
    dir = await mkdtemp(join(tmpdir(), "klein-themes-"));
    const file = join(dir, "paper.json");
    await writeFile(file, JSON.stringify({ light: { background: "#ffffff", foreground: "#111111" } }));
    const changes: string[] = [];
    library = new ThemeLibrary({
      dir,
      onChange: (themes) => changes.push(themes.find((theme) => theme.id === "custom:paper.json")!.light!.background),
    });
    await library.start();
    for (const background of ["#eeeeee", "#dddddd"]) {
      await writeFile(`${file}.tmp`, JSON.stringify({ light: { background, foreground: "#111111" } }));
      await rename(`${file}.tmp`, file);
      await expect.poll(() => changes.at(-1), { timeout: 3000 }).toBe(background);
    }
  });
});

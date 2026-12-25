import { Ellipsis, Folder, Plus, Search, Trash2 } from "../../../src/renderer/icons/index.js";
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AttentionBadge } from "../../../src/renderer/attention-badge.js";
import {
  Button, Checkbox, ColorField, Disclosure, IconButton, LabeledField, Row, Segmented, SelectField,
  SendButton, Slider, TextArea, TextField, Toggle,
} from "../../../src/renderer/controls.js";
import { KleinMark } from "../../../src/renderer/klein-mark.js";
import { ConfirmDialog, ContextMenu, InputDialog } from "../../../src/renderer/menu.js";
import { CommandPalette } from "../../../src/renderer/palette.js";
import { Select } from "../../../src/renderer/select.js";
import { ThemePicker } from "../../../src/renderer/theme-picker.js";
import {
  BUILTIN_THEMES, DEFAULT_THEME, contrast, findTheme, themeMode, themeTokens, type ThemeMode,
} from "../../../src/shared/themes.js";

const INKS = ["foreground", "muted", "accent", "p-violet", "p-teal", "p-green", "p-amber", "p-rose", "p-orange"];
const MODES = [{ label: "Light", value: "light" }, { label: "Dark", value: "dark" }] as const;
type Dialog = "search" | "rename" | "reset" | { x: number; y: number };

function Preferences() {
  const [style, setStyle] = useState("island");
  const [enabled, setEnabled] = useState(true);
  const [strength, setStrength] = useState(35);
  const [color, setColor] = useState("#1b4ed8");
  const [preset, setPreset] = useState("notes");
  return (
    <section className="preferences">
      <h2>Settings rows</h2>
      <Row title="Notifications" hint="Choose how requests appear.">
        {(label) => (
          <Segmented
            {...label}
            value={style}
            options={[{ value: "off", label: "Off" }, { value: "island", label: "Island" }, { value: "system", label: "System" }]}
            onChange={setStyle}
          />
        )}
      </Row>
      <Row title="Chat background">
        {(label) => <Toggle {...label} checked={enabled} onChange={setEnabled} />}
      </Row>
      <Row title="Intensity" hint={strength + "%"}>
        {(label) => <Slider {...label} disabled={!enabled} value={strength} onChange={setStrength} />}
      </Row>
      <Disclosure title="More fields" hint="Color, menus and notes">
        <Row title="Color">
          {(label) => <ColorField {...label} value={color} onChange={(event) => setColor(event.target.value)} />}
        </Row>
        <Row title="Preset">
          {(label) => (
            <Select
              {...label}
              value={preset}
              options={[{ label: "Notes", value: "notes" }, { label: "Outline", value: "outline" }]}
              onChange={setPreset}
            />
          )}
        </Row>
        <Row title="Native preset menu">
          {(label) => (
            <SelectField {...label} value={preset} onChange={(event) => setPreset(event.target.value)}>
              <option value="notes">Notes</option>
              <option value="outline">Outline</option>
            </SelectField>
          )}
        </Row>
        <Row title="Include project context">{(label) => <Checkbox {...label} defaultChecked />}</Row>
        <LabeledField label="Notes">
          <TextArea rows={3} placeholder="Leave a note…" />
        </LabeledField>
      </Disclosure>
    </section>
  );
}

function Gallery() {
  const [themeId, setThemeId] = useState(DEFAULT_THEME);
  const [mode, setMode] = useState<ThemeMode>(matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const [name, setName] = useState("Field notes");
  const [running, setRunning] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [colors, setColors] = useState<Record<string, string>>({});
  const theme = findTheme(BUILTIN_THEMES, themeId);
  const effective = themeMode(theme, mode);
  const close = () => setDialog(null);
  const reset = () => { setName("Field notes"); setThemeId(DEFAULT_THEME); };
  const actions = [
    { id: "rename", label: "Rename project…", run: () => setDialog("rename") },
    { id: "reset", label: "Reset preview…", run: () => setDialog("reset") },
  ];
  useLayoutEffect(() => {
    const root = document.documentElement;
    const tokens = theme.id === DEFAULT_THEME ? {} : themeTokens(theme[effective]!, effective);
    root.dataset.previewMode = effective;
    root.style.colorScheme = effective;
    root.toggleAttribute("data-theme-overrides", theme.id !== DEFAULT_THEME);
    for (const [key, color] of Object.entries(tokens)) root.style.setProperty(key, color);
    const css = getComputedStyle(root);
    setColors(Object.fromEntries([...INKS, "action", "on-action", "background"].map((ink) =>
      [ink, css.getPropertyValue("--" + ink).trim()])));
    return () => { for (const key of Object.keys(tokens)) root.style.removeProperty(key); };
  }, [effective, theme]);

  return <>
    <main>
      <header>
        <KleinMark size={42} />
        <div><h1>Desktop controls</h1><p>{theme.name} · {effective} mode</p></div>
        <Segmented<ThemeMode> aria-label="Preferred mode" options={MODES} value={mode} onChange={setMode} />
      </header>
      <section>
        <h2>Actions</h2>
        <div className="samples">
          <Button variant="primary" onClick={() => setDialog("search")}><Search size={15} />Search commands</Button>
          <Button onClick={() => setDialog("rename")}><Folder size={15} />Rename project</Button>
          <Button variant="ghost" onClick={() => setDialog("search")}>Search</Button>
          <Button variant="link" onClick={() => setDialog("rename")}>Rename</Button>
          <IconButton
            aria-label="Project actions"
            aria-haspopup="menu"
            aria-expanded={dialog !== null && typeof dialog === "object"}
            onClick={(event) => {
              const { left, bottom } = event.currentTarget.getBoundingClientRect();
              setDialog({ x: left, y: bottom + 4 });
            }}
          ><Ellipsis size={17} /></IconButton>
          <Button disabled>Offline</Button>
          <Button variant="danger-ghost" onClick={() => setDialog("reset")}><Trash2 size={14} />Reset</Button>
          <Button variant="danger" onClick={() => setDialog("reset")}>Reset preview</Button>
        </div>
        <div className="samples action-sizes">
          {(["xs", "sm", "md", "lg"] as const).map((size) => (
            <Button key={size} variant="primary" size={size} onClick={() => setDialog("rename")}>
              <Plus size={size === "xs" ? 12 : 14} />{size.toUpperCase()}
            </Button>
          ))}
          <SendButton onClick={() => setRunning(!running)} stop={running} />
          <SendButton compact disabled />
          <Button variant="primary" disabled>Send</Button>
          {colors.action && <span className="metrics">{colors.action} · {contrast(colors.action, colors["on-action"]!).toFixed(2)}∶1</span>}
        </div>
      </section>
      <section>
        <h2>Project</h2>
        <div className="samples">
          <TextField aria-label="Project name" value={name} onChange={(event) => setName(event.target.value)} />
          {(["approval", "question", "done", "failed", "stopped"] as const).map((kind) => <AttentionBadge key={kind} kind={kind} />)}
        </div>
      </section>
      <Preferences />
      <section>
        <h2 id="themes">Theme previews</h2>
        <ThemePicker themes={BUILTIN_THEMES} value={themeId} dark={mode === "dark"} onChange={setThemeId} labelledBy="themes" />
      </section>
      <section>
        <h2>Text colors</h2>
        <div className="swatches">
          {INKS.map((ink) => {
            const color = colors[ink];
            return color && <div key={ink}>
              <div className="sample-ink" style={{ background: color }} />
              <code>--{ink}</code>
              <div className="metrics">{contrast(color, colors.background!).toFixed(2)}∶1</div>
            </div>;
          })}
        </div>
        <p className="metrics">Contrast against the page background</p>
      </section>
      <section>
        <h2>Type scale</h2>
        {["display", "heading", "title", "body", "ui", "meta", "micro"].map((step) => (
          <div key={step} className="type-sample">
            <code>--text-{step}</code>
            <span style={{ fontSize: `var(--text-${step})` }}>Review changes in {name || "a project"}</span>
          </div>
        ))}
      </section>
      <p>These examples use the desktop renderer. Changes stay in this preview until you reload.</p>
    </main>
    {dialog === "search" && <CommandPalette actions={actions.map((action) => ({ ...action, group: "Preview" }))} onClose={close} />}
    {dialog === "rename" && <InputDialog title="Project name" initial={name} confirmLabel="Rename" onSubmit={setName} onClose={close} />}
    {dialog === "reset" && <ConfirmDialog title="Reset preview?" body="Restore the sample name and Klein theme." confirmLabel="Reset" danger onConfirm={reset} onClose={close} />}
    {dialog && typeof dialog === "object" && <ContextMenu keyboard {...dialog} items={actions.map(({ id, label, run }) => ({ label, danger: id === "reset", onSelect: run }))} onClose={close} />}
  </>;
}

createRoot(document.getElementById("root")!).render(<Gallery />);

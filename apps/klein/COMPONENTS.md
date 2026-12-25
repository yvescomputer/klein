# Klein desktop controls

Use [controls.tsx](src/renderer/controls.tsx) for buttons, fields and settings rows.
[controls.css](src/renderer/controls.css) defines their dimensions, states and focus rings.
The app, notification window, browser extension and [gallery](test/ui/gallery/gallery.tsx)
use the same stylesheet. The [iOS controls](../klein-ios/COMPONENTS.md) follow the same
action hierarchy with native touch targets.

## Choosing a control

| Intent | Component |
| --- | --- |
| Main action in a group | `Button variant="primary"` |
| Other actions, including Cancel | `Button` |
| Quiet toolbar action or a link in text | `Button variant="ghost"` or `Button variant="link"` |
| Confirm a destructive action | `Button variant="danger"` |
| Offer a destructive action in a list | `Button variant="danger-ghost"` or `IconButton danger` |
| Icon alone | `IconButton` with an accessible name. Use `overImage` on thumbnails. |
| Navigate to a URL | `ButtonLink` with `href` |
| Send or stop a message | `SendButton` |
| A whole menu item, tile or disclosure trigger | `ItemButton` with an explicit `kind` |
| Copy to the clipboard | [CopyButton](src/renderer/copy-button.tsx) |
| Text, numbers or multiple lines | `TextField`, `TextArea` and `LabeledField` |
| Choose one option | [Select](src/renderer/select.tsx), `SelectField` for native menus or `Segmented` for short lists |
| Other values | `Checkbox`, `Radio`, `Toggle`, `Slider` or `ColorField` |
| Expand a group in place | `Disclosure` |
| Prompt or sectioned window | [Dialog, DialogHeader and WorkspaceDialog](src/renderer/dialog.tsx) |

Buttons default to `type="button"`. Give a form's committing action `type="submit"`.
Use `disabled` for unavailable actions. Use `aria-disabled` when a button needs
to remain keyboard focusable to explain why it's unavailable.

Pass the label from `Row` to the control so screen readers announce the setting
and its hint. Use the visible label on a text action and pass only the description
if the action has a different name.

```tsx
<Row title="Chat background" hint="Show the chosen image behind messages.">
  {(label) => <Toggle {...label} checked={enabled} onChange={setEnabled} />}
</Row>
```

## Appearance

How the window looks, and why, is in [ui/NOTES.md](src/renderer/ui/NOTES.md). Its sheets
restyle these controls inside the app. The table and the blues below are the shared
defaults, which the notification window, the browser extension and the gallery show as they are.

Primary buttons use `--action` and `--on-action`. The default blues are
`#1b4ed8` in light mode and `#346bf1` in dark mode. [Theme tokens](src/shared/themes.ts)
keep white labels readable with a custom palette. In the app Send is the text colour.
Use `--accent` for text accents.

| Size | Text button minimum height | Label line height | Icon button |
| --- | ---: | ---: | ---: |
| `xs` | 24 px | 14 px | 22 px |
| `sm` | 26 px | 16 px | 24 px |
| `md` (default) | 32 px | 18 px | 28 px |
| `lg` | 40 px | 20 px | 32 px |

The even line heights keep the text baseline centered at each size. Keep local
CSS for layout and positioning. Make size, color and interaction changes in
the shared controls. Sandboxed HTML and exported pages use the portable
[frame styles](src/main/frame-controls.ts), with active colors supplied by
[frame-theme.ts](src/renderer/frame-theme.ts) when hosted in Klein.

## Spacing, motion and depth

[controls.css](src/renderer/controls.css) names the steps every sheet uses.
[styles.test.ts](test/styles.test.ts) fails when a sheet steps off them.

| What | Steps |
| --- | --- |
| Padding, margin and gap | 0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28 px |
| Motion | `--dur-fast` for hover and press, `--dur-base` for menus and rows, `--dur-slow` for panels |
| Depth | `--elevation-1` lifted parts, `2` the composer, `3` menus, `4` dialogs and windows |
| Stacking | `--z-*`, named by what sits there |
| Icons | 12, 14 or 16 px. Illustrations start at 20 px. The stroke is set once in `styles.css`. |

Lists that float (menus, pickers, the chat menu) show one highlight. Pass
`followPointer` from [menu.tsx](src/renderer/menu.tsx) as `onPointerMove`, so
the pointer moves the same highlight as the arrow keys. Standalone controls
keep the focus ring. A region that takes focus so the keys can scroll it shows
none; a new kind of control goes in the list by `:focus-visible` in `styles.css`.

## Settings and verification

Add a section and its search entries in [settings.tsx](src/renderer/settings.tsx).
Give a `Row` a one-line `hint`, including anything it can cost or expose. Put the
rest in `more`, which folds behind **Learn more**. Keep the contents of a disclosure mounted so search can reveal the matching row.
Use `showMachines({ section: "Connections" })` to open the Machines tab at
a specific view. The destinations and their search terms live in
[machine-status.ts](src/renderer/machine-status.ts). Use the shared
`page-links` styles and `MenuButton` for secondary navigation. Keep the
first four destinations visible, put remaining destinations in **More**,
and present all of them in one `Select` when space is tight. Arrow keys
move focus. Enter or Space opens a view. Keep opening a terminal an
explicit user action, including when a search matches that view.

Run `pnpm ui:gallery` from this directory and open the printed file URL for
an interactive preview. Run `UI_GALLERY=1 pnpm test:ui` to verify button heights,
label pixels, themes and accessibility in Electron. The [UI checks](test/ui/README.md)
also cover Settings navigation, Machines workflows and narrow layouts.

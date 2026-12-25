# Desktop design review

Klein already defines its type scale, corner radii, palette, disabled state and item height in [controls.css](../../apps/klein/src/renderer/controls.css), and the look of its window in [ui/css](../../apps/klein/src/renderer/ui/NOTES.md). This pass aligns the shared controls and gives maintainers executable checks for regressions.

| Surface | Change | What to check |
| --- | --- | --- |
| Keyboard focus | The shared focus ring uses the theme accent and a system highlight in forced colors. | Search, fields, menus, image buttons and scrollers must remain distinguishable from hover. |
| Settings | Headers and corners use the shared scale. Compact settings place the section chooser above the details. | At 200% zoom, every section must remain usable without horizontal scrolling in the content area. |
| Menus and pickers | Anchors respect viewport edges, long lists scroll and command selection has a visible outline. | Test long model names and many projects near each corner. Confirm the first and last actions remain clickable. |
| Confirmations | The stop-key prompt uses the shared confirmation, including its button pair and keyboard behavior. Compact dialogs can scroll and actions wrap. | Inspect a long path, a long list of files and a short window. Verify the action is still reachable. |
| Themes | Adjusted text contrast in light and dark modes. Theme previews use the same foreground calculation as the application. | Read hints and secondary labels over cards and selections. Inspect custom palettes with unusual colors manually. |

## Interactive control gallery

Run `pnpm --filter klein ui:gallery` from the repository root, then open the printed local URL. The [gallery](../../apps/klein/test/ui/gallery/gallery.tsx) renders the same menu, command palette, confirmation, rename field, status badges, select and theme picker used by the desktop. Change the preview name to test the type scale, use arrow keys to browse built-in themes, and compare text colors against the current page. Settings only affect the preview. Rebuild to pick up changes to shared controls or styling.

The output lives under `apps/klein/out/ui-gallery`, outside the packaged desktop. It uses bundled fonts, scripts and styles, with no network access or workspace connection.

## Visual regression review

Run `UI_THEME=light UI_CAPTURE=1 pnpm test:ui` and repeat in dark mode from `apps/klein`. The [test guide](../../apps/klein/test/ui/README.md) describes the synthetic workspace and isolated display. Compare captures of the same scenario on the candidate and the last known good build. Compare on the same OS and display scale. Keep captures local and remove them when done.

The runner checks viewport bounds, horizontal overflow, popup coverage and cursor pixels. It also checks the settings layout at double zoom. A reviewer still needs to inspect wrapping, type, color, spacing, motion and visual hierarchy. Record each issue with the screen, how to reach it, zoom level, theme, expected result and observed result.

## Remaining coverage

Before promoting the release, inspect signed-out and loading states, connection failures, approval and retry flows, long markdown and diffs, image and document previews, split panels, mobile pairing, and custom themes. Repeat on Windows and macOS. The Linux smoke run covers a subset of these states. See [accessibility checks](accessibility-audit.md) for the parallel assistive technology review.

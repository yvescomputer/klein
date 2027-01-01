# Desktop accessibility review

Klein targets WCAG 2.2 AA. This review covers the desktop changes and records the work still needed for a release decision. Automated results apply only to the screens, states and environments exercised.

## Findings and fixes

| Area | Finding | Change | Evidence |
| --- | --- | --- | --- |
| App shell | Reaching the conversation could require crossing many navigation controls. | A keyboard skip button moves to a named workspace landmark. Startup and chat state changes have short announcements. | Inspect the first keyboard stop, then verify focus moves to the main region. |
| Search | Arrow selection was visible without an accessible relationship to the search field. | The combobox points to the current result and named list. It announces empty and pending states. | Keyboard tests verify the active option, Enter and Tab. |
| Dialogs | Escape could fire twice during rename or close Settings behind a stop-key prompt. | Shared dialog handling ignores active input composition, skips hidden and inert controls, returns focus and defaults the stop-key confirmation to Cancel. | Stacked dialog, rename and remote control confirmation tests. |
| Menus | Project color choices were outside arrow navigation and long menus could extend off screen. | Color choices expose checked state. Menus stay within the viewport and scroll. Select triggers identify their active option. | Arrow navigation, disabled rows and Escape in a nested picker. |
| Settings | Repeated permission groups lacked context. At high zoom, two columns left little room for controls. | Permission groups identify the app or site. Errors announce themselves. Compact navigation moves above the section. | All sections checked in the isolated desktop at 200% zoom, including horizontal overflow. |
| Contrast | Dark popup hints and light metadata were too faint on tinted surfaces. | Shared palette computation checks foreground, muted and semantic colors on multiple surfaces. Keyboard controls share a high contrast focus outline. | Theme and stylesheet tests plus axe-core in both modes. |
| Secondary panes | Picker groups, file navigation and manual computer control lacked consistent keyboard behavior. | Added keyboard navigation, named controls and an explicit release shortcut for manual control. | [Panel tests](../../apps/klein/test/panel-accessibility.test.tsx). |

## Reproduce the checks

Run from `apps/klein` after following the [UI test setup](../../apps/klein/test/ui/README.md). The default fixture is synthetic. The UI runner builds a disposable app in a private Linux display and network namespace.

```sh
pnpm exec vitest run test/accessible-controls.test.tsx test/settings-search.test.tsx test/themes.test.ts test/styles.test.ts test/remote-screen.test.tsx test/panel-accessibility.test.tsx
UI_THEME=light pnpm test:ui
UI_THEME=dark pnpm test:ui
UI_ONBOARDING=1 pnpm test:ui
```

Axe-core runs in the renderer and checks the applicable WCAG A and AA rules through 2.2. A reported violation fails the run. Reports include a scenario name, rule and count. Incomplete rules need human review. The release reviewer should record the commit and OS alongside results.

## Open release checks

- [ ] Test packaged builds with VoiceOver on macOS, NVDA on Windows and Orca on Linux. Start a chat, navigate results, accept and deny approvals, cancel a turn and restore a backup using the keyboard. Verify each status is spoken once and streaming text never interrupts typing.
- [ ] Test Windows contrast themes, enlarged text and reduced motion in the packaged app. Inspect both built-in color modes, image backgrounds and user themes. Verify focus remains visible at scroll boundaries.
- [ ] Review small pointer targets, drag alternatives, non-text content, and long translated or right-to-left strings. Test the file picker, platform permission dialogs, embedded documents, live computer views and remote sessions with real devices.
- [ ] Verify offline, signed-out and permission-denied states in the same flows. Track failures with reproducible steps and a proposed owner. Repeat relevant tests after changes to shared controls.

The iOS companion, browser extension and landing page need separate platform reviews.

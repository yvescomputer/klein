# iOS companion release checks

The iOS 17+ companion connects to a paired computer. Its session list can contain the first line of a prompt as a thread title. That list and project metadata remain available offline. The companion has no separate analytics client. A review of the Swift sources found no explicit prompt logging. The paired computer can report desktop activity according to its own analytics preference.

## What changed

- The offline workspace cache requests complete iOS file protection for existing files and atomic writes. A re-pair of the same computer keeps the cache. Forgetting a pairing cancels pending saves and schedules removal after any write in progress. This removes the phone's cached workspace list. It does not remove desktop history, saved personalization or recent folder preferences.
- The connection uses an ephemeral URL session with its HTTP cache disabled. The pairing input is marked privacy-sensitive.
- Project sections report expanded state, activity and attention counts. Project filters announce selection. VoiceOver can read connection status, attachment state and checklist progress without inferring them from icons.
- The effort control exposes a native picker so it can be used without dragging a timed scrubber. The composer identifies the project, agent, model and permission menus. The folder menu and wallpaper controls have accessible names. Approval choices can grow with their labels.
- Reduce Motion suppresses the connection pulse and animated jump to the latest reply.

## Verification

The Swift 6.3.2 frontend parsed every Swift source on Linux. A temporary Foundation harness compiled the cache methods and wire model types with synthetic data. It exercised saving, reloading the original title and forgetting a workspace while another save was pending. Both the existing file and the attempted late write were absent after forgetting. This harness cannot verify iOS file protection or SwiftUI behavior.

## Before shipping on iOS

- [ ] Build the Klein target with Xcode. Exercise pairing from both a QR code and a pasted link on an iPhone and iPad.
- [ ] With VoiceOver, select a computer and a project, start a thread, choose agent, permission mode, model and effort, then attach, remove, send, stop and resume. Check the heading rotor and the distinction between an empty project and a collapsed section.
- [ ] Confirm that approval choices and task state remain readable with Larger Text, Bold Text and increased contrast. The existing app-wide Dynamic Type ceiling of XXXL and narrower navigation title limit remain gaps. Validate reflow before lifting these limits.
- [ ] With Reduce Motion enabled, observe the connection status and jump to the latest reply. Check third-party activity indicators separately.
- [ ] Use a passcode-protected physical device to test cache protection on a locked phone. Confirm offline titles survive reconnect and re-pair. Forget a computer during a refresh, relaunch and check its workspace cache remains absent.
- [ ] With a synthetic conversation, inspect release logs and network destinations. Confirm that the phone makes no independent analytics requests and that application diagnostics contain no prompt text.

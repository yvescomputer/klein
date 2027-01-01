# Where the state of the page went

What held state or did something in `apps/klein/src/renderer`, and where this crate does it. Line numbers are those of the source when it was ported; what came into it later has none. All of app.tsx and renderer.tsx was compared with its port once more, function by function; crates/app/tests/composer.rs, workspace.rs and around.rs hold what had been lost.

How the parts translate:

- State is a signal of `App`. Its setter is `set` on the signal, or the action that changes it.
- A ref that only kept the last state for a callback is gone: `peek` on a signal is never behind. A ref with something of its own is a field of `Core`.
- A memo is a plain function or is worked out where it is used.
- An effect that listened to the service is a listener in `listen` in events.rs, run in the order things arrived. The others are effects in `follow` in boot.rs.
- An event sent through `window` is a call of the action itself.

"The surface's" and "the window's" mark what belongs to another crate, which this one gives what it needs.

## app.tsx

### Above the component

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 247 | `MAX_BUFFERED_SESSION_EVENTS` | top level | `MAX_BUFFERED` in events.rs |
| 249 | `BUFFER_TTL_MS` | top level | `BUFFER_TTL_MS` in events.rs |
| 251 | `WAKE_DELAY_MS` | top level | `WAKE_DELAY_MS` in sessions.rs |
| 253 | `OPENED_AFTER_MS` | top level | `OPENED_AFTER_MS` in list.rs |
| 254 | `NO_STASH` | top level | not needed: an empty constant that kept a memo from drawing again |
| 257 | `withoutArchived` | top level | `without_archived` in klein-model |
| 258 | `away` | value | `away` is a local of `without_archived` in klein-model |
| 263 | `draftKey` | top level | `draft_key` in klein-model |
| 268 | `PROBE_TTL_MS` | top level | `PROBE_TTL_MS` in providers.rs |
| 270 | `START_WAIT_MS` | top level | `START_WAIT_MS` in threads.rs |
| 272 | `DETECT_FOCUS_MS` | top level | `DETECT_FOCUS_MS` in list.rs, where the window coming to the front is handled |
| 274 | `DETECT_PICKER_MS` | top level | `DETECT_PICKER_MS` in providers.rs |
| 276 | `STREAMED` | top level | `is_streamed` in stream_scheduler.rs in klein-model |
| 278 | `MAX_STREAMED` | top level | `MAX_STREAMED` in app.rs |
| 279 | `NO_FOLDERS` | top level | not needed: an empty constant that kept a memo from drawing again |
| 280 | `NO_CONTEXT_ITEMS` | top level | not needed: an empty constant that kept a memo from drawing again |
| 281 | `NO_HIDDEN_MODELS` | top level | not needed: an empty constant that kept a memo from drawing again |
| 298 | `terminalKey` | top level | `shell_of` in terminal.rs |
| 304 | `BUILTINS` | top level | `BUILTINS` in klein-model; what of it a draft has is decided by `offered` in commands.rs |
| 321 | `DRAFT_BUILTINS` | top level | `BUILTINS` in klein-model; what of it a draft has is decided by `offered` in commands.rs |
| 326 | `turnId` | top level | `new_id` in lib.rs |
| 331 | `withoutError` | top level | written out where it is used, in `start_session` in sessions.rs |
| 336 | `describeError` | top level | not needed: a `WireError` already carries the words |
| 341 | `latestLocalProject` | top level | `latest_local_project` in klein-model |
| 348 | `menuTarget` | top level | the surface's: where a menu opens comes in `TabMenu` and `ProjectMenu` |
| 355 | `PANE_CRASH_ACTIVE` | top level | the window's: the words of its crash notices, which have no state here |
| 360 | `PANE_CRASH_INACTIVE` | top level | the window's: the words of its crash notices, which have no state here |
| 365 | `SIDE_PANEL_CRASH` | top level | the window's: the words of its crash notices, which have no state here |

### State, refs and what is read off them

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 371 | `App` | top level | `App` in app.rs; its effects are in `follow` in boot.rs and its listeners in `listen` in events.rs |
| 372 | `homeDir` | state | signal `home_dir` |
| 373 | `defaultEditor` | state | signal `default_editor` |
| 374 | `editors` | state | signal `editors` |
| 375 | `projects` | state | signal `projects` |
| 377 | `removedProjects` | state | signal `removed_projects` |
| 378 | `chats` | state | signal `chats` |
| 379 | `connections` | state | signal `connections` |
| 380 | `tabs` | state | signal `tabs` |
| 381 | `activeTabId` | state | signal `active_tab_id` |
| 382 | `collapsed` | state | signal `collapsed` |
| 384 | `openThreads` | state | signal `open_threads` |
| 385 | `providers` | state | signal `providers` |
| 386 | `draftModels` | state | signal `draft_models` |
| 388 | `draftModelErrors` | state | signal `draft_model_errors` |
| 390 | `probeNonce` | state | signal `probe_nonce` |
| 392 | `signInDismissed` | state | signal `sign_in_dismissed` |
| 394 | `probing` | state | signal `probing` |
| 395 | `paletteOpen` | state | signal `palette_open` |
| 397 | `workspaceScope` | state | signal `workspace_scope` |
| 398 | `workspaceScopeRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 401 | `remoteWorkspaces` | state | signal `remote_workspaces` |
| 403 | `remoteChatMap` | state | signal `remote_chat_map` |
| 405 | `lastTabByScopeRef` | ref | `last_tab_by_scope` in app.rs |
| 407 | `browsing` | state | signal `browsing` |
| 409 | `serverFolders` | state | signal `server_folders` |
| 410 | `mobileOpen` | state | signal `mobile_open` |
| 411 | `mobileStatus` | state | signal `mobile_status` |
| 412 | `nightly` | state | signal `nightly` |
| 413 | `update` | state | signal `update` |
| 415 | `storeError` | state | signal `store_error` |
| 419 | `launchError` | state | signal `launch_note` |
| 420 | `chatsHidden` | state | signal `chats_hidden` |
| 422 | `sidebarWidth` | state | signal `sidebar_width` |
| 423 | `sidePanelWidth` | state | signal `side_panel_width` |
| 425 | `documentPanelWidth` | state | signal `document_panel_width` |
| 427 | `chatFilter` | state | signal `chat_filter` |
| 429 | `savedProjectOrder` | state | signal `saved_project_order` |
| 431 | `settled` | state | signal `settled` |
| 434 | `narrow` | value | `crowded` in panel.rs, from `NARROW` and signal `window_width` |
| 436 | `sheetPanel` | value | `panel_place` in panel.rs, from `SHEET` and signal `window_width` |
| 437 | `windowWidth` | value | signal `window_width` |
| 439 | `compact` | value | `compact` in panel.rs |
| 440 | `sidebarOpen` | state | signal `sidebar_open` |
| 441 | `tabMenu` | state | signal `tab_menu` |
| 442 | `projectMenu` | state | signal `project_menu` |
| 445 | `dialog` | state | signal `rename` |
| 446 | `settings` | state | signal `settings` |
| 447 | `themes` | state | signal `themes` |
| 448 | `pets` | state | signal `pets` |
| 449 | `hatchOpen` | state | signal `hatch_open` |
| 450 | `prefersDark` | value | signal `prefers_dark` |
| 452 | `booted` | state | signal `booted` |
| 453 | `bootError` | state | signal `boot_error` |
| 454 | `bootAttempt` | state | not needed: `boot` in boot.rs is called again by the button |
| 455 | `defaultTerminal` | state | signal `default_terminal` |
| 456 | `settingsOpen` | state | signal `settings_open` |
| 459 | `settingsTarget` | state | signal `settings_target` |
| 460 | `settingsSection` | value | signal `settings_target` |
| 461 | `machineRequest` | ref | `next_nonce` in app.rs |
| 462 | `settingsError` | state | signal `settings_error` |
| 463 | `backgroundsOpen` | state | signal `backgrounds_open` |
| 465 | `presetDialog` | state | signal `preset_dialog` |
| 467 | `projectSettingsId` | state | signal `project_settings` |
| 469 | `settingsNotice` | state | signal `settings_notice` |
| 471 | `worktreesOpen` | state | signal `worktrees_open` |
| 473 | `importing` | state | signal `importing` |
| 475 | `onboarding` | state | signal `onboarding` |
| 477 | `panels` | value | `panels` in app.rs |
| 478 | `updatePanel` | value | `panel_action` in panel.rs |
| 479 | `activePanel` | value | signal `active_panel` |
| 480 | `sidePanel` | value | signal `active_panel` |
| 481 | `panelInline` | value | `panel_place` in panel.rs |
| 482 | `crowded` | value | `crowded` in panel.rs |
| 483 | `chatsShown` | value | `chats_shown` in panel.rs |
| 484 |  | effect | effect in `follow` in boot.rs that sets `sidebar_open`, by `compact`, the tab in front and the kind of its panel |
| 487 | `panelAction` | callback | `panel_action` in panel.rs |
| 495 | `setSidePanel` | callback | `show_panel` and `close_panel` in panel.rs |
| 508 | `prunePanels` | value | `prune_panels` in panel.rs |
| 510 | `derivedTabsRef` | ref | `derived` in app.rs, kept in step by `publish_tabs` in app.rs |
| 511 | `derivedTabs` | value | `publish_tabs` in app.rs, which sets signals `sidebar_tabs`, `approvals`, `any_awaiting` and the rest |
| 513 | `tabIdsKey` | value | signal `tab_ids` |
| 515 |  | effect | effect in `follow` in boot.rs that calls `prune_panels` in panel.rs |
| 518 | `sideRefresh` | state | signal `side_refresh` |
| 520 | `checklists` | state | signal `checklists` |
| 521 | `checklistsRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 524 | `runSeed` | state | signal `run_seed` |
| 526 | `git` | state | signal `git` |
| 527 | `gitRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 529 | `confirm` | state | signal `confirm` |
| 540 | `tabsRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 542 | `chatsRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 544 | `projectsRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 546 | `removedRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 549 | `draftTexts` | ref | `draft_texts` in app.rs, which has the text of every tab, a chat's as well |
| 551 | `restoredStashes` | ref | `stashes` in app.rs |
| 553 | `savedDrafts` | ref | `saved_drafts` in app.rs |
| 554 | `draftsReady` | ref | `drafts_ready` in app.rs |
| 555 | `activeRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 557 | `collapsedRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 559 | `openThreadsRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 561 | `settingsRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 568 | `settingsFlusher` | state | `flusher` in app.rs |
| 579 |  | effect | `settings_changed` in saving.rs |
| 587 | `computer` | state | signal `computer` |
| 589 | `remote` | state | signal `remote` |
| 590 | `computerRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 593 | `computerStalled` | state | signal `computer_stalled` |
| 595 | `computerAccent` | state | signal `computer_accent` |
| 601 | `computerPrompts` | ref | `computer_prompts` in app.rs |
| 603 | `reconnecting` | state | signal `reconnecting` |
| 605 | `timelineSaves` | state | `saves` in app.rs, a `TimelineSaves` in klein-model; its timer is `saves_due` in saving.rs |
| 613 | `savedLayout` | ref | `saved_layout` in app.rs |
| 614 | `flushSessions` | ref | `flush_sessions` in events.rs |
| 615 | `flushSession` | ref | `flush_session` in events.rs |
| 616 | `reconnectChats` | ref | `reconnect_chats` in app.rs |
| 618 | `archiveKeepsWorking` | ref | `archive_keeps_working` in app.rs |
| 619 | `buffered` | ref | `buffered` in app.rs |
| 621 | `closed` | state | signal `closed` |
| 622 | `closedRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 624 | `paneSnapshots` | ref | not needed: the text is in `draft_texts` and the rest in the tab, so `pane_snapshot` in tabs.rs reads a chat drawn or not. Only the place in the thread is asked for, by `scrolls` in app.rs |
| 626 | `mountedTabs` | ref | signal `mounted`, with `mount` in tabs.rs and `panes_mounted` in shown.rs |
| 628 | `removals` | ref | `removals` in app.rs |
| 629 | `detected` | ref | `detected` in app.rs |
| 631 | `detectedAt` | ref | `detected_at` in app.rs |
| 632 | `detectRun` | ref | `detect_run` in app.rs |
| 633 | `providersRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 635 | `connectionsRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 638 | `probedAt` | ref | `probed_at` in app.rs |
| 640 | `wakeTimer` | ref | the timer "wake" in `activate` in sessions.rs, through `later` in app.rs |
| 642 | `fixture` | ref | `fixture` in app.rs |
| 644 | `remoteConnections` | memo | `remote_connections_followed` in remote.rs |
| 648 | `activeScopeConnection` | memo | `remote_scope` in remote.rs |
| 655 | `isRemoteWorkspace` | value | `remote_scope` in remote.rs |
| 656 | `remoteView` | memo | signal `remote_view` |
| 673 | `rawActiveTab` | value | signal `active_tab`, set by `publish_active` in tabs.rs |
| 674 | `activeTab` | value | signal `active_tab`, set by `publish_active` in tabs.rs |
| 675 | `scopedProjects` | value | `scoped_projects` in remote.rs |
| 676 | `scopedChats` | value | `scoped_chats` in remote.rs |
| 683 | `activeTabRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 685 | `remoteViewRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 687 | `tabCount` | value | not needed: read off signals `tab_ids` and `active_tab`; an effect here only runs for what it reads |
| 688 | `activeTabChatId` | value | not needed: read off signals `tab_ids` and `active_tab`; an effect here only runs for what it reads |
| 689 | `activeTabProjectId` | value | not needed: read off signals `tab_ids` and `active_tab`; an effect here only runs for what it reads |
| 690 | `activeTabConnectionId` | value | not needed: read off signals `tab_ids` and `active_tab`; an effect here only runs for what it reads |
| 691 | `remoteSessionByTabId` | value | `session_by_tab` and `session_by_chat` in remote_view.rs |
| 692 | `remoteSessionByChatId` | value | `session_by_tab` and `session_by_chat` in remote_view.rs |
| 693 | `remotePathByProjectId` | value | read off the projects of `RemoteView` in remote_view.rs |
| 694 | `activeProject` | value | `active_project` in panel.rs |
| 695 | `activeConnection` | value | found by the tab's connection id in signal `connections`, as `connection_label` in panel.rs does |

### Changing tabs, booting and events

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 698 | `commitTabs` | callback | `commit_tabs` in tabs.rs |
| 706 | `foldTabEvents` | callback | `fold` in events.rs |
| 715 |  | effect | `regroup` in tabs.rs, called by an effect in `follow` in boot.rs when the projects change |
| 721 | `pinnedProjectIds` | callback | `pinned_projects` in tabs.rs |
| 727 | `commitClosed` | callback | `commit_closed` in tabs.rs |
| 732 | `registerPane` | callback | `register_scroll` in tabs.rs. What a chat came back with goes into its composer in `take_reopened` in tabs.rs |
| 737 | `updateTab` | callback | `update_tab` in tabs.rs |
| 745 | `amendTab` | callback | `amend_tab` in tabs.rs |
| 751 | `setupRuns` | ref | `setup_runs` in app.rs |
| 753 | `endedRuns` | ref | `ended_runs` in app.rs |
| 755 | `settleSetupRun` | callback | `settle_setup_run` in events.rs |
| 766 | `projectSettingsFromChat` | callback | `open_project_settings_for` in projects.rs |
| 772 | `watchSetup` | callback | `watch_setup` in events.rs |
| 788 | `runSetupFromNotice` | callback | `run_command` in panel.rs, with the run watched by `watch_setup` in events.rs |
| 804 |  | effect | `run_output` and `settle_setup_run` in events.rs; `on_run_output` in panel.rs for a pane that prints it |
| 827 |  | effect | `answer_secrets` in projects.rs |
| 847 | `refreshChats` | callback | `refresh_chats` in chats.rs |
| 854 | `saveTimeline` | callback | `save_timeline` in saving.rs |
| 860 | `showKept` | callback | `restore` in boot.rs |
| 873 |  | effect | `boot` and `restore` in boot.rs, where `readable` passes over what a saved layout has otherwise; `open_demo` in demo.rs for the fixture. Its pet (`pet` in the address, from the service's pets) is not there: the demo has no service to read it |
| 1058 |  | effect | `take_events`, `buffer` and `fold` in events.rs, on `StreamScheduler` in klein-model |
| 1128 | `petEnvRef` | ref | `pet_icon` in app.rs, given by `draw_pet_icons` in pets.rs |
| 1130 | `notifyWithPet` | value | `notify_with_pet` in events.rs |
| 1139 | `summarizeLong` | value | `summarize_long` in events.rs |
| 1158 | `notifyFor` | value | `notify_for` in events.rs |
| 1202 |  | effect | `turn_changes` in events.rs |
| 1216 |  | effect | `connection_changed` in events.rs, which does both in the order the two listeners ran |
| 1226 |  | effect | listener in `listen` in events.rs that sets `projects`, `removed_projects` and `chats` |
| 1232 |  | effect | listener in `listen` in events.rs that sets `update` |
| 1233 |  | effect | listener in `listen` in events.rs that sets `update_status` and clears `update` on an error |
| 1234 |  | effect | listener in `listen` in events.rs that sets `update_status` and clears `update` on an error |
| 1237 |  | effect | listener in `listen` in events.rs that sets `store_error` |
| 1239 |  | effect | listener in `listen` in events.rs that calls `change_chat` and `rename_thread_card` |
| 1255 |  | effect | effect in `follow` in boot.rs, the timer "launch note" |
| 1262 | `reportLaunch` | callback | `report_launch` in words.rs |
| 1267 |  | effect | `session_lost` and `session_restored` in events.rs |

### Providers, models and opening chats

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 1325 | `refreshProviders` | callback | `refresh_providers` in providers.rs |
| 1353 | `ensureProviders` | callback | `ensure_providers` in providers.rs |
| 1361 | `recheckProviders` | callback | `recheck_providers` in providers.rs |
| 1368 |  | effect | `window_focus` in list.rs |
| 1379 |  | effect | `connection_changed` in events.rs, which does both in the order the two listeners ran |
| 1390 |  | effect | effects in `follow` in boot.rs that call `ensure_providers` |
| 1395 |  | effect | effects in `follow` in boot.rs that call `ensure_providers` |
| 1400 |  | effect | listener in `listen` in events.rs that sets `agent_setup` and calls `refresh_providers` |
| 1411 | `loadModels` | callback | `load_models` in providers.rs |
| 1426 | `retryModels` | callback | `retry_models` in providers.rs |
| 1441 | `release` | ref | `release` in sending.rs |
| 1443 | `start` | callback | `start_session` in sessions.rs |
| 1599 | `expandGroup` | callback | `expand_group` in sessions.rs |
| 1609 | `expandThread` | callback | `select` in sessions.rs |
| 1621 | `select` | callback | `select` in sessions.rs |
| 1634 | `forgetArchived` | callback | `forget_archived` in chats.rs |
| 1648 |  | effect | `agent_idle` in events.rs |
| 1683 | `activate` | callback | `activate` in sessions.rs |
| 1715 | `toggleCollapse` | callback | `toggle_collapse` in sessions.rs |
| 1733 | `toggleSubthreads` | callback | `toggle_subthreads` in sessions.rs |
| 1742 |  | effect | `resume_restored` in boot.rs |
| 1754 | `wokeInitial` | ref | `woke_initial` in app.rs |
| 1755 |  | effect | effect in `follow` in boot.rs, once, by `woke_initial` |
| 1761 | `newTab` | callback | `new_tab` in sessions.rs |
| 1814 | `setLiveModel` | callback | `set_live_model` in sessions.rs |
| 1832 | `changeAccount` | callback | `change_account` in sessions.rs |
| 1848 |  | effect | `accounts_changed` in events.rs |
| 1854 | `chooseProvider` | callback | `choose_provider` in sessions.rs |

### Closing, reopening and archiving

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 1874 | `removeTabs` | callback | `remove_tabs` in closing.rs |
| 1959 | `closeTab` | callback | `close_tab` in closing.rs |
| 1983 | `restart` | callback | `restart` in sessions.rs |
| 2002 | `openChat` | callback | `open_chat` in sessions.rs |
| 2042 |  | effect | `thread_options` in shown.rs |
| 2067 | `reopenOne` | callback | `reopen_one` in closing.rs |
| 2174 | `reopenQueue` | ref | `reopening` in app.rs |
| 2175 | `reopenClosed` | callback | `reopen_closed` in closing.rs |
| 2181 | `closePage` | callback | `close_page` in closing.rs |
| 2191 | `renameChat` | callback | `rename_chat` in chats.rs |
| 2202 | `markArchived` | callback | `mark_archived` in chats.rs |
| 2225 | `listChat` | callback | `list_chat` in chats.rs |
| 2237 | `archiveChat` | callback | `archive_chat` in chats.rs |
| 2252 |  | effect | effect in `follow` in boot.rs that calls `archive_chat` |
| 2258 | `bringBackProject` | callback | `bring_back_project` in closing.rs |
| 2265 |  | effect | `forget_listed_removals` in closing.rs |
| 2277 | `bringBackLast` | callback | `bring_back_last` in closing.rs |
| 2288 | `restoreChats` | callback | `restore_chats` in chats.rs |
| 2296 | `deleteChats` | callback | `delete_chats` in chats.rs |
| 2345 |  | effect | `chat_changed` in events.rs |
| 2408 | `pinChat` | callback | `pin_chat` in chats.rs |
| 2417 | `togglePinTab` | callback | `toggle_pin_tab` in chats.rs |
| 2433 | `promoteTab` | callback | `promote_tab` in chats.rs |
| 2459 | `togglePinProject` | callback | `toggle_pin_project` in chats.rs |

### Sending, the queue and restoring

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 2482 | `addNotice` | callback | `add_notice` in words.rs |
| 2502 | `steerInto` | callback | `steer_into` in sending.rs |
| 2517 | `sendPrompt` | callback | `send_prompt` in sending.rs |
| 2616 | `send` | callback | `send` in sending.rs |
| 2653 | `releasing` | ref | `releasing` in app.rs |
| 2672 | `draftProvider` | callback | `draft_provider` in providers.rs |
| 2677 | `draftModel` | callback | `draft_model` in providers.rs |
| 2689 | `activeDraftProvider` | value | `draft_provider` in providers.rs |
| 2690 |  | effect | `probe_wanted` and `probe` in providers.rs, from an effect in `follow` in boot.rs |
| 2752 | `activeDraftModel` | value | `draft_model` in providers.rs |
| 2755 |  | effect | `warm_request` in providers.rs, from an effect in `follow` in boot.rs; the timer "warm" |
| 2784 | `draftRequest` | callback | `draft_request` in providers.rs |
| 2811 | `sendFromDraft` | callback | `send_from_draft` in sending.rs |
| 3016 | `cancelQueued` | callback | `cancel_queued` in queue.rs |
| 3034 |  | effect | `prefill` in queue.rs |
| 3046 | `clearPrefill` | callback | `clear_prefill` in queue.rs |
| 3057 | `clearFound` | callback | `clear_found` in queue.rs |
| 3068 | `retryLast` | callback | `retry_last` in sending.rs |
| 3110 | `respondPermission` | callback | `respond_permission` in queue.rs |
| 3179 | `changeMode` | callback | `change_mode` in queue.rs |
| 3207 | `changeModel` | callback | `change_model` in queue.rs |
| 3223 | `changeEffort` | callback | `change_effort` in queue.rs |
| 3235 | `changeFastMode` | callback | `change_fast_mode` in queue.rs |
| 3251 | `report` | callback | `report` in words.rs |
| 3256 | `interrupt` | callback | `interrupt` in sending.rs |
| 3273 | `steerQueued` | callback | `steer_queued` in queue.rs |
| 3282 | `takeBackQueued` | callback | `take_back_queued` in queue.rs |
| 3316 | `holdQueued` | callback | `hold_queued` in queue.rs |
| 3335 | `editQueued` | callback | `edit_queued` in queue.rs |
| 3361 | `queuedEditMissed` | callback | `queued_edit_missed` in queue.rs |
| 3372 | `targetOf` | callback | `target_of` in words.rs |
| 3384 | `documents` | value | `set_document` and the rest of documents.rs |
| 3393 | show, given to the document host | callback | `show_panel` in panel.rs |
| 3398 | `openFile` | callback | `open_file` in panel.rs |
|  | `remoteFile` | state | signal `remote_file`, cleared by the panel that opened it |
| 3416 | `openReview` | callback | `open_review` in panel.rs |
| 3426 | `markRestored` | callback | `mark_restored` in restore.rs |
| 3454 | `confirmRestore` | callback | `confirm_restore` in restore.rs |
| 3520 | `restoreTurn` | callback | `restore_turn` in restore.rs |
| 3550 | `setReplySummary` | callback | `set_reply_summary` in queue.rs |
| 3563 | `undoRestore` | callback | `undo_restore` in restore.rs |
| 3626 | `openForkedChat` | callback | `open_forked` in restore.rs |
| 3684 | `fork` | callback | `fork` and `fork_with` in restore.rs |
| 3727 | `editMessage` | callback | `edit_message` in restore.rs |
| 3739 | `retry` | callback | `retry` in restore.rs |

### Commands, projects and other computers

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 3753 | `runBuiltin` | callback | `run_builtin` in commands.rs |
| 3931 | `pickProject` | callback | `pick_project` in projects.rs |
| 3944 | `movingChatsRef` | ref | `moving_chats` in app.rs |
| 3951 | `moveThreadToProject` | callback | `move_to_project` in projects.rs |
| 4098 | `adoptProject` | callback | `adopt_project` in projects.rs |
| 4111 | `addProject` | callback | `add_project` in projects.rs |
| 4122 | `addServerFolder` | callback | `add_server_folder` in projects.rs |
| 4131 | `activeConnectionId` | value | `server_followed` in remote.rs |
| 4132 | `activeConnectionStatus` | value | `server_followed` in remote.rs |
| 4133 |  | effect | `refresh_server_folders` in remote.rs, from an effect in `follow` in boot.rs |
| 4149 | `listFolders` | callback | `list_folders` in remote.rs |
| 4153 | `makeFolder` | callback | `make_folder` in remote.rs |
| 4157 | `loadRemoteWorkspace` | callback | `load_remote_workspace` in remote.rs |
| 4171 |  | effect | `remote_workspace_update` in remote.rs |
| 4192 |  | effect | `remote_scope` in remote.rs and `refresh_remote_workspaces` in remote.rs |
| 4199 | `scopeConnectionStatus` | value | `refresh_remote_workspaces` in remote.rs |
| 4200 |  | effect | `refresh_remote_workspaces` in remote.rs |
| 4205 | `switchWorkspace` | callback | `switch_workspace` in remote.rs |
| 4250 | `firstRemotePath` | value | `bind_remote_draft` in remote.rs, from an effect in `follow` in boot.rs |
| 4251 |  | effect | `bind_remote_draft` in remote.rs, from an effect in `follow` in boot.rs |
| 4283 | `openRemoteSession` | callback | `open_remote_session` in remote.rs |
| 4301 | `startRemoteChat` | callback | `start_remote_chat` in remote.rs |
| 4324 | `handleScopedActivate` | callback | `scoped_activate` in remote.rs |
| 4337 | `handleScopedClose` | callback | `scoped_close` in remote.rs |
| 4346 | `recentProjectIds` | callback | `recent_project_ids` in remote.rs |
| 4355 | `newChatTargets` | callback | `new_chat_targets` in remote.rs |
| 4363 | `handleScopedNewTab` | callback | `scoped_new_tab` in remote.rs |
| 4380 | `handleScopedResume` | callback | `scoped_resume` in remote.rs |
| 4393 | `handleScopedPickProject` | callback | `scoped_pick_project` in remote.rs |
| 4411 | `newChatOrStep` | callback | `new_chat_or_step` in remote.rs |
| 4433 | `newChatRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 4436 | `chooseFolder` | callback | `choose_folder` in remote.rs |
| 4454 | `pickConnection` | callback | `pick_connection` in remote.rs |
| 4529 | `addServer` | callback | `add_server` in remote.rs |
| 4534 | `pairServerWithCode` | callback | `pair_with_code` in remote.rs |
| 4542 | `updateServer` | callback | `update_server` in remote.rs |
| 4547 | `chatsOn` | callback | `chats_on` in remote.rs |
| 4552 | `removeServer` | callback | `remove_server` in remote.rs |
| 4580 | `reconnectServer` | callback | `reconnect_server` in remote.rs |
| 4594 | `stopMobile` | callback | `stop_mobile` in commands.rs |
| 4599 | `revokeMobile` | callback | `revoke_mobile` in commands.rs |

### Saving, git, runs and services

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 4614 | `prevProjectOrderRef` | ref | not needed: `own_project_order` in projects.rs returns the kept order, and `set` ignores an equal one |
| 4615 | `projectOrder` | memo | `project_order` in projects.rs |
| 4623 | `layout` | memo | `layout` in saving.rs |
| 4638 | `layoutRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 4641 |  | effect | `settled` is set at the end of `restore` in boot.rs, one turn later |
| 4647 | `chatReading` | value | `chat_reading` in shown.rs |
| 4648 |  | effect | effect in `follow` in boot.rs that calls `first_chat_shown` |
| 4652 | `saveLayout` | callback | `save_layout` in saving.rs |
| 4659 |  | effect | `layout_followed` and `save_layout_soon` in saving.rs |
| 4664 |  | effect | `tabs_saved_later` in saving.rs |
| 4665 |  | effect | `save_held` in saving.rs, called by `window_visible` in list.rs |
| 4675 | `saveDrafts` | callback | `save_drafts` in saving.rs |
| 4702 | `removeProject` | callback | `remove_project` in projects.rs |
| 4745 |  | effect | `follow_drafts` in saving.rs |
| 4752 |  | effect | `answer_snapshot` in saving.rs |
| 4767 |  | effect | `answer_flush` and `flush` in saving.rs; the service asks for it before it closes or reloads the window |
| 4781 | `builtTarget` | value | `active_target` in panel.rs |
| 4782 | `activeTargetKey` | value | not needed: a target is compared by value |
| 4785 | `activeTarget` | memo | `active_target` in panel.rs |
| 4787 | `activeTargetRef` | ref | not needed: signal of the same name, read with `peek`, is never behind |
| 4791 | `gitKey` | value | `git_key` in panel.rs |
| 4794 | `gitInfo` | value | `git_info` in panel.rs |
| 4797 | `terminals` | state | `shells` in app.rs |
| 4798 | `sessionKey` | value | `shell_of` in terminal.rs |
| 4799 | `terminalCache` | memo | `shells` in app.rs |
| 4800 |  | effect | `prune_terminals` in terminal.rs, from an effect in `follow` in boot.rs |
| 4814 |  | effect | none: the window hears nothing of its end, and the service ends a shell nobody read from for 45 s |
| 4825 | `runActive` | value | signal `run_active`, kept by `check_run` in panel.rs |
| 4827 | `elsewhereId` | value | `elsewhere` in panel.rs |
| 4828 | `elsewhereOn` | value | `elsewhere` in panel.rs |
| 4829 | `elsewhereLabel` | value | `elsewhere` in panel.rs |
| 4830 | `elsewhere` | memo | `elsewhere` in panel.rs |
| 4834 | `runningProjects` | value | signal `running_projects`, kept by `check_running_projects` in panel.rs |
| 4836 | `noFolder` | value | `no_folder` in panel.rs |
| 4838 | `activeFolder` | value | `active_folder` in panel.rs |
| 4839 | `openInEditorLabel` | value | `open_in_editor_label` in panel.rs |
| 4840 |  | effect | `read_git` in panel.rs, from an effect in `follow` in boot.rs |
| 4868 |  | effect | `open_settings` in commands.rs, called by whoever sent the event |
| 4877 |  | effect | `open_accounts` in commands.rs |
| 4887 |  | effect | `show_welcome` in commands.rs |
| 4893 |  | effect | `focus_from_notification` in commands.rs |
| 4895 |  | effect | `show_machines` in commands.rs |
| 4904 |  | effect | listener in `listen` in events.rs that sets `remote` |
| 4908 |  | effect | `computer_event` in panel.rs |
| 4972 | site events | effect | `site_event` in events.rs |
| 4974 | `respondComputer` | callback | `respond_computer` in panel.rs |
| 4982 | `controlComputer` | callback | `take_over_computer` and `pop_out_from_card` in panel.rs |
| 4996 | `activeComputer` | value | `active_computer` in panel.rs |
| 4997 | `activeDesktop` | value | `computer_followed` in panel.rs |
| 4998 | `computerPaneOpen` | value | `computer_followed` in panel.rs |
| 4999 | `pageVisible` | state | signal `visible`, set by `window_visible` in list.rs. Hayai does not say when a window is minimized or hidden, so nothing sets it to false |
| 5000 |  | effect | signal `visible`, set by `window_visible` in list.rs |
| 5005 |  | effect | `watch_computer` in panel.rs, from an effect in `follow` in boot.rs |
| 5015 |  | effect | listener in `listen` in events.rs that sets `themes` |
| 5016 |  | effect | listener in `listen` in events.rs that sets `pets` |
| 5018 | `theme` | value | the window's: it applies the theme with `apply_theme` in klein-look, from signals `settings`, `themes` and `prefers_dark` |
| 5020 |  | effect | the window's: it applies the theme with `apply_theme` in klein-look, from signals `settings`, `themes` and `prefers_dark` |
| 5026 | `desktopAccent` | value | `desktop_accent` in shown.rs |
| 5027 |  | effect | the window's, from `desktop_accent` in shown.rs |
| 5033 | `computerChats` | memo | `computer_chats` in panel.rs |
| 5042 |  | effect | `opened_projects` in projects.rs |
| 5068 |  | effect | `open_linked_chat` in projects.rs |

### Threads, settings, menus and keys

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 5107 | `runThreadRequest` | callback | `thread_request` in threads.rs |
| 5201 |  | effect | `thread_report` in threads.rs |
| 5210 |  | effect | `thread_request` in threads.rs |
| 5222 | `appName` | value | `title` in saving.rs |
| 5223 | `baseTitle` | value | `title` in saving.rs |
| 5224 | `title` | value | `title` in saving.rs |
| 5225 |  | effect | the window's: it puts `title` in saving.rs on its frame |
| 5230 | `approvals` | value | signal `approvals` |
| 5231 | `approvalsKey` | value | not needed: signal `approvals` is compared by value |
| 5232 |  | effect | effect in `follow` in boot.rs that calls `pending_approvals` |
| 5236 | `saveSettings` | callback | not needed: nothing in the page calls it, and the backgrounds go through `change_backdrop` |
| 5251 | `settingsSave` | ref | the timer "settings" in `set_setting` in saving.rs, with `SETTINGS_MS` |
| 5252 | `flushSettings` | value | `flush_settings` in saving.rs |
| 5253 | `patchSettings` | callback | `patch_settings` in saving.rs |
| 5281 | `closeSettings` | callback | `close_settings` in saving.rs |
| 5285 | `finishOnboarding` | value | `finish_onboarding` in saving.rs |
| 5302 | `backdropSave` | ref | the timer in `change_backdrop` in saving.rs, with `BACKDROP_MS` |
| 5303 | `changeBackdrop` | callback | `change_backdrop` in saving.rs |
| 5322 | `shownTabs` | callback | `shown_tabs` in commands.rs |
| 5329 | `openTabs` | callback | `step_chats` in commands.rs; the walk itself is `walk` in app.rs |
| 5333 | activeId, given to the walk | callback | `step_chats` in commands.rs, which wakes a chat as `activate` in sessions.rs does once the walk ends |
| 5336 | activate, given to the walk | callback | `step_chats` in commands.rs, which wakes a chat as `activate` in sessions.rs does once the walk ends |
| 5341 |  | effect | `opened` and `stamp_opened` in list.rs, from an effect in `follow` in boot.rs |
| 5359 | `lastJump` | ref | `walk` in app.rs |
| 5360 |  | effect | `walk` in app.rs |
| 5363 | `nextNeedingYou` | callback | `next_needing_you` in commands.rs |
| 5384 | `leaveSent` | callback | `leave_sent` in commands.rs |
| 5389 | `openPalette` | callback | `open_palette` in commands.rs |
| 5396 | `toggleSidebar` | callback | `toggle_sidebar` in panel.rs |
| 5412 |  | effect | `menu_command` and `do_menu_command` in commands.rs |
| 5492 |  | effect | listener in `listen` in events.rs that changes `checklists` |
| 5508 |  | effect | `tab_key` in commands.rs |
| 5534 | `chatAction` | callback | `chat_action` in commands.rs |
| 5555 | `searchChatText` | callback | `search_chat_text` in commands.rs |
| 5569 | `paletteActions` | memo | `palette_actions` in commands.rs |

### For the surfaces

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 6059 | `forkAfter` | callback | `fork_chat` in restore.rs |
| 6064 | `returned` | value | signal `returned`, set by `show_return` in list.rs |
| 6065 | `dismissedReturn` | state | signal `dismissed_return` |
| 6066 |  | effect | `note_visits` in list.rs, from an effect in `follow` in boot.rs |
| 6070 | `answering` | value | effect in `follow` in boot.rs that calls `dismiss_return` |
| 6071 |  | effect | effect in `follow` in boot.rs that calls `dismiss_return` |
| 6074 | `watching` | value | signal `watched` |
| 6075 | `returnDismissed` | value | `return_line` in list.rs |
| 6077 | `dismissReturn` | callback | `dismiss_return` in list.rs |
| 6079 | `reviewFromChat` | callback | `open_review` in panel.rs |
| 6080 | `runFromChat` | callback | `open_review` in panel.rs |
| 6081 | `openChecklistPanel` | callback | `open_review` in panel.rs |
| 6087 | `activeChecklist` | value | `active_checklist` in panel.rs |
| 6088 | `activeChecklistProgress` | memo | the surface's: counted from `active_checklist` in panel.rs when it is drawn |
| 6101 | `toggleChecklistStep` | callback | `toggle_step` in checklists.rs |
| 6105 | `dispatchChecklistPrompt` | callback | `send_checklist_prompt` in checklists.rs, on `dispatch_prompt` in commands.rs, which `/checklist` uses too |
| 6120 | `runChecklistStep` | callback | `run_step` in checklists.rs |
| 6130 | `planChecklistForActive` | callback | `plan_checklist` in checklists.rs |
| 6140 | `continueRemainingChecklist` | callback | `continue_checklist` in checklists.rs |
| 6152 | `handoffChecklistToProvider` | callback | `hand_off_checklist` in checklists.rs |
| 6175 | `checkAgents` | callback | `picker_opened` in providers.rs |
| 6180 | `openActiveFile` | callback | `open_active_file` in panel.rs |
| 6188 | `connectionsById` | memo | `connection_label` in panel.rs |
| 6192 | `projectsById` | memo | read off signal `projects` |
| 6196 | `computerByChatId` | memo | `computer_chats` in panel.rs |
| 6203 | `activeDraft` | value | `status` of signal `active_tab` |
| 6204 | `showBackdrop` | value | `backdrop_active` in presets.rs; the window draws it |
| 6207 | `savedChat` | value | the surface's: the chat `TabMenu` names, looked up in signal `chats` |
| 6208 | `menuTab` | value | the surface's: the tab `TabMenu` names, through `tab_now` in tabs.rs |
| 6209 | `menuTabHasThreads` | value | `has_subthreads` in shown.rs |
| 6212 | `markChatUnread` | callback | `mark_chat_unread` in list.rs |
| 6227 | `menuProject` | value | the surface's: the project `ProjectMenu` names, looked up in signal `projects` |
| 6236 | `threadAttention` | value | signal `thread_attention` |
| 6238 | `projectPetKey` | value | `pet_for` in pets.rs |
| 6239 | `projectPets` | memo | `pet_for` in pets.rs |
| 6243 | `focusPetTab` | callback | `waiting_elsewhere` in pets.rs and `activate` in sessions.rs |
| 6249 | `hatchPet` | callback | `hatch_pet` in pets.rs |
| 6262 | `threadChats` | memo | `open_chat_id` in sessions.rs, and signal `thread_attention` |
| 6283 | `paneWidths` | value | `panes` in panel.rs, on `pane_widths.rs` in klein-model |
| 6286 | `documentTab` | value | `document_in_front` in panel.rs; the surface decides what moves when it changes |
| 6287 | `panelWidth` | value | `panes` in panel.rs |
| 6290 | `wasDocumentTab` | ref | not needed: ui/css/panel.css takes the transition of the panel's width back, so its edge moves at once |
| 6297 | `panes` | value | `panes` in panel.rs |
| 6304 | `petEnvironment` | value | signals `pets`, `settings` and `pet_waiting_tabs`, read by `pet_for` and `waiting_elsewhere` in pets.rs |
| 6316 | `sidebarTabs` | value | signal `sidebar_tabs`, or those of `remote_view` |
| 6318 | `manageConnections` | callback | `open_settings_at` in commands.rs |
| 6319 | `manageMobile` | callback | signal `mobile_open` |
| 6320 | `chatActions` | memo | not needed: a surface calls the actions of `App` itself |
| 6340 | `handleScopedAddProject` | callback | `scoped_add_project` in remote.rs |
| 6350 | `handleSidePanelClose` | callback | `close_panel` in panel.rs |
| 6351 | `handleSidePanelRunCommand` | callback | `run_in_panel` in panel.rs |
| 6358 | `handleSidePanelRunSeedUsed` | callback | `run_seed_used` in panel.rs |
| 6359 | `handleSidePanelStatus` | callback | `git_was_read` in panel.rs |
| 6363 | `handleDocumentOpenExternally` | callback | `open_document_externally` in panel.rs |
| 6371 | `handleComputerWatchWorkspace` | callback | the surface's: the computer pane changes the setting with `set_setting` |
| 6375 | `gitChangeCount` | memo | `panel_status` in panel.rs |
| 6379 | `sidePanelStatus` | memo | `panel_status` in panel.rs |
| 6388 | `sidePanelStoredWidth` | value | `resize_panel` in panel.rs |
| 6389 | `sidePanelWidthSetter` | value | `resize_panel` in panel.rs |
| 6390 | `handleSidePanelResetWidth` | callback | `resize_panel` in panel.rs |
| 6391 | `sidePanelResizer` | memo | the surface's: the handle itself, on `resize_panel` in panel.rs |
| 6405 | `activeTabIsLocal` | value | `connection_id` of signal `active_tab` |
| 6406 | `sidePanelDocument` | memo | `document` in documents.rs |
| 6422 | `activeComputerStalled` | value | signal `computer_stalled` |
| 6423 | `sidePanelComputer` | memo | `active_computer` in panel.rs, with signals `computer` and `computer_stalled` |
| 6441 | `activeChecklistProviders` | value | signal `providers` |
| 6442 | `activeChecklistRunning` | value | the surface's: `running` of signal `active_tab`; whether steps can be sent is worked out there too |
| 6443 | `activeTabIdForChecklist` | value | signal `active_tab_id` |
| 6444 | `sidePanelChecklist` | memo | `active_checklist` in panel.rs and the actions of checklists.rs |
| 6532 | `pinnedModels` | memo | `toggle_pinned_model` in saving.rs, on signal `settings` |
| 6553 | `mountedPanes` | value | `panes_mounted` in shown.rs |

### Below the component

| Line | Name | Kind | Where it went |
| --- | --- | --- | --- |
| 7302 | `bind` | top level | `bind_session` in sessions.rs |
| 7373 | `withSetupNotice` | top level | `with_setup_notice` in klein-model |
| 7376 | `notice` | value | `with_setup_notice` in klein-model |
| 7381 | `unsentNotice` | top level | `unsent_notice` in klein-model |
| 7390 | `notice` | top level | `add_notice` in words.rs |
| 7395 | `isPromptOf` | top level | `is_prompt_of` in klein-model |
| 7400 | `withoutUndo` | top level | `without_undo` in klein-model |
| 7407 | `loadFixture` | top level | `open_demo` in demo.rs, on `demo.rs` in klein-model |
| 7417 | `agent` | value | `open_demo` in demo.rs, on `demo.rs` in klein-model |
| 7438 | `hour` | value | `open_demo` in demo.rs, on `demo.rs` in klein-model |
| 7440 | `now` | value | `open_demo` in demo.rs, on `demo.rs` in klein-model |
| 7472 | `base` | value | `open_demo` in demo.rs, on `demo.rs` in klein-model |
| 7488 | `list` | value | `open_demo` in demo.rs, on `demo.rs` in klein-model |
| 7542 | `computerFor` | top level | `computer_for` in klein-model |

### Given to the markup in place

The functions written inside the markup (from line 6553) have these places; the rest of its handlers are entries above.

| Where | What | Where it went |
| --- | --- | --- |
| Start pane | `onDraftChange` | `keep_draft_text` in queue.rs |
| Start pane | `onAddContext`, `onRemoveContext` | `add_draft_context` in queue.rs, `remove_draft_context` in queue.rs |
| Start pane | `onAddServerFolder` | `add_server_folder` in projects.rs |
| Start pane | `onWorktree` | `choose_worktree` in queue.rs |
| Start pane | `onRetryModels` | `retry_probe` in providers.rs |
| Start pane | `onSetUpAccount`, `onShowWelcome` | `show_welcome` in commands.rs |
| Start pane | `onDismissSignIn` | `dismiss_sign_in` in providers.rs |
| Start pane | `onEffortChange`, `onModelChange`, `onAccountChange`, `onPickProvider` | `pick_draft_effort` in queue.rs, `pick_draft_model` in queue.rs, `pick_draft_account` in queue.rs, `pick_draft_provider` in queue.rs |
| Panes | `mountedPanes` and their snapshots | `panes_mounted` in shown.rs, `register_scroll` in tabs.rs |
| Sidebar | `onReset`, `onResize` | `resize_sidebar` in panel.rs |
| Welcome | `onAddProject`, `onInstallCli`, `onFinish` | `add_first_project` in projects.rs, `install_cli` in commands.rs, `finish_onboarding` in saving.rs |
| Import dialog | `onOpen` | `open_imported` in shown.rs |
| Project dialog | `onClose`, `onUpdated` | `close_project_settings` in projects.rs, `update_project` in projects.rs |
| Question | `onConfirm`, `onClose` | `accept_confirm` in words.rs, `dismiss_confirm` in words.rs |
| Palette | `onClose` | `close_palette` in commands.rs |
| Preset dialog | `onSubmit`, `onClose` | `finish_preset` in saving.rs, signal `preset_dialog` |
| Rename dialog | `onSubmit`, `onClose` | `finish_rename` in chats.rs, `dismiss_rename` in chats.rs |
| Launch note | its close button | `dismiss_launch_note` in words.rs |

### What came into it later

| Name | Where it went |
| --- | --- |
| `useWorkflowPick`, `useWorkflowPanel`, `OpenWorkflowContext` | `open_workflow` and `pick_workflow`, and `workflow` of `panel_status` in panel.rs |

## renderer.tsx

| What | Where it went |
| --- | --- |
| `restoreTheme` | the service says with the window's options whether it opens dark, and on which ground |
| `adoptAmbientAnimations` | `ambient.rs` in klein-kit |
| `loadMath` ahead of time | not needed: formulas are part of the program |
| `ErrorBoundary` around the page, a chat and the side panel | none: a panic ends the program, and the service starts the window again as it does for a page that crashed |

## hooks.ts

| Name | Where it went |
| --- | --- |
| `useMinuteClock` | signal `now`, renewed by `follow` in boot.rs |
| `useWindowWidth` | signal `window_width`, set by the window |
| `useDevicePixelRatio` | signal `window_scale`, set by the window |
| `useMediaQuery` | signals `prefers_dark` and `window_width` |
| `modalOpen` | `modal_open` in commands.rs, from signal `modals`, which a dialog counts itself in |
| `focusComposer` | signal `focus_composer`; the composer takes the focus |
| `useDismiss`, `useMenuKeys`, `useModal`, `tabStops`, `menuItems` | the kit's: they hold no state of the app |

## settings.tsx

| What | Where it went |
| --- | --- |
| `onChange`, and saving with its rollback | `patch_settings` in saving.rs and `set_setting` in saving.rs; what isn't saved yet is in `flusher` in app.rs |
| `settingsError` | signal `settings_error` |
| The section in front and who asked for it | signal `settings_target` |
| `textAgents`, `mcpStanding` | signal `providers`, read by `refresh_providers` in providers.rs; the standing is a call in calls.rs |
| Presets | `capture_preset` in presets.rs, `finish_preset` in saving.rs, `refresh_preset` in saving.rs, `delete_preset` in saving.rs |
| `analyticsLink`, `exportChatHistory`, `restoreChatHistory`, `about`, Omarchy, permissions, browser set-up | one call each in calls.rs |
| The search, its matches, the servers being edited, busy buttons and their failures | the surface's: they live as long as the dialog |

## The other files that hold state

| File | Where it went |
| --- | --- |
| stream-scheduler.ts | `StreamScheduler` in klein-model; `stream_due` in events.rs is its timer |
| timeline-saves.ts | `TimelineSaves` in klein-model; `saves_due` in saving.rs is its timer |
| branch-lookups.ts, tab-sidebar.ts | `BranchLookups` in klein-model; `refresh_branches` in list.rs, signals `branches` and `list` |
| document-host.ts | documents.rs |
| dictation.ts | dictation.rs. Opening the microphone is the window's: it gives a `Microphone` in dictation.rs |
| terminal.ts | terminal.rs keeps the shell, its order of packets and its end. What draws the screen is the panel's |
| settings-patch.ts | klein-model, used by saving.rs |
| bodies.ts, tool-images.ts | bodies.rs |
| chat-walk.ts | klein-model, used by commands.rs |
| chat-visits.ts, chat-watch.ts | `note_visits` in list.rs, `watch_chat` in chats.rs, signals `returned` and `watched` |
| panel-surfaces.ts | klein-model, used by panel.rs |
| side-chat.tsx, side-chat-place.ts | side.rs |
| message-stash.tsx | stash.rs |
| ui/list/use-shelves.ts | `change_shelves` in list.rs |
| account-standing.ts, plan-limits.ts, agent-models.ts, usage.tsx | stores.rs |
| sites.tsx | `load_sites` in stores.rs, `site_event` in events.rs |
| machines.tsx | signal `machines`, `load_machines` in stores.rs, and the `machines_…` calls in calls.rs |
| update-status.tsx | signal `update_status` |
| remote-workspace.tsx | remote_view.rs and remote.rs |
| checklist-pane.tsx | checklists.rs |
| pets.tsx | pets.rs |
| presets.tsx | presets.rs |
| fixture.ts | `demo.rs` in klein-model and demo.rs here |
| find-reveal.ts | signal `reveal_request`; finding in a chat is the thread's |
| shortcuts.ts | klein-model; `key_went_down`, `key_went_up` and `pointer_used` in commands.rs set signal `list_numbered`, and the window calls them |
| composer.tsx, chat.tsx, items.tsx, the dialogs and the rest | the surface's: open menus, drafts of fields and the like live as long as what shows them |

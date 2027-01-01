// Written by gen/wire.mjs from ../../../src/shared and src/preload.ts. Change those, then run it again.
//! Each wrapper sends what the real preload.ts sent for the same arguments (fixtures/calls.json).
#![allow(clippy::too_many_lines)]

mod common;
use common::{Case, check_event};
use klein_wire::*;
use serde_json::Value;

fn dispatch(klein: &Klein, case: &Case) {
    match case.method.as_str() {
        "agentSetup.state" => drop(klein.agent_setup_state()),
        "agentSetup.start" => drop(klein.agent_setup_start(&case.arg::<AgentSetupRequest>(0))),
        "agentSetup.stop" => drop(klein.agent_setup_stop()),
        "agentSetup.signedIn" => drop(klein.agent_setup_signed_in(&case.arg::<ProviderId>(0))),
        "agentSetup.forget" => drop(klein.agent_setup_forget()),
        "accounts.list" => drop(klein.accounts_list(&case.arg::<ProviderId>(0))),
        "accounts.standing" => drop(klein.accounts_standing(&case.arg::<ProviderId>(0))),
        "accounts.setSwitching" => {
            drop(klein.accounts_set_switching(&case.arg::<AccountSwitching>(0)))
        }
        "accounts.prefer" => {
            drop(klein.accounts_prefer(&case.arg::<ProviderId>(0), &case.arg::<String>(1)))
        }
        "accounts.signIn" => drop(klein.accounts_sign_in(
            &case.arg::<ProviderId>(0),
            case.arg::<Option<String>>(1).as_deref(),
        )),
        "accounts.signingIn" => drop(klein.accounts_signing_in()),
        "accounts.stop" => drop(klein.accounts_stop()),
        "accounts.add" => drop(klein.accounts_add(&case.arg::<AddProviderAccount>(0))),
        "accounts.change" => drop(klein.accounts_change(
            &case.arg::<ProviderId>(0),
            &case.arg::<String>(1),
            &case.arg::<ProviderAccountChange>(2),
        )),
        "accounts.remove" => {
            drop(klein.accounts_remove(&case.arg::<ProviderId>(0), &case.arg::<String>(1)))
        }
        "bootstrap" => drop(klein.bootstrap()),
        "restart" => drop(klein.restart()),
        "windowReady" => drop(klein.window_ready()),
        "detectProviders" => drop(klein.detect_providers(&case.arg::<String>(0))),
        "probeModels" => drop(klein.probe_models(
            &case.arg::<String>(0),
            &case.arg::<ProviderId>(1),
            &case.arg::<String>(2),
        )),
        "addProject" => drop(klein.add_project()),
        "addRemoteProject" => {
            drop(klein.add_remote_project(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "projectCounterpart" => {
            drop(klein.project_counterpart(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "listServerFolders" => drop(klein.list_server_folders(&case.arg::<String>(0))),
        "listFolders" => drop(klein.list_folders(
            &case.arg::<String>(0),
            case.arg::<Option<String>>(1).as_deref(),
        )),
        "makeFolder" => drop(klein.make_folder(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            &case.arg::<String>(2),
        )),
        "renameProject" => {
            drop(klein.rename_project(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "recolorProject" => {
            drop(klein.recolor_project(&case.arg::<String>(0), &case.arg::<ProjectColor>(1)))
        }
        "pinProject" => drop(klein.pin_project(&case.arg::<String>(0), case.arg::<bool>(1))),
        "updateProject" => {
            drop(klein.update_project(&case.arg::<String>(0), &case.arg::<ProjectChanges>(1)))
        }
        "pickFolder" => drop(klein.pick_folder()),
        "pickProjectImage" => drop(klein.pick_project_image()),
        "removeProject" => drop(klein.remove_project(&case.arg::<String>(0))),
        "restoreProject" => drop(klein.restore_project(&case.arg::<String>(0))),
        "projectAvatar" => drop(klein.project_avatar(
            &case.arg::<String>(0),
            case.arg::<Option<String>>(1).as_deref(),
        )),
        "projectSetup" => drop(klein.project_setup(&case.arg::<String>(0))),
        "saveProjectSetup" => drop(klein.save_project_setup(
            &case.arg::<String>(0),
            case.arg::<Option<WorktreeSetup>>(1).as_ref(),
            case.arg::<Option<String>>(2).as_deref().map(Some),
        )),
        "listOrphanWorktrees" => drop(klein.list_orphan_worktrees()),
        "removeOrphanWorktree" => {
            drop(klein.remove_orphan_worktree(&case.arg::<String>(0), case.arg::<bool>(1)))
        }
        "runWorktreeSetup" => drop(klein.run_worktree_setup(&case.arg::<String>(0))),
        "listChats" => drop(klein.list_chats()),
        "searchChats" => drop(klein.search_chats(&case.arg::<String>(0))),
        "earlierPrompts" => {
            drop(klein.earlier_prompts(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "listImportableChats" => drop(klein.list_importable_chats()),
        "importChats" => drop(klein.import_chats(&case.arg::<Vec<ImportRequest>>(0))),
        "renameChat" => drop(klein.rename_chat(&case.arg::<String>(0), &case.arg::<String>(1))),
        "pinChat" => drop(klein.pin_chat(&case.arg::<String>(0), case.arg::<bool>(1))),
        "archiveChat" => drop(klein.archive_chat(&case.arg::<String>(0), case.arg::<bool>(1))),
        "promoteThread" => drop(klein.promote_thread(&case.arg::<String>(0))),
        "moveChatToProject" => {
            drop(klein.move_chat_to_project(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "threadReply" => {
            drop(klein.thread_reply(&case.arg::<String>(0), &case.arg::<ThreadReply>(1)))
        }
        "deleteChat" => drop(klein.delete_chat(&case.arg::<String>(0))),
        "addServer" => drop(klein.add_server(&case.arg::<AddServerRequest>(0))),
        "pairWithCode" => drop(klein.pair_with_code(
            &case.arg::<String>(0),
            case.arg::<Option<String>>(1).as_deref(),
        )),
        "discoverTailscalePeers" => drop(klein.discover_tailscale_peers()),
        "remoteWorkspace" => drop(klein.remote_workspace(&case.arg::<String>(0))),
        "openRemoteSession" => {
            drop(klein.open_remote_session(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "updateServer" => drop(klein.update_server(&case.arg::<UpdateServerRequest>(0))),
        "removeServer" => drop(klein.remove_server(&case.arg::<String>(0))),
        "reconnectServer" => drop(klein.reconnect_server(&case.arg::<String>(0))),
        "mcpHost" => drop(klein.mcp_host(&case.arg::<String>(0), &case.arg::<McpHostAction>(1))),
        "connectMobile" => drop(klein.connect_mobile()),
        "refreshMobilePairCode" => drop(klein.refresh_mobile_pair_code()),
        "stopMobile" => drop(klein.stop_mobile()),
        "revokeMobileDevices" => drop(klein.revoke_mobile_devices()),
        "saveSettings" => drop(klein.save_settings(&case.arg::<Settings>(0))),
        "analyticsLink" => drop(klein.analytics_link(
            &case.arg::<AnalyticsLinkAction>(0),
            case.arg::<Option<String>>(1).as_deref(),
        )),
        "patchSettings" => drop(klein.patch_settings(&case.arg::<PatchSettingsPatch>(0))),
        "searchWallhaven" => drop(klein.search_wallhaven(&case.arg::<WallhavenSearch>(0))),
        "listBackdrops" => drop(klein.list_backdrops()),
        "openThemesFolder" => drop(klein.open_themes_folder()),
        "exportChatHistory" => drop(klein.export_chat_history()),
        "restoreChatHistory" => drop(klein.restore_chat_history()),
        "listPets" => drop(klein.list_pets()),
        "readPetSheet" => drop(klein.read_pet_sheet(&case.arg::<String>(0))),
        "importPet" => drop(klein.import_pet()),
        "removePet" => drop(klein.remove_pet(&case.arg::<String>(0))),
        "openPetsFolder" => drop(klein.open_pets_folder()),
        "preparePetHatch" => drop(klein.prepare_pet_hatch(&case.arg::<String>(0))),
        "previewWallhaven" => drop(klein.preview_wallhaven(&case.arg::<WallhavenWallpaper>(0))),
        "starWallhaven" => drop(klein.star_wallhaven(&case.arg::<WallhavenWallpaper>(0))),
        "importBackdrop" => drop(klein.import_backdrop()),
        "removeBackdrop" => drop(klein.remove_backdrop(&case.arg::<String>(0))),
        "readBackdrop" => drop(klein.read_backdrop(&case.arg::<String>(0))),
        "saveBackdropThumb" => drop(klein.save_backdrop_thumb(
            &case.arg::<String>(0),
            &case.arg::<Bytes>(1),
            &case.arg::<String>(2),
        )),
        "startSession" => drop(klein.start_session(&case.arg::<StartSessionRequest>(0))),
        "warmSession" => drop(klein.warm_session(&case.arg::<WarmSessionRequest>(0))),
        "startAndPrompt" => drop(klein.start_and_prompt(&case.arg::<StartAndPromptRequest>(0))),
        "prepareDictation" => drop(klein.prepare_dictation()),
        "setDictationRecording" => klein.set_dictation_recording(case.arg::<bool>(0)),
        "cancelDictation" => klein.cancel_dictation(),
        "pickAttachments" => drop(klein.pick_attachments(&case.arg::<AttachmentOwner>(0))),
        "stageAttachment" => drop(klein.stage_attachment(
            &case.arg::<AttachmentOwner>(0),
            &case.arg::<AttachmentUpload>(1),
        )),
        "importAttachments" => drop(
            klein.import_attachments(&case.arg::<AttachmentOwner>(0), &case.arg::<Vec<String>>(1)),
        ),
        "adoptAttachments" => drop(klein.adopt_attachments(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            &case.arg::<Vec<Attachment>>(2),
        )),
        "discardAttachment" => {
            drop(klein.discard_attachment(&case.arg::<String>(0), &case.arg::<Attachment>(1)))
        }
        "copyAttachments" => {
            drop(klein.copy_attachments(&case.arg::<String>(0), &case.arg::<Vec<Attachment>>(1)))
        }
        "prompt" => drop(klein.prompt(&case.arg::<String>(0), &case.arg::<PromptInput>(1))),
        "retry" => drop(klein.retry(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            case.arg::<Option<ReasoningEffort>>(2).as_ref().map(Some),
            case.arg::<Option<bool>>(3),
        )),
        "cancelQueued" => drop(klein.cancel_queued(&case.arg::<String>(0), &case.arg::<String>(1))),
        "holdQueued" => drop(klein.hold_queued(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            case.arg::<bool>(2),
        )),
        "replaceQueued" => drop(klein.replace_queued(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            &case.arg::<PromptInput>(2),
        )),
        "editQueued" => drop(klein.edit_queued(&case.arg::<String>(0), &case.arg::<String>(1))),
        "steerQueued" => drop(klein.steer_queued(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            case.arg::<Option<bool>>(2),
        )),
        "interrupt" => drop(klein.interrupt(&case.arg::<String>(0))),
        "closeSession" => drop(klein.close_session(&case.arg::<String>(0))),
        "releaseSession" => {
            drop(klein.release_session(&case.arg::<String>(0), case.arg::<bool>(1)))
        }
        "setPermissionMode" => {
            drop(klein.set_permission_mode(&case.arg::<String>(0), &case.arg::<PermissionMode>(1)))
        }
        "setAccount" => drop(klein.set_account(&case.arg::<String>(0), &case.arg::<String>(1))),
        "continueWith" => drop(klein.continue_with(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            &case.arg::<String>(2),
            case.arg::<Option<ReasoningEffort>>(3).as_ref().map(Some),
            case.arg::<Option<bool>>(4),
        )),
        "setModel" => drop(klein.set_model(&case.arg::<String>(0), &case.arg::<String>(1))),
        "listModels" => drop(klein.list_models(&case.arg::<String>(0))),
        "respondPermission" => drop(klein.respond_permission(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            &case.arg::<PermissionResponse>(2),
        )),
        "allowInProject" => {
            drop(klein.allow_in_project(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "saveDraft" => drop(klein.save_draft(
            &case.arg::<String>(0),
            case.arg::<Option<SavedDraft>>(1).as_ref(),
        )),
        "saveTimeline" => {
            drop(klein.save_timeline(&case.arg::<String>(0), &case.arg::<Vec<Value>>(1)))
        }
        "changeTimeline" => {
            drop(klein.change_timeline(&case.arg::<String>(0), &case.arg::<TimelineChange>(1)))
        }
        "timelineBodies" => drop(klein.timeline_bodies(&case.arg::<Vec<f64>>(0))),
        "summarizeReply" => drop(klein.summarize_reply(&case.arg::<String>(0))),
        "suggestFollowUp" => {
            drop(klein.suggest_follow_up(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "chatHistory" => drop(klein.chat_history(&case.arg::<String>(0))),
        "forkChat" => drop(klein.fork_chat(&case.arg::<ForkRequest>(0))),
        "openSide" => drop(klein.open_side(&case.arg::<String>(0), &case.arg::<String>(1))),
        "askSide" => drop(klein.ask_side(&case.arg::<String>(0), &case.arg::<String>(1))),
        "stopSide" => drop(klein.stop_side(&case.arg::<String>(0))),
        "closeSide" => drop(klein.close_side(&case.arg::<String>(0))),
        "planRestore" => drop(klein.plan_restore(&case.arg::<String>(0), &case.arg::<String>(1))),
        "restoreCheckpoint" => {
            drop(klein.restore_checkpoint(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "planUndoRestore" => drop(klein.plan_undo_restore(&case.arg::<String>(0))),
        "undoRestore" => drop(klein.undo_restore(&case.arg::<String>(0))),
        "notify" => drop(klein.notify(&case.arg::<NotifyRequest>(0))),
        "pendingApprovals" => drop(klein.pending_approvals(&case.arg::<Vec<PendingApproval>>(0))),
        "gitStatus" => drop(klein.git_status(&case.arg::<DirTarget>(0))),
        "gitUncommitted" => drop(klein.git_uncommitted(&case.arg::<DirTarget>(0))),
        "gitBranch" => drop(klein.git_branch(&case.arg::<DirTarget>(0))),
        "gitDiff" => drop(klein.git_diff(&case.arg::<DirTarget>(0))),
        "gitStage" => drop(klein.git_stage(
            &case.arg::<DirTarget>(0),
            &case.arg::<Vec<String>>(1),
            case.arg::<bool>(2),
        )),
        "gitDiscard" => {
            drop(klein.git_discard(&case.arg::<DirTarget>(0), &case.arg::<Vec<String>>(1)))
        }
        "gitCommit" => drop(klein.git_commit(
            &case.arg::<DirTarget>(0),
            &case.arg::<String>(1),
            case.arg::<bool>(2),
        )),
        "gitPush" => drop(klein.git_push(&case.arg::<DirTarget>(0))),
        "gitCreatePr" => drop(klein.git_create_pr(
            &case.arg::<DirTarget>(0),
            &case.arg::<String>(1),
            &case.arg::<String>(2),
        )),
        "mergeWorktree" => drop(klein.merge_worktree(&case.arg::<DirTarget>(0))),
        "mergePreview" => drop(klein.merge_preview(&case.arg::<DirTarget>(0))),
        "listFiles" => drop(klein.list_files(&case.arg::<DirTarget>(0), &case.arg::<String>(1))),
        "placeFolders" => drop(klein.place_folders(
            case.arg::<Option<DirTarget>>(0).as_ref(),
            &case.arg::<Vec<String>>(1),
        )),
        "listAllFiles" => drop(klein.list_all_files(&case.arg::<DirTarget>(0))),
        "readPanelFile" => {
            drop(klein.read_panel_file(&case.arg::<DirTarget>(0), &case.arg::<String>(1)))
        }
        "panelBrowser.open" => {
            drop(klein.panel_browser_open(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "panelBrowser.place" => klein.panel_browser_place(
            &case.arg::<String>(0),
            case.arg::<Option<PanelBrowserBounds>>(1).as_ref(),
        ),
        "panelBrowser.act" => drop(klein.panel_browser_act(
            &case.arg::<String>(0),
            &case.arg::<PanelBrowserAction>(1),
            case.arg::<Option<String>>(2).as_deref(),
        )),
        "panelBrowser.close" => klein.panel_browser_close(&case.arg::<String>(0)),
        "listCommands" => drop(klein.list_commands(&case.arg::<String>(0))),
        "openInEditor" => drop(klein.open_in_editor(
            &case.arg::<DirTarget>(0),
            case.arg::<Option<String>>(1).as_deref(),
        )),
        "openFileLink" => drop(klein.open_file_link(
            &case.arg::<DirTarget>(0),
            &case.arg::<String>(1),
            case.arg::<Option<FileLinkAction>>(2).as_ref(),
        )),
        "readToolImage" => {
            drop(klein.read_tool_image(&case.arg::<DirTarget>(0), &case.arg::<String>(1)))
        }
        "loadRemoteMedia" => {
            drop(klein.load_remote_media(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "readDocument" => drop(klein.read_document(
            case.arg::<Option<DirTarget>>(0).as_ref(),
            &case.arg::<String>(1),
        )),
        "listDocuments" => drop(klein.list_documents(&case.arg::<DirTarget>(0))),
        "pickDocument" => drop(klein.pick_document()),
        "vizState" => drop(klein.viz_state(&case.arg::<String>(0))),
        "setVizState" => drop(klein.set_viz_state(&case.arg::<String>(0), &case.arg::<Value>(1))),
        "openTerminal" => drop(klein.open_terminal(&case.arg::<DirTarget>(0))),
        "runCommand" => drop(klein.run_command(&case.arg::<DirTarget>(0), &case.arg::<String>(1))),
        "killRun" => drop(klein.kill_run(&case.arg::<String>(0))),
        "currentRun" => drop(klein.current_run(&case.arg::<DirTarget>(0))),
        "clearRun" => drop(klein.clear_run(&case.arg::<String>(0))),
        "liveRunProjects" => drop(klein.live_run_projects()),
        "computerOverview" => drop(klein.computer_overview()),
        "respondComputer" => {
            drop(klein.respond_computer(&case.arg::<String>(0), &case.arg::<PromptAnswer>(1)))
        }
        "stopComputer" => drop(klein.stop_computer(
            case.arg::<Option<String>>(0).as_deref(),
            case.arg::<Option<bool>>(1),
        )),
        "resumeComputer" => drop(klein.resume_computer(case.arg::<Option<String>>(0).as_deref())),
        "resetComputerProfile" => drop(klein.reset_computer_profile(&case.arg::<String>(0))),
        "openComputerAudit" => drop(klein.open_computer_audit()),
        "requestComputerPermission" => drop(
            klein.request_computer_permission(&case.arg::<RequestComputerPermissionPermission>(0)),
        ),
        "openComputerPrivacy" => {
            drop(klein.open_computer_privacy(&case.arg::<OpenComputerPrivacyPermission>(0)))
        }
        "resumeComputerApp" => drop(klein.resume_computer_app(case.arg::<Option<f64>>(0))),
        "watchComputer" => klein.watch_computer(
            case.arg::<Option<ComputerWatch>>(0).as_ref(),
            case.arg::<Option<String>>(1).as_deref(),
        ),
        "pairedComputerView" => drop(klein.paired_computer_view(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            &case.arg::<String>(2),
            &case.arg::<PairedComputerViewAction>(3),
        )),
        "endPairedComputer" => {
            drop(klein.end_paired_computer(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "pairedComputerPreview" => {
            drop(klein.paired_computer_preview(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "computerLog" => drop(klein.computer_log(&case.arg::<String>(0))),
        "pauseComputer" => drop(klein.pause_computer(&case.arg::<String>(0))),
        "takeOverComputer" => drop(klein.take_over_computer(&case.arg::<String>(0))),
        "handBackComputer" => drop(klein.hand_back_computer(&case.arg::<String>(0))),
        "computerInput" => {
            klein.computer_input(&case.arg::<String>(0), &case.arg::<ComputerInput>(1))
        }
        "captureComputerKeys" => klein.capture_computer_keys(case.arg::<bool>(0)),
        "popOutComputer" => drop(klein.pop_out_computer(
            &case.arg::<String>(0),
            case.arg::<Option<f64>>(1),
            case.arg::<Option<bool>>(2),
        )),
        "sendBackComputer" => drop(klein.send_back_computer(&case.arg::<String>(0))),
        "installComputerBrowser" => drop(klein.install_computer_browser()),
        "uninstallComputerBrowser" => drop(klein.uninstall_computer_browser()),
        "openBrowserExtensions" => drop(klein.open_browser_extensions(&case.arg::<String>(0))),
        "showComputerTab" => {
            drop(klein.show_computer_tab(&case.arg::<String>(0), case.arg::<f64>(1)))
        }
        "computerOmarchy" => drop(klein.computer_omarchy()),
        "addComputerStopBind" => drop(klein.add_computer_stop_bind()),
        "installComputerPlugin" => drop(klein.install_computer_plugin()),
        "saveLayout" => drop(klein.save_layout(&case.arg::<Layout>(0))),
        "installUpdate" => drop(klein.install_update()),
        "installCli" => drop(klein.install_cli()),
        "reload" => drop(klein.reload()),
        "about" => drop(klein.about()),
        "openIssueDraft" => drop(klein.open_issue_draft()),
        "openFeedbackDraft" => drop(klein.open_feedback_draft()),
        "fetchUsage" => drop(klein.fetch_usage()),
        "fetchPlans" => drop(klein.fetch_plans()),
        "mcpStanding" => drop(klein.mcp_standing()),
        "checkForUpdates" => drop(klein.check_for_updates()),
        "quit" => drop(klein.quit()),
        "sites.list" => drop(klein.sites_list()),
        "sites.answer" => drop(klein.sites_answer(
            &case.arg::<String>(0),
            case.arg::<Option<Map<Vec<String>>>>(1).as_ref(),
        )),
        "sites.unpublish" => drop(klein.sites_unpublish(&case.arg::<String>(0))),
        "sites.changePassword" => drop(klein.sites_change_password(
            &case.arg::<String>(0),
            case.arg::<Option<String>>(1).as_deref(),
        )),
        "sites.password" => drop(klein.sites_password(&case.arg::<String>(0))),
        "remote.overview" => drop(klein.remote_overview()),
        "remote.setAccess" => drop(klein.remote_set_access(&case.arg::<AccessLevel>(0))),
        "remote.requestPermissions" => drop(klein.remote_request_permissions()),
        "remote.stop" => drop(klein.remote_stop(case.arg::<Option<String>>(0).as_deref())),
        "remote.computers" => drop(klein.remote_computers()),
        "remote.open" => drop(klein.remote_open(&case.arg::<RemoteOpenRequest>(0))),
        "remote.close" => klein.remote_close(&case.arg::<String>(0)),
        "remote.send" => {
            klein.remote_send(&case.arg::<String>(0), &case.arg::<RemoteClientMessage>(1))
        }
        "checklists.get" => drop(klein.checklists_get(&case.arg::<String>(0))),
        "checklists.set" => {
            drop(klein.checklists_set(&case.arg::<String>(0), &case.arg::<ChecklistsSetInput>(1)))
        }
        "checklists.setTitle" => {
            drop(klein.checklists_set_title(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "checklists.setAutoTrack" => {
            drop(klein.checklists_set_auto_track(&case.arg::<String>(0), case.arg::<bool>(1)))
        }
        "checklists.addItem" => drop(
            klein.checklists_add_item(&case.arg::<String>(0), &case.arg::<ChecklistStepInput>(1)),
        ),
        "checklists.updateItem" => drop(klein.checklists_update_item(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            &case.arg::<ChecklistStepPatch>(2),
        )),
        "checklists.toggleItem" => drop(klein.checklists_toggle_item(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            case.arg::<Option<ChecklistStatus>>(2).as_ref(),
        )),
        "checklists.removeItem" => {
            drop(klein.checklists_remove_item(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "checklists.reorder" => {
            drop(klein.checklists_reorder(&case.arg::<String>(0), &case.arg::<Vec<String>>(1)))
        }
        "checklists.importMarkdown" => drop(klein.checklists_import_markdown(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            case.arg::<Option<String>>(2).as_deref(),
        )),
        "checklists.clear" => drop(klein.checklists_clear(&case.arg::<String>(0))),
        "checklists.clone" => drop(klein.checklists_clone(
            &case.arg::<String>(0),
            &case.arg::<String>(1),
            case.arg::<Option<ChecklistsCloneOptions>>(2).as_ref(),
        )),
        "checklists.adopt" => {
            drop(klein.checklists_adopt(&case.arg::<String>(0), &case.arg::<String>(1)))
        }
        "machines.call/terminal.open" => {
            drop(klein.machines_terminal_open(&case.arg::<MachineTerminalOpenParams>(0)))
        }
        "machines.call/files" => drop(klein.machines_files(&case.arg::<BrowseLocation>(0))),
        "machines.call/file" => drop(klein.machines_file(&case.arg::<BrowseLocation>(0))),
        "machines.call/download" => drop(klein.machines_download(&case.arg::<BrowseLocation>(0))),
        "machines.call/snapshot" => drop(klein.machines_snapshot()),
        "machines.call/refresh" => drop(klein.machines_refresh()),
        "machines.call/preview" => {
            drop(klein.machines_preview(&case.arg::<MachinePreviewParams>(0)))
        }
        "machines.call/secrets" => {
            drop(klein.machines_secrets(&case.arg::<MachineSecretsParams>(0)))
        }
        "machines.call/forget-secrets" => {
            drop(klein.machines_forget_secrets(&case.arg::<MachineForgetSecretsParams>(0)))
        }
        "machines.call/job" => drop(klein.machines_job(&case.arg::<MachineJobParams>(0))),
        "machines.call/artifact" => {
            drop(klein.machines_artifact(&case.arg::<MachineArtifactParams>(0)))
        }
        "machines.call/review" => drop(klein.machines_review(&case.arg::<MachineReviewParams>(0))),
        "machines.call/apply" => drop(klein.machines_apply(&case.arg::<MachineApplyParams>(0))),
        "machines.call/discard" => {
            drop(klein.machines_discard(&case.arg::<MachineDiscardParams>(0)))
        }
        "machines.call/move" => drop(klein.machines_move(&case.arg::<MachineMove>(0))),
        "machines.call/terminal.read" => {
            drop(klein.machines_terminal_read(&case.arg::<MachineTerminalReadParams>(0)))
        }
        "machines.call/terminal.write" => {
            drop(klein.machines_terminal_write(&case.arg::<MachineTerminalWriteParams>(0)))
        }
        "machines.call/terminal.resize" => {
            drop(klein.machines_terminal_resize(&case.arg::<MachineTerminalResizeParams>(0)))
        }
        "machines.call/terminal.close" => {
            drop(klein.machines_terminal_close(&case.arg::<MachineTerminalCloseParams>(0)))
        }
        other => panic!("no wrapper is called for {other}"),
    }
}

#[test]
fn every_call_sends_what_preload_sends() {
    common::check_calls(dispatch);
}

#[test]
fn every_event_reaches_its_listener() {
    check_event("machines.subscribe", |klein, heard| {
        klein.machines_subscribe(move |payload| heard(&payload))
    });
    check_event("agentSetup.subscribe", |klein, heard| {
        klein.agent_setup_subscribe(move |payload| heard(&payload))
    });
    check_event("accounts.subscribe", |klein, heard| {
        klein.accounts_subscribe(move |payload| heard(&payload))
    });
    check_event("panelBrowser.onState", |klein, heard| {
        klein.panel_browser_on_state(move |payload| heard(&payload))
    });
    check_event("onWorkspaceChanged", |klein, heard| {
        klein.on_workspace_changed(move |payload| heard(&payload))
    });
    check_event("onEvent", |klein, heard| {
        klein.on_event(move |payload| heard(&payload))
    });
    check_event("onEvents", |klein, heard| {
        klein.on_events(move |payload| heard(&payload))
    });
    check_event("onSideEvent", |klein, heard| {
        klein.on_side_event(move |payload| heard(&payload))
    });
    check_event("onConnection", |klein, heard| {
        klein.on_connection(move |payload| heard(&payload))
    });
    check_event("onRemoteWorkspace", |klein, heard| {
        klein.on_remote_workspace(move |payload| heard(&payload))
    });
    check_event("onMobileStatus", |klein, heard| {
        klein.on_mobile_status(move |payload| heard(&payload))
    });
    check_event("onAgentIdle", |klein, heard| {
        klein.on_agent_idle(move |payload| heard(&payload))
    });
    check_event("onSessionLost", |klein, heard| {
        klein.on_session_lost(move |payload| heard(&payload))
    });
    check_event("onSessionRestored", |klein, heard| {
        klein.on_session_restored(move |payload| heard(&payload))
    });
    check_event("onMenuCommand", |klein, heard| {
        klein.on_menu_command(move |payload| heard(&payload))
    });
    check_event("onUpdateReady", |klein, heard| {
        klein.on_update_ready(move |payload| heard(&payload))
    });
    check_event("onUsageUpdate", |klein, heard| {
        klein.on_usage_update(move |payload| heard(&payload))
    });
    check_event("onUpdateStatus", |klein, heard| {
        klein.on_update_status(move |payload| heard(&payload))
    });
    check_event("onThemes", |klein, heard| {
        klein.on_themes(move |payload| heard(&payload))
    });
    check_event("onPets", |klein, heard| {
        klein.on_pets(move |payload| heard(&payload))
    });
    check_event("onTurnChanges", |klein, heard| {
        klein.on_turn_changes(move |payload| heard(&payload))
    });
    check_event("onFocusTab", |klein, heard| {
        klein.on_focus_tab(move |payload| heard(&payload))
    });
    check_event("onChatTitle", |klein, heard| {
        klein.on_chat_title(move |payload| heard(&payload))
    });
    check_event("onStoreError", |klein, heard| {
        klein.on_store_error(move |payload| heard(&payload))
    });
    check_event("onOpenProjects", |klein, heard| {
        klein.on_open_projects(move |payload| heard(&payload))
    });
    check_event("onOpenChat", |klein, heard| {
        klein.on_open_chat(move |payload| heard(&payload))
    });
    check_event("onThreadRequest", |klein, heard| {
        klein.on_thread_request(move |payload| heard(&payload))
    });
    check_event("onThreadReport", |klein, heard| {
        klein.on_thread_report(move |payload| heard(&payload))
    });
    check_event("onRunOutput", |klein, heard| {
        klein.on_run_output(move |payload| heard(&payload))
    });
    check_event("onComputer", |klein, heard| {
        klein.on_computer(move |payload| heard(&payload))
    });
    check_event("onComputerFrame", |klein, heard| {
        klein.on_computer_frame(move |payload| heard(&payload))
    });
    check_event("onRunStarted", |klein, heard| {
        klein.on_run_started(move |payload| heard(&payload))
    });
    check_event("onChatChanged", |klein, heard| {
        klein.on_chat_changed(move |payload| heard(&payload))
    });
    check_event("onSettingsChanged", |klein, heard| {
        klein.on_settings_changed(move |payload| heard(&payload))
    });
    check_event("sites.onEvent", |klein, heard| {
        klein.sites_on_event(move |payload| heard(&payload))
    });
    check_event("remote.onEvent", |klein, heard| {
        klein.remote_on_event(move |payload| heard(&payload))
    });
    check_event("remote.onFrame", |klein, heard| {
        klein.remote_on_frame(move |payload| heard(&payload))
    });
    check_event("checklists.onChange", |klein, heard| {
        klein.checklists_on_change(move |payload| heard(&payload))
    });
}

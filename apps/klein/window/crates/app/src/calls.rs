//! What the surfaces ask the service for directly: reads and actions that change nothing the window keeps. They go
//! through here so that answers arrive in turn with everything else, and a surface never meets the wire.

use klein_wire::*;
use serde_json::Value;

use crate::App;
use crate::ask::Ask;

impl App {
    /// Hears events for as long as the scope it is called in is there.
    pub(crate) fn hear_here<T: Send + 'static>(
        self,
        listen: impl FnOnce(&Klein, Box<dyn Fn(T) + Send + Sync>) -> Subscription,
        heard: impl Fn(T) + 'static,
    ) {
        let inbox = hayai::mailbox(heard);
        let listening = listen(&self.klein, Box::new(move |event| inbox.send(event)));
        hayai::on_cleanup(move || drop(listening));
    }

    /// Runs the command that was confirmed; refuses one that isn't what Klein would run.
    pub fn agent_setup_start(self, request: &AgentSetupRequest) -> Ask<()> {
        self.ask(self.klein.agent_setup_start(request))
    }

    pub fn agent_setup_stop(self) -> Ask<()> {
        self.ask(self.klein.agent_setup_stop())
    }

    /// Asks an agent that detection can't tell about. Undefined when it won't say.
    pub fn agent_setup_signed_in(self, provider: &ProviderId) -> Ask<Option<bool>> {
        self.ask(self.klein.agent_setup_signed_in(provider))
    }

    /// Makes the next look for agents a real one, not the answer from a moment ago.
    pub fn agent_setup_forget(self) -> Ask<()> {
        self.ask(self.klein.agent_setup_forget())
    }

    /// Every account of a provider, its own sign-in first, and how each stands. Starts nothing and uses no quota.
    pub fn accounts_list(self, provider: &ProviderId) -> Ask<Vec<ProviderAccountStatus>> {
        self.ask(self.klein.accounts_list(provider))
    }

    /// The same at once, without asking who is signed in.
    pub fn accounts_standing(self, provider: &ProviderId) -> Ask<AccountsStanding> {
        self.ask(self.klein.accounts_standing(provider))
    }

    pub fn accounts_set_switching(self, switching: &AccountSwitching) -> Ask<()> {
        self.ask(self.klein.accounts_set_switching(switching))
    }

    /// The account chats run on, but for those with one picked in them.
    pub fn accounts_prefer(self, provider: &ProviderId, id: &str) -> Ask<()> {
        self.ask(self.klein.accounts_prefer(provider, id))
    }

    /// Signs in to one more account, or again to the one named. Resolves once it is usable; undefined when stopped.
    pub fn accounts_sign_in(
        self,
        provider: &ProviderId,
        id: Option<&str>,
    ) -> Ask<Option<ProviderAccountStatus>> {
        self.ask(self.klein.accounts_sign_in(provider, id))
    }

    pub fn accounts_signing_in(self) -> Ask<Option<AccountSignIn>> {
        self.ask(self.klein.accounts_signing_in())
    }

    pub fn accounts_stop(self) -> Ask<()> {
        self.ask(self.klein.accounts_stop())
    }

    /// One that uses a key, or a profile of the user's own.
    pub fn accounts_add(self, input: &AddProviderAccount) -> Ask<()> {
        self.ask(self.klein.accounts_add(input))
    }

    pub fn accounts_change(
        self,
        provider: &ProviderId,
        id: &str,
        change: &ProviderAccountChange,
    ) -> Ask<()> {
        self.ask(self.klein.accounts_change(provider, id, change))
    }

    pub fn accounts_remove(self, provider: &ProviderId, id: &str) -> Ask<()> {
        self.ask(self.klein.accounts_remove(provider, id))
    }

    pub fn detect_providers(self, connection_id: &str) -> Ask<Vec<ProviderStatus>> {
        self.ask(self.klein.detect_providers(connection_id))
    }

    /// An agent's models before any chat with it exists, from a short-lived probe session.
    pub fn probe_models(
        self,
        connection_id: &str,
        provider: &ProviderId,
        project_id: &str,
    ) -> Ask<ProviderModels> {
        self.ask(self.klein.probe_models(connection_id, provider, project_id))
    }

    /// Opens a folder picker on this computer; the chosen folder's path, or null.
    pub fn pick_folder(self) -> Ask<Option<String>> {
        self.ask(self.klein.pick_folder())
    }

    /// Opens an image picker; the chosen image scaled to an icon, as a data URL, or null.
    pub fn pick_project_image(self) -> Ask<Option<String>> {
        self.ask(self.klein.pick_project_image())
    }

    /// The project's automatic icon, the GitHub avatar of its `origin` owner, as
    /// a data URL; with `file`, the image icon kept under that name. Null when
    /// there isn't one.
    pub fn project_avatar(self, id: &str, file: Option<&str>) -> Ask<Option<String>> {
        self.ask(self.klein.project_avatar(id, file))
    }

    /// How the project's new worktrees are set up: its own settings, the repository's file, and the result.
    pub fn project_setup(self, id: &str) -> Ask<ProjectSetupInfo> {
        self.ask(self.klein.project_setup(id))
    }

    /// Set the project's own worktree setup; null goes back to the repository's
    /// file (or the default). `allowed` is the file's command to let run (null
    /// takes that back); left out, it stays as it was.
    pub fn save_project_setup(
        self,
        id: &str,
        setup: Option<&WorktreeSetup>,
        allowed: Option<Option<&str>>,
    ) -> Ask<ProjectSetupInfo> {
        self.ask(self.klein.save_project_setup(id, setup, allowed))
    }

    /// Worktrees Klein made that nothing uses any more.
    pub fn list_orphan_worktrees(self) -> Ask<Vec<OrphanWorktree>> {
        self.ask(self.klein.list_orphan_worktrees())
    }

    /// Remove an orphaned worktree and its branch. Without `force` it refuses
    /// one with uncommitted work or unmerged commits, which `force` throws away.
    pub fn remove_orphan_worktree(self, path: &str, force: bool) -> Ask<()> {
        self.ask(self.klein.remove_orphan_worktree(path, force))
    }

    /// What the user typed in the project's chats other than `chatId`, newest first, each text once.
    pub fn earlier_prompts(self, project_id: &str, chat_id: &str) -> Ask<Vec<EarlierPrompt>> {
        self.ask(self.klein.earlier_prompts(project_id, chat_id))
    }

    /// Claude Code and Codex chats saved on this computer that Klein can import.
    pub fn list_importable_chats(self) -> Ask<ImportList> {
        self.ask(self.klein.list_importable_chats())
    }

    /// Import chats as Klein chats that go on in the same agent session.
    pub fn import_chats(self, requests: &[ImportRequest]) -> Ask<ImportResult> {
        self.ask(self.klein.import_chats(requests))
    }

    /// Discover online computers on your Tailscale network and probe which ones are running Klein.
    pub fn discover_tailscale_peers(self) -> Ask<TailscaleDiscovery> {
        self.ask(self.klein.discover_tailscale_peers())
    }

    /// Read or change the MCP endpoint a server hosts, and its API keys. Remote servers only.
    pub fn mcp_host(self, connection_id: &str, action: &McpHostAction) -> Ask<McpHostResult> {
        self.ask(self.klein.mcp_host(connection_id, action))
    }

    /// Starts the embedded Tailscale remote server if needed and returns its QR & Pair Code.
    pub fn connect_mobile(self) -> Ask<MobilePairing> {
        self.ask(self.klein.connect_mobile())
    }

    /// Generate a fresh short-lived PC/Mac Pair Code without revoking existing devices.
    pub fn refresh_mobile_pair_code(self) -> Ask<MobilePairing> {
        self.ask(self.klein.refresh_mobile_pair_code())
    }

    /// Mints a new token, disconnecting every paired device. Returns the new pairing.
    pub fn revoke_mobile_devices(self) -> Ask<Option<MobilePairing>> {
        self.ask(self.klein.revoke_mobile_devices())
    }

    pub fn analytics_link(
        self,
        action: &AnalyticsLinkAction,
        code: Option<&str>,
    ) -> Ask<AnalyticsLinkAnswer> {
        self.ask(self.klein.analytics_link(action, code))
    }

    pub fn search_wallhaven(self, request: &WallhavenSearch) -> Ask<WallhavenPage> {
        self.ask(self.klein.search_wallhaven(request))
    }

    pub fn list_backdrops(self) -> Ask<Vec<BackdropEntry>> {
        self.ask(self.klein.list_backdrops())
    }

    /// Opens the folder custom theme files go in.
    pub fn open_themes_folder(self) -> Ask<()> {
        self.ask(self.klein.open_themes_folder())
    }

    /// Main process picks the destination. No path or message contents cross IPC.
    pub fn export_chat_history(self) -> Ask<Option<ExportChatHistoryAnswer>> {
        self.ask(self.klein.export_chat_history())
    }

    pub fn restore_chat_history(self) -> Ask<Option<f64>> {
        self.ask(self.klein.restore_chat_history())
    }

    /// A pet's sprite sheet; null when it's gone or can't be used.
    pub fn read_pet_sheet(self, id: &str) -> Ask<Option<Bytes>> {
        self.ask(self.klein.read_pet_sheet(id))
    }

    /// Pick a pet (its folder, pet.json, a zip, or a sheet) into Klein's folder; its id, or null when cancelled.
    pub fn import_pet(self) -> Ask<Option<String>> {
        self.ask(self.klein.import_pet())
    }

    /// Move one of Klein's pets to the trash.
    pub fn remove_pet(self, id: &str) -> Ask<()> {
        self.ask(self.klein.remove_pet(id))
    }

    /// Opens Klein's pets folder.
    pub fn open_pets_folder(self) -> Ask<()> {
        self.ask(self.klein.open_pets_folder())
    }

    /// Download a wallhaven image to try as the background, without starring it; returns its id.
    /// A small picture of a wallpaper. The service fetches it, as the window itself has no way to the web.
    pub fn wallhaven_thumb(self, wallpaper: &WallhavenWallpaper) -> Ask<Bytes> {
        let source = serde_json::json!({ "source": wallpaper.thumb });
        self.ask(self.klein.ask("media:read", Args::new().with(source)))
    }

    pub fn preview_wallhaven(self, wallpaper: &WallhavenWallpaper) -> Ask<String> {
        self.ask(self.klein.preview_wallhaven(wallpaper))
    }

    /// Star a wallhaven image: keep it in the library.
    pub fn star_wallhaven(self, wallpaper: &WallhavenWallpaper) -> Ask<BackdropEntry> {
        self.ask(self.klein.star_wallhaven(wallpaper))
    }

    /// Pick an image from disk into the library; null when the dialog is cancelled.
    pub fn import_backdrop(self) -> Ask<Option<BackdropEntry>> {
        self.ask(self.klein.import_backdrop())
    }

    /// Unstar: remove from the library.
    pub fn remove_backdrop(self, id: &str) -> Ask<()> {
        self.ask(self.klein.remove_backdrop(id))
    }

    pub fn read_backdrop(self, id: &str) -> Ask<Option<Bytes>> {
        self.ask(self.klein.read_backdrop(id))
    }

    /// Keep a thumbnail the renderer made for a library image the main process can't decode.
    pub fn save_backdrop_thumb(
        self,
        id: &str,
        jpeg: &Bytes,
        resolution: &str,
    ) -> Ask<Option<BackdropEntry>> {
        self.ask(self.klein.save_backdrop_thumb(id, jpeg, resolution))
    }

    pub fn prepare_dictation(self) -> Ask<()> {
        self.ask(self.klein.prepare_dictation())
    }

    pub fn set_dictation_recording(self, recording: bool) {
        self.klein.set_dictation_recording(recording);
    }

    pub fn pick_attachments(self, owner: &AttachmentOwner) -> Ask<Vec<Attachment>> {
        self.ask(self.klein.pick_attachments(owner))
    }

    pub fn stage_attachment(
        self,
        owner: &AttachmentOwner,
        upload: &AttachmentUpload,
    ) -> Ask<Attachment> {
        self.ask(self.klein.stage_attachment(owner, upload))
    }

    /// Copy files a file manager put on the clipboard; absolute local paths only.
    pub fn import_attachments(
        self,
        owner: &AttachmentOwner,
        paths: &[String],
    ) -> Ask<Vec<Attachment>> {
        self.ask(self.klein.import_attachments(owner, paths))
    }

    /// Move a new chat's draft files into the chat its first prompt just started.
    pub fn adopt_attachments(
        self,
        draft_id: &str,
        session_id: &str,
        attachments: &[Attachment],
    ) -> Ask<Vec<Attachment>> {
        self.ask(
            self.klein
                .adopt_attachments(draft_id, session_id, attachments),
        )
    }

    /// `chatId` is the chat, or the new chat's draft id, the file was staged for.
    pub fn discard_attachment(self, chat_id: &str, attachment: &Attachment) -> Ask<()> {
        self.ask(self.klein.discard_attachment(chat_id, attachment))
    }

    /// The long texts cut from saved timeline items, by the ids those give.
    pub fn timeline_bodies(self, ids: &[f64]) -> Ask<ById<Body>> {
        self.ask(self.klein.timeline_bodies(ids))
    }

    /// Boil a reply down with the text model, on this computer.
    pub fn summarize_reply(self, text: &str) -> Ask<ReplySummary> {
        self.ask(self.klein.summarize_reply(text))
    }

    pub fn suggest_follow_up(self, prompt: &str, reply: &str) -> Ask<Option<String>> {
        self.ask(self.klein.suggest_follow_up(prompt, reply))
    }

    /// Ask the side copy a question; its answer comes as events (`onSideEvent`).
    pub fn ask_side(self, side_id: &str, text: &str) -> Ask<()> {
        self.ask(self.klein.ask_side(side_id, text))
    }

    pub fn stop_side(self, side_id: &str) -> Ask<()> {
        self.ask(self.klein.stop_side(side_id))
    }

    pub fn close_side(self, side_id: &str) -> Ask<()> {
        self.ask(self.klein.close_side(side_id))
    }

    /// Git status for the folder a chat runs in (its worktree, or the project).
    pub fn git_status(self, target: &DirTarget) -> Ask<GitStatus> {
        self.ask(self.klein.git_status(target))
    }

    /// The branch the chat works on and its PR; null when that isn't a git repo or isn't reachable.
    pub fn git_branch(self, target: &DirTarget) -> Ask<Option<BranchInfo>> {
        self.ask(self.klein.git_branch(target))
    }

    /// Working-tree diff against HEAD, untracked files included.
    pub fn git_diff(self, target: &DirTarget) -> Ask<Vec<FileDiff>> {
        self.ask(self.klein.git_diff(target))
    }

    pub fn git_stage(self, target: &DirTarget, paths: &[String], stage: bool) -> Ask<()> {
        self.ask(self.klein.git_stage(target, paths, stage))
    }

    pub fn git_discard(self, target: &DirTarget, paths: &[String]) -> Ask<()> {
        self.ask(self.klein.git_discard(target, paths))
    }

    pub fn git_commit(self, target: &DirTarget, message: &str, all: bool) -> Ask<()> {
        self.ask(self.klein.git_commit(target, message, all))
    }

    /// Pushes the current branch, setting its upstream on first push; returns the branch.
    pub fn git_push(self, target: &DirTarget) -> Ask<String> {
        self.ask(self.klein.git_push(target))
    }

    /// Opens a pull request with `gh`, returning its URL.
    pub fn git_create_pr(self, target: &DirTarget, title: &str, body: &str) -> Ask<CreatedPr> {
        self.ask(self.klein.git_create_pr(target, title, body))
    }

    /// Merge a chat's worktree branch into the branch it was cut from.
    pub fn merge_worktree(self, target: &DirTarget) -> Ask<String> {
        self.ask(self.klein.merge_worktree(target))
    }

    /// That merge, previewed: the two lanes of commits, and conflicts, without merging.
    pub fn merge_preview(self, target: &DirTarget) -> Ask<MergePreview> {
        self.ask(self.klein.merge_preview(target))
    }

    pub fn list_files(self, target: &DirTarget, query: &str) -> Ask<Vec<FileMatch>> {
        self.ask(self.klein.list_files(target, query))
    }

    /// How a message names folders dropped on it; without a target, the chat has no folder of its own.
    pub fn place_folders(
        self,
        target: Option<&DirTarget>,
        folders: &[String],
    ) -> Ask<Vec<DroppedFolder>> {
        self.ask(self.klein.place_folders(target, folders))
    }

    /// Every file of the target's folder, for the side panel's Files tree.
    pub fn list_all_files(self, target: &DirTarget) -> Ask<PanelFileList> {
        self.ask(self.klein.list_all_files(target))
    }

    /// A file inside the target's folder, as text for the side panel's viewer.
    pub fn read_panel_file(self, target: &DirTarget, path: &str) -> Ask<PanelFile> {
        self.ask(self.klein.read_panel_file(target, path))
    }

    pub fn panel_browser_place(self, id: &str, bounds: Option<&PanelBrowserBounds>) {
        self.klein.panel_browser_place(id, bounds);
    }

    pub fn panel_browser_act(
        self,
        id: &str,
        action: &PanelBrowserAction,
        url: Option<&str>,
    ) -> Ask<Option<PanelBrowserState>> {
        self.ask(self.klein.panel_browser_act(id, action, url))
    }

    pub fn list_commands(self, project_id: &str) -> Ask<Vec<CustomCommand>> {
        self.ask(self.klein.list_commands(project_id))
    }

    pub fn open_in_editor(self, target: &DirTarget, path: Option<&str>) -> Ask<()> {
        self.ask(self.klein.open_in_editor(target, path))
    }

    /// An image a tool call read, relative to the chat's folder, on the computer the chat runs on; null unless it's a PNG, JPEG, GIF or WebP.
    pub fn read_tool_image(self, target: &DirTarget, path: &str) -> Ask<Option<ToolImage>> {
        self.ask(self.klein.read_tool_image(target, path))
    }

    /// Fetches a picture, video or page that a reply of a chat on a paired computer shows, so its
    /// klein-media: or klein-viz: URL works here. False when that computer doesn't have it.
    pub fn load_remote_media(self, chat_id: &str, id: &str) -> Ask<bool> {
        self.ask(self.klein.load_remote_media(chat_id, id))
    }

    /// A PDF or local HTML file for the document pane: absolute, `~/`, or relative to the target's
    /// folder (null target: absolute only).
    pub fn read_document(self, target: Option<&DirTarget>, path: &str) -> Ask<ReadDocumentAnswer> {
        self.ask(self.klein.read_document(target, path))
    }

    /// The documents in the target's folder, relative to it, for the document pane's list.
    pub fn list_documents(self, target: &DirTarget) -> Ask<Vec<String>> {
        self.ask(self.klein.list_documents(target))
    }

    /// A document picked in the system's open dialog; null when cancelled.
    pub fn pick_document(self) -> Ask<Option<String>> {
        self.ask(self.klein.pick_document())
    }

    /// What a visualization saved (window.klein.setState), by its frame's URL; null when nothing.
    pub fn viz_state(self, key: &str) -> Ask<Value> {
        self.ask(self.klein.viz_state(key))
    }

    pub fn set_viz_state(self, key: &str, state: &Value) -> Ask<()> {
        self.ask(self.klein.set_viz_state(key, state))
    }

    pub fn open_terminal(self, target: &DirTarget) -> Ask<()> {
        self.ask(self.klein.open_terminal(target))
    }

    /// Stops a run: SIGTERM first, SIGKILL after a grace period or on a second call.
    pub fn kill_run(self, run_id: &str) -> Ask<()> {
        self.ask(self.klein.kill_run(run_id))
    }

    /// The latest run in the target's folder, if any; it outlives the panel that started it.
    pub fn current_run(self, target: &DirTarget) -> Ask<Option<RunState>> {
        self.ask(self.klein.current_run(target))
    }

    /// Forgets a finished run, so its output doesn't come back.
    pub fn clear_run(self, run_id: &str) -> Ask<()> {
        self.ask(self.klein.clear_run(run_id))
    }

    /// The projects with a Run panel command still running somewhere in them.
    pub fn live_run_projects(self) -> Ask<Vec<String>> {
        self.ask(self.klein.live_run_projects())
    }

    /// Klein Computer's dependencies, state, apps and profiles, for Settings > Computer.
    pub fn computer_overview(self) -> Ask<ComputerOverview> {
        self.ask(self.klein.computer_overview())
    }

    /// The kill switch: ends every computer call (of one chat, or all) until resumed; `close` also ends the desktops.
    pub fn stop_computer(self, chat_id: Option<&str>, close: Option<bool>) -> Ask<()> {
        self.ask(self.klein.stop_computer(chat_id, close))
    }

    pub fn resume_computer(self, chat_id: Option<&str>) -> Ask<()> {
        self.ask(self.klein.resume_computer(chat_id))
    }

    /// Deletes an agent profile (the agent's logins and history in that app).
    pub fn reset_computer_profile(self, profile: &str) -> Ask<()> {
        self.ask(self.klein.reset_computer_profile(profile))
    }

    pub fn open_computer_audit(self) -> Ask<()> {
        self.ask(self.klein.open_computer_audit())
    }

    /// macOS: shows macOS's prompt for Klein Computer's Accessibility or Screen Recording permission; resolves with whether it is granted.
    pub fn request_computer_permission(
        self,
        permission: &RequestComputerPermissionPermission,
    ) -> Ask<bool> {
        self.ask(self.klein.request_computer_permission(permission))
    }

    /// macOS: opens System Settings at that permission's list.
    pub fn open_computer_privacy(self, permission: &OpenComputerPrivacyPermission) -> Ask<()> {
        self.ask(self.klein.open_computer_privacy(permission))
    }

    /// macOS: lets agents act again on an app Klein suspended (`pid`), or on every one.
    pub fn resume_computer_app(self, pid: Option<f64>) -> Ask<()> {
        self.ask(self.klein.resume_computer_app(pid))
    }

    /// The chat's recent actions, for a pane that (re)opens.
    pub fn paired_computer_view(
        self,
        chat_id: &str,
        machine: &str,
        viewer: &str,
        action: &PairedComputerViewAction,
    ) -> Ask<PairedComputerViewAnswer> {
        self.ask(
            self.klein
                .paired_computer_view(chat_id, machine, viewer, action),
        )
    }

    pub fn end_paired_computer(self, chat_id: &str, machine: &str) -> Ask<()> {
        self.ask(self.klein.end_paired_computer(chat_id, machine))
    }

    pub fn paired_computer_preview(self, chat_id: &str, machine: &str) -> Ask<Option<String>> {
        self.ask(self.klein.paired_computer_preview(chat_id, machine))
    }

    pub fn computer_log(self, chat_id: &str) -> Ask<Vec<ComputerAction>> {
        self.ask(self.klein.computer_log(chat_id))
    }

    /// Pause holds the agent's next step; resumeComputer lets it go on.
    pub fn pause_computer(self, chat_id: &str) -> Ask<()> {
        self.ask(self.klein.pause_computer(chat_id))
    }

    /// Answers a card that is not on screen here: its chat hears it from the service.
    pub fn answer_computer(self, prompt_id: &str, answer: &PromptAnswer) -> Ask<()> {
        self.ask(self.klein.respond_computer(prompt_id, answer))
    }

    /// The user takes the desktop over where it is shown; `take_over_computer` opens its pane as well.
    pub fn take_over_desktop(self, chat_id: &str) -> Ask<()> {
        self.ask(self.klein.take_over_computer(chat_id))
    }

    /// Gives the desktop back to the agent (answering its handoff card, if one waits).
    pub fn hand_back_computer(self, chat_id: &str) -> Ask<()> {
        self.ask(self.klein.hand_back_computer(chat_id))
    }

    /// Input over a taken-over live view.
    pub fn computer_input(self, chat_id: &str, input: &ComputerInput) {
        self.klein.computer_input(chat_id, input);
    }

    /// While a taken-over live view has focus, Klein's menu shortcuts (⌘W, ⌘T...) go to the agent desktop too.
    pub fn capture_computer_keys(self, capture: bool) {
        self.klein.capture_computer_keys(capture);
    }

    /// Moves the agent desktop onto the user's watch workspace (or `workspace`;
    /// `here`: the one they are on, when they have not chosen one); resolves with it.
    pub fn pop_out_computer(
        self,
        chat_id: &str,
        workspace: Option<f64>,
        here: Option<bool>,
    ) -> Ask<f64> {
        self.ask(self.klein.pop_out_computer(chat_id, workspace, here))
    }

    pub fn send_back_computer(self, chat_id: &str) -> Ask<()> {
        self.ask(self.klein.send_back_computer(chat_id))
    }

    /// Sets the Klein extension's native-messaging host up for the browsers here (Linux).
    pub fn install_computer_browser(self) -> Ask<Option<BrowserOverview>> {
        self.ask(self.klein.install_computer_browser())
    }

    pub fn uninstall_computer_browser(self) -> Ask<Option<BrowserOverview>> {
        self.ask(self.klein.uninstall_computer_browser())
    }

    /// Opens a browser's extensions page, where the user loads the Klein extension.
    pub fn open_browser_extensions(self, browser_id: &str) -> Ask<()> {
        self.ask(self.klein.open_browser_extensions(browser_id))
    }

    /// A card's Show tab: the chat's agent tab, in front in the user's browser.
    pub fn show_computer_tab(self, chat_id: &str, tab: f64) -> Ask<()> {
        self.ask(self.klein.show_computer_tab(chat_id, tab))
    }

    pub fn computer_omarchy(self) -> Ask<ComputerOmarchy> {
        self.ask(self.klein.computer_omarchy())
    }

    /// Adds the stop key to the user's Hyprland bindings (only after they confirmed the lines).
    pub fn add_computer_stop_bind(self) -> Ask<ComputerOmarchy> {
        self.ask(self.klein.add_computer_stop_bind())
    }

    pub fn install_computer_plugin(self) -> Ask<ComputerOmarchy> {
        self.ask(self.klein.install_computer_plugin())
    }

    pub fn about(self) -> Ask<AboutInfo> {
        self.ask(self.klein.about())
    }

    /// Opens an editable GitHub issue in the default browser with the app version and platform.
    pub fn open_issue_draft(self) -> Ask<()> {
        self.ask(self.klein.open_issue_draft())
    }

    /// Opens an unsent draft in the system mail app. No workspace data is passed.
    pub fn open_feedback_draft(self) -> Ask<()> {
        self.ask(self.klein.open_feedback_draft())
    }

    /// Every agent's plan limits and this machine's last 30 days of tokens, for the Usage page.
    pub fn fetch_usage(self) -> Ask<Vec<ProviderUsage>> {
        self.ask(self.klein.fetch_usage())
    }

    /// The same without reading any logs: only how much of each plan is used.
    pub fn fetch_plans(self) -> Ask<Vec<ProviderUsage>> {
        self.ask(self.klein.fetch_plans())
    }

    /// The MCP servers in Settings that don't connect, per agent.
    pub fn mcp_standing(self) -> Ask<Vec<McpStanding>> {
        self.ask(self.klein.mcp_standing())
    }

    /// Checks for an update now; resolves with the outcome.
    pub fn check_for_updates(self) -> Ask<UpdateStatus> {
        self.ask(self.klein.check_for_updates())
    }

    pub fn sites_list(self) -> Ask<Vec<SiteSummary>> {
        self.ask(self.klein.sites_list())
    }

    /// Answers a Klein question card; null skips it.
    pub fn sites_answer(self, id: &str, answers: Option<&Map<Vec<String>>>) -> Ask<()> {
        self.ask(self.klein.sites_answer(id, answers))
    }

    /// Takes it down; the note says what Klein couldn't remove (a GitHub repository without the delete_repo scope).
    pub fn sites_unpublish(self, id: &str) -> Ask<SitesUnpublishAnswer> {
        self.ask(self.klein.sites_unpublish(id))
    }

    /// A new password (or a generated one, with none): every page is encrypted again and republished. Returns the password if Klein made it.
    pub fn sites_change_password(
        self,
        id: &str,
        password: Option<&str>,
    ) -> Ask<SitesChangePasswordAnswer> {
        self.ask(self.klein.sites_change_password(id, password))
    }

    /// The password Klein generated for it, when the keyring keeps it.
    pub fn sites_password(self, id: &str) -> Ask<Option<String>> {
        self.ask(self.klein.sites_password(id))
    }

    pub fn remote_overview(self) -> Ask<RemoteControlOverview> {
        self.ask(self.klein.remote_overview())
    }

    /// Only this window can, and more access is asked for first: nothing remote and no agent tool reaches it.
    pub fn remote_set_access(self, level: &AccessLevel) -> Ask<RemoteControlOverview> {
        self.ask(self.klein.remote_set_access(level))
    }

    /// macOS: shows the system's prompts for the permissions that are missing.
    pub fn remote_request_permissions(self) -> Ask<RemoteControlOverview> {
        self.ask(self.klein.remote_request_permissions())
    }

    /// Ends one device's session, or all of them.
    pub fn remote_stop(self, id: Option<&str>) -> Ask<()> {
        self.ask(self.klein.remote_stop(id))
    }

    /// The screens of paired computers that offer theirs.
    pub fn remote_computers(self) -> Ask<Vec<RemoteComputer>> {
        self.ask(self.klein.remote_computers())
    }

    pub fn remote_open(self, request: &RemoteOpenRequest) -> Ask<()> {
        self.ask(self.klein.remote_open(request))
    }

    pub fn remote_close(self, viewer: &str) {
        self.klein.remote_close(viewer);
    }

    pub fn remote_send(self, viewer: &str, message: &RemoteClientMessage) {
        self.klein.remote_send(viewer, message);
    }

    /// `machines.call("terminal.open", …)`
    pub fn machines_terminal_open(
        self,
        params: &MachineTerminalOpenParams,
    ) -> Ask<MachineTerminalOpenResult> {
        self.ask(self.klein.machines_terminal_open(params))
    }

    /// `machines.call("files", …)`
    pub fn machines_files(self, params: &BrowseLocation) -> Ask<MachineFilesResult> {
        self.ask(self.klein.machines_files(params))
    }

    /// `machines.call("file", …)`
    pub fn machines_file(self, params: &BrowseLocation) -> Ask<MachineFileResult> {
        self.ask(self.klein.machines_file(params))
    }

    /// `machines.call("download", …)`
    pub fn machines_download(self, params: &BrowseLocation) -> Ask<Option<String>> {
        self.ask(self.klein.machines_download(params))
    }

    /// `machines.call("snapshot", …)`
    pub fn machines_snapshot(self) -> Ask<MachineSnapshot> {
        self.ask(self.klein.machines_snapshot())
    }

    /// `machines.call("refresh", …)`
    pub fn machines_refresh(self) -> Ask<MachineSnapshot> {
        self.ask(self.klein.machines_refresh())
    }

    /// Where a chat's work could go, and why it couldn't.
    pub fn machines_preview(self, params: &MachinePreviewParams) -> Ask<Vec<MachinePreviewResult>> {
        self.ask(self.klein.machines_preview(params))
    }

    /// Ask again about a project's files that look like secrets.
    pub fn machines_forget_secrets(
        self,
        params: &MachineForgetSecretsParams,
    ) -> Ask<MachineSnapshot> {
        self.ask(self.klein.machines_forget_secrets(params))
    }

    /// `machines.call("job", …)`
    pub fn machines_job(self, params: &MachineJobParams) -> Ask<CommandResult> {
        self.ask(self.klein.machines_job(params))
    }

    /// `machines.call("artifact", …)`
    pub fn machines_artifact(self, params: &MachineArtifactParams) -> Ask<Option<String>> {
        self.ask(self.klein.machines_artifact(params))
    }

    /// `machines.call("review", …)`
    pub fn machines_review(self, params: &MachineReviewParams) -> Ask<MachineReviewResult> {
        self.ask(self.klein.machines_review(params))
    }

    /// `machines.call("apply", …)`
    pub fn machines_apply(self, params: &MachineApplyParams) -> Ask<WorkspaceReview> {
        self.ask(self.klein.machines_apply(params))
    }

    /// `machines.call("discard", …)`
    pub fn machines_discard(self, params: &MachineDiscardParams) -> Ask<()> {
        self.ask(self.klein.machines_discard(params))
    }

    /// `machines.call("move", …)`
    pub fn machines_move(self, params: &MachineMove) -> Ask<MachineMoveResult> {
        self.ask(self.klein.machines_move(params))
    }

    /// `machines.call("terminal.read", …)`
    pub fn machines_terminal_read(
        self,
        params: &MachineTerminalReadParams,
    ) -> Ask<MachineTerminalReadResult> {
        self.ask(self.klein.machines_terminal_read(params))
    }

    /// `machines.call("terminal.write", …)`
    pub fn machines_terminal_write(self, params: &MachineTerminalWriteParams) -> Ask<Value> {
        self.ask(self.klein.machines_terminal_write(params))
    }

    /// `machines.call("terminal.resize", …)`
    pub fn machines_terminal_resize(self, params: &MachineTerminalResizeParams) -> Ask<Value> {
        self.ask(self.klein.machines_terminal_resize(params))
    }

    /// `machines.call("terminal.close", …)`
    pub fn machines_terminal_close(self, params: &MachineTerminalCloseParams) -> Ask<Value> {
        self.ask(self.klein.machines_terminal_close(params))
    }

    /// Turns a recording into text: one channel at 16 kHz. The samples go as the little-endian bytes of a Float32Array.
    pub fn transcribe(self, samples: &[f32]) -> Ask<String> {
        self.ask(self.klein.transcribe(samples))
    }

    pub fn machines_subscribe(self, heard: impl Fn(MachineSnapshot) + 'static) {
        self.hear_here(Klein::machines_subscribe, heard);
    }

    pub fn accounts_subscribe(self, heard: impl Fn(AccountsUpdate) + 'static) {
        self.hear_here(Klein::accounts_subscribe, heard);
    }

    pub fn panel_browser_on_state(self, heard: impl Fn(PanelBrowserState) + 'static) {
        self.hear_here(Klein::panel_browser_on_state, heard);
    }

    pub fn on_side_event(self, heard: impl Fn(SideEnvelope) + 'static) {
        self.hear_here(Klein::on_side_event, heard);
    }

    /// Pieces of a fetch in flight, each as it's read: a provider's install state, plan or activity.
    pub fn on_usage_update(self, heard: impl Fn(ProviderUsageUpdate) + 'static) {
        self.hear_here(Klein::on_usage_update, heard);
    }

    pub fn on_update_status(self, heard: impl Fn(UpdateStatus) + 'static) {
        self.hear_here(Klein::on_update_status, heard);
    }

    pub fn on_computer_frame(self, heard: impl Fn(ComputerFrame) + 'static) {
        self.hear_here(Klein::on_computer_frame, heard);
    }

    pub fn sites_on_event(self, heard: impl Fn(SitesEvent) + 'static) {
        self.hear_here(Klein::sites_on_event, heard);
    }

    pub fn remote_on_event(self, heard: impl Fn(RemoteEvent) + 'static) {
        self.hear_here(Klein::remote_on_event, heard);
    }

    pub fn remote_on_frame(self, heard: impl Fn(RemoteFrame) + 'static) {
        self.hear_here(Klein::remote_on_frame, heard);
    }
}

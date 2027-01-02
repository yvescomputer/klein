// Written by gen/wire.mjs from ../../../src/shared and src/preload.ts. Change those, then run it again.
#![allow(clippy::too_many_arguments)]

use crate::bridge::{Args, Subscription};
use crate::json::{ById, Bytes, Map};
use crate::klein::{Does, Klein, Method, Reply};
use crate::types::*;
use serde_json::Value;

/// Every method of KleinApi, by its name in preload.ts.
pub const METHODS: &[Method] = &[
    Method {
        name: "machines.call",
        does: Does::Call,
        channel: "machines:call",
    },
    Method {
        name: "machines.subscribe",
        does: Does::Event,
        channel: "klein:machines",
    },
    Method {
        name: "agentSetup.state",
        does: Does::Call,
        channel: "agent-setup:state",
    },
    Method {
        name: "agentSetup.start",
        does: Does::Call,
        channel: "agent-setup:start",
    },
    Method {
        name: "agentSetup.stop",
        does: Does::Call,
        channel: "agent-setup:stop",
    },
    Method {
        name: "agentSetup.subscribe",
        does: Does::Event,
        channel: "klein:agent-setup",
    },
    Method {
        name: "agentSetup.signedIn",
        does: Does::Call,
        channel: "agent-setup:signed-in",
    },
    Method {
        name: "agentSetup.forget",
        does: Does::Call,
        channel: "agent-setup:forget",
    },
    Method {
        name: "accounts.list",
        does: Does::Call,
        channel: "accounts:list",
    },
    Method {
        name: "accounts.standing",
        does: Does::Call,
        channel: "accounts:standing",
    },
    Method {
        name: "accounts.setSwitching",
        does: Does::Call,
        channel: "accounts:set-switching",
    },
    Method {
        name: "accounts.prefer",
        does: Does::Call,
        channel: "accounts:prefer",
    },
    Method {
        name: "accounts.signIn",
        does: Does::Call,
        channel: "accounts:sign-in",
    },
    Method {
        name: "accounts.signingIn",
        does: Does::Call,
        channel: "accounts:signing-in",
    },
    Method {
        name: "accounts.stop",
        does: Does::Call,
        channel: "accounts:stop",
    },
    Method {
        name: "accounts.add",
        does: Does::Call,
        channel: "accounts:add",
    },
    Method {
        name: "accounts.change",
        does: Does::Call,
        channel: "accounts:change",
    },
    Method {
        name: "accounts.remove",
        does: Does::Call,
        channel: "accounts:remove",
    },
    Method {
        name: "accounts.subscribe",
        does: Does::Event,
        channel: "klein:accounts",
    },
    Method {
        name: "bootstrap",
        does: Does::Call,
        channel: "app:bootstrap",
    },
    Method {
        name: "restart",
        does: Does::Call,
        channel: "window:restart",
    },
    Method {
        name: "windowReady",
        does: Does::Call,
        channel: "window:ready",
    },
    Method {
        name: "onSnapshot",
        does: Does::Event,
        channel: "klein:snapshot",
    },
    Method {
        name: "detectProviders",
        does: Does::Call,
        channel: "providers:detect",
    },
    Method {
        name: "probeModels",
        does: Does::Call,
        channel: "providers:models",
    },
    Method {
        name: "addProject",
        does: Does::Call,
        channel: "projects:add",
    },
    Method {
        name: "addRemoteProject",
        does: Does::Call,
        channel: "projects:add-remote",
    },
    Method {
        name: "projectCounterpart",
        does: Does::Call,
        channel: "projects:counterpart",
    },
    Method {
        name: "listServerFolders",
        does: Does::Call,
        channel: "folders:server",
    },
    Method {
        name: "listFolders",
        does: Does::Call,
        channel: "folders:list",
    },
    Method {
        name: "makeFolder",
        does: Does::Call,
        channel: "folders:make",
    },
    Method {
        name: "renameProject",
        does: Does::Call,
        channel: "projects:rename",
    },
    Method {
        name: "recolorProject",
        does: Does::Call,
        channel: "projects:recolor",
    },
    Method {
        name: "pinProject",
        does: Does::Call,
        channel: "projects:pin",
    },
    Method {
        name: "updateProject",
        does: Does::Call,
        channel: "projects:update",
    },
    Method {
        name: "pickFolder",
        does: Does::Call,
        channel: "folders:pick",
    },
    Method {
        name: "pickProjectImage",
        does: Does::Call,
        channel: "projects:pick-image",
    },
    Method {
        name: "removeProject",
        does: Does::Call,
        channel: "projects:delete",
    },
    Method {
        name: "restoreProject",
        does: Does::Call,
        channel: "projects:restore",
    },
    Method {
        name: "projectAvatar",
        does: Does::Call,
        channel: "projects:avatar",
    },
    Method {
        name: "projectSetup",
        does: Does::Call,
        channel: "projects:setup",
    },
    Method {
        name: "saveProjectSetup",
        does: Does::Call,
        channel: "projects:save-setup",
    },
    Method {
        name: "listOrphanWorktrees",
        does: Does::Call,
        channel: "worktrees:orphans",
    },
    Method {
        name: "removeOrphanWorktree",
        does: Does::Call,
        channel: "worktrees:remove-orphan",
    },
    Method {
        name: "runWorktreeSetup",
        does: Does::Call,
        channel: "worktrees:run-setup",
    },
    Method {
        name: "listChats",
        does: Does::Call,
        channel: "chats:list",
    },
    Method {
        name: "searchChats",
        does: Does::Call,
        channel: "chats:search",
    },
    Method {
        name: "earlierPrompts",
        does: Does::Call,
        channel: "chats:earlier-prompts",
    },
    Method {
        name: "listImportableChats",
        does: Does::Call,
        channel: "chats:importable",
    },
    Method {
        name: "importChats",
        does: Does::Call,
        channel: "chats:import",
    },
    Method {
        name: "renameChat",
        does: Does::Call,
        channel: "chats:rename",
    },
    Method {
        name: "pinChat",
        does: Does::Call,
        channel: "chats:pin",
    },
    Method {
        name: "archiveChat",
        does: Does::Call,
        channel: "chats:archive",
    },
    Method {
        name: "promoteThread",
        does: Does::Call,
        channel: "chats:promote-thread",
    },
    Method {
        name: "moveChatToProject",
        does: Does::Call,
        channel: "chats:move-project",
    },
    Method {
        name: "threadReply",
        does: Does::Call,
        channel: "threads:reply",
    },
    Method {
        name: "deleteChat",
        does: Does::Call,
        channel: "chats:delete",
    },
    Method {
        name: "addServer",
        does: Does::Call,
        channel: "servers:add",
    },
    Method {
        name: "pairWithCode",
        does: Does::Call,
        channel: "servers:pair-code",
    },
    Method {
        name: "discoverTailscalePeers",
        does: Does::Call,
        channel: "servers:discover-tailscale",
    },
    Method {
        name: "remoteWorkspace",
        does: Does::Call,
        channel: "servers:workspace",
    },
    Method {
        name: "openRemoteSession",
        does: Does::Call,
        channel: "servers:open-hosted",
    },
    Method {
        name: "updateServer",
        does: Does::Call,
        channel: "servers:update",
    },
    Method {
        name: "removeServer",
        does: Does::Call,
        channel: "servers:remove",
    },
    Method {
        name: "reconnectServer",
        does: Does::Call,
        channel: "servers:reconnect",
    },
    Method {
        name: "mcpHost",
        does: Does::Call,
        channel: "servers:mcp",
    },
    Method {
        name: "connectMobile",
        does: Does::Call,
        channel: "mobile:pairing",
    },
    Method {
        name: "refreshMobilePairCode",
        does: Does::Call,
        channel: "mobile:refresh-code",
    },
    Method {
        name: "stopMobile",
        does: Does::Call,
        channel: "mobile:stop",
    },
    Method {
        name: "revokeMobileDevices",
        does: Does::Call,
        channel: "mobile:revoke",
    },
    Method {
        name: "saveSettings",
        does: Does::Call,
        channel: "settings:save",
    },
    Method {
        name: "analyticsLink",
        does: Does::Call,
        channel: "analytics:link",
    },
    Method {
        name: "patchSettings",
        does: Does::Call,
        channel: "settings:patch",
    },
    Method {
        name: "searchWallhaven",
        does: Does::Call,
        channel: "backdrops:search",
    },
    Method {
        name: "listBackdrops",
        does: Does::Call,
        channel: "backdrops:list",
    },
    Method {
        name: "openThemesFolder",
        does: Does::Call,
        channel: "themes:open-folder",
    },
    Method {
        name: "exportChatHistory",
        does: Does::Call,
        channel: "history:export",
    },
    Method {
        name: "restoreChatHistory",
        does: Does::Call,
        channel: "history:restore",
    },
    Method {
        name: "listPets",
        does: Does::Call,
        channel: "pets:list",
    },
    Method {
        name: "readPetSheet",
        does: Does::Call,
        channel: "pets:sheet",
    },
    Method {
        name: "importPet",
        does: Does::Call,
        channel: "pets:import",
    },
    Method {
        name: "removePet",
        does: Does::Call,
        channel: "pets:remove",
    },
    Method {
        name: "openPetsFolder",
        does: Does::Call,
        channel: "pets:open-folder",
    },
    Method {
        name: "preparePetHatch",
        does: Does::Call,
        channel: "pets:hatch",
    },
    Method {
        name: "previewWallhaven",
        does: Does::Call,
        channel: "backdrops:preview",
    },
    Method {
        name: "starWallhaven",
        does: Does::Call,
        channel: "backdrops:star",
    },
    Method {
        name: "importBackdrop",
        does: Does::Call,
        channel: "backdrops:import",
    },
    Method {
        name: "removeBackdrop",
        does: Does::Call,
        channel: "backdrops:remove",
    },
    Method {
        name: "readBackdrop",
        does: Does::Call,
        channel: "backdrops:read",
    },
    Method {
        name: "saveBackdropThumb",
        does: Does::Call,
        channel: "backdrops:thumb",
    },
    Method {
        name: "startSession",
        does: Does::Call,
        channel: "session:start",
    },
    Method {
        name: "warmSession",
        does: Does::Call,
        channel: "session:warm",
    },
    Method {
        name: "startAndPrompt",
        does: Does::Call,
        channel: "session:start-and-prompt",
    },
    Method {
        name: "prepareDictation",
        does: Does::Call,
        channel: "dictation:prepare",
    },
    Method {
        name: "transcribe",
        does: Does::Call,
        channel: "dictation:transcribe",
    },
    Method {
        name: "setDictationRecording",
        does: Does::Send,
        channel: "dictation:recording",
    },
    Method {
        name: "cancelDictation",
        does: Does::Send,
        channel: "dictation:cancel",
    },
    Method {
        name: "pickAttachments",
        does: Does::Call,
        channel: "attachments:pick",
    },
    Method {
        name: "stageAttachment",
        does: Does::Call,
        channel: "attachments:stage",
    },
    Method {
        name: "importAttachments",
        does: Does::Call,
        channel: "attachments:import",
    },
    Method {
        name: "adoptAttachments",
        does: Does::Call,
        channel: "attachments:adopt",
    },
    Method {
        name: "discardAttachment",
        does: Does::Call,
        channel: "attachments:discard",
    },
    Method {
        name: "copyAttachments",
        does: Does::Call,
        channel: "attachments:copy",
    },
    Method {
        name: "prompt",
        does: Does::Call,
        channel: "session:prompt",
    },
    Method {
        name: "retry",
        does: Does::Call,
        channel: "session:retry",
    },
    Method {
        name: "cancelQueued",
        does: Does::Call,
        channel: "session:cancel-queued",
    },
    Method {
        name: "holdQueued",
        does: Does::Call,
        channel: "session:hold-queued",
    },
    Method {
        name: "replaceQueued",
        does: Does::Call,
        channel: "session:replace-queued",
    },
    Method {
        name: "editQueued",
        does: Does::Call,
        channel: "session:edit-queued",
    },
    Method {
        name: "steerQueued",
        does: Does::Call,
        channel: "session:steer-queued",
    },
    Method {
        name: "interrupt",
        does: Does::Call,
        channel: "session:interrupt",
    },
    Method {
        name: "closeSession",
        does: Does::Call,
        channel: "session:close",
    },
    Method {
        name: "releaseSession",
        does: Does::Call,
        channel: "session:release",
    },
    Method {
        name: "setPermissionMode",
        does: Does::Call,
        channel: "session:set-mode",
    },
    Method {
        name: "setAccount",
        does: Does::Call,
        channel: "session:set-account",
    },
    Method {
        name: "continueWith",
        does: Does::Call,
        channel: "session:continue-with",
    },
    Method {
        name: "setModel",
        does: Does::Call,
        channel: "session:set-model",
    },
    Method {
        name: "listModels",
        does: Does::Call,
        channel: "session:list-models",
    },
    Method {
        name: "respondPermission",
        does: Does::Call,
        channel: "permission:respond",
    },
    Method {
        name: "allowInProject",
        does: Does::Call,
        channel: "permission:allow-in-project",
    },
    Method {
        name: "saveDraft",
        does: Does::Call,
        channel: "draft:save",
    },
    Method {
        name: "saveTimeline",
        does: Does::Call,
        channel: "timeline:save",
    },
    Method {
        name: "changeTimeline",
        does: Does::Call,
        channel: "timeline:change",
    },
    Method {
        name: "timelineBodies",
        does: Does::Call,
        channel: "timeline:bodies",
    },
    Method {
        name: "summarizeReply",
        does: Does::Call,
        channel: "reply:summarize",
    },
    Method {
        name: "suggestFollowUp",
        does: Does::Call,
        channel: "reply:suggest",
    },
    Method {
        name: "chatHistory",
        does: Does::Call,
        channel: "chats:history",
    },
    Method {
        name: "forkChat",
        does: Does::Call,
        channel: "chats:fork",
    },
    Method {
        name: "openSide",
        does: Does::Call,
        channel: "side:open",
    },
    Method {
        name: "askSide",
        does: Does::Call,
        channel: "side:ask",
    },
    Method {
        name: "stopSide",
        does: Does::Call,
        channel: "side:stop",
    },
    Method {
        name: "closeSide",
        does: Does::Call,
        channel: "side:close",
    },
    Method {
        name: "planRestore",
        does: Does::Call,
        channel: "checkpoints:plan",
    },
    Method {
        name: "restoreCheckpoint",
        does: Does::Call,
        channel: "checkpoints:restore",
    },
    Method {
        name: "planUndoRestore",
        does: Does::Call,
        channel: "checkpoints:plan-undo",
    },
    Method {
        name: "undoRestore",
        does: Does::Call,
        channel: "checkpoints:undo-restore",
    },
    Method {
        name: "notify",
        does: Does::Call,
        channel: "app:notify",
    },
    Method {
        name: "pendingApprovals",
        does: Does::Call,
        channel: "app:pending-approvals",
    },
    Method {
        name: "gitStatus",
        does: Does::Call,
        channel: "git:status",
    },
    Method {
        name: "gitUncommitted",
        does: Does::Call,
        channel: "git:uncommitted",
    },
    Method {
        name: "gitBranch",
        does: Does::Call,
        channel: "git:branch",
    },
    Method {
        name: "gitDiff",
        does: Does::Call,
        channel: "git:diff",
    },
    Method {
        name: "gitStage",
        does: Does::Call,
        channel: "git:stage",
    },
    Method {
        name: "gitDiscard",
        does: Does::Call,
        channel: "git:discard",
    },
    Method {
        name: "gitCommit",
        does: Does::Call,
        channel: "git:commit",
    },
    Method {
        name: "gitPush",
        does: Does::Call,
        channel: "git:push",
    },
    Method {
        name: "gitCreatePr",
        does: Does::Call,
        channel: "git:pr",
    },
    Method {
        name: "mergeWorktree",
        does: Does::Call,
        channel: "git:merge-worktree",
    },
    Method {
        name: "mergePreview",
        does: Does::Call,
        channel: "git:merge-preview",
    },
    Method {
        name: "listFiles",
        does: Does::Call,
        channel: "files:list",
    },
    Method {
        name: "placeFolders",
        does: Does::Call,
        channel: "files:place-folders",
    },
    Method {
        name: "listAllFiles",
        does: Does::Call,
        channel: "files:all",
    },
    Method {
        name: "readPanelFile",
        does: Does::Call,
        channel: "files:read",
    },
    Method {
        name: "panelBrowser.open",
        does: Does::Call,
        channel: "panel-browser:open",
    },
    Method {
        name: "panelBrowser.place",
        does: Does::Send,
        channel: "panel-browser:place",
    },
    Method {
        name: "panelBrowser.act",
        does: Does::Call,
        channel: "panel-browser:act",
    },
    Method {
        name: "panelBrowser.close",
        does: Does::Send,
        channel: "panel-browser:close",
    },
    Method {
        name: "panelBrowser.onState",
        does: Does::Event,
        channel: "klein:panel-browser",
    },
    Method {
        name: "listCommands",
        does: Does::Call,
        channel: "commands:list",
    },
    Method {
        name: "openInEditor",
        does: Does::Call,
        channel: "open:editor",
    },
    Method {
        name: "openFileLink",
        does: Does::Call,
        channel: "open:file-link",
    },
    Method {
        name: "readToolImage",
        does: Does::Call,
        channel: "files:tool-image",
    },
    Method {
        name: "loadRemoteMedia",
        does: Does::Call,
        channel: "media:load-remote",
    },
    Method {
        name: "readDocument",
        does: Does::Call,
        channel: "documents:read",
    },
    Method {
        name: "listDocuments",
        does: Does::Call,
        channel: "documents:list",
    },
    Method {
        name: "pickDocument",
        does: Does::Call,
        channel: "documents:pick",
    },
    Method {
        name: "vizState",
        does: Does::Call,
        channel: "viz:state",
    },
    Method {
        name: "setVizState",
        does: Does::Call,
        channel: "viz:set-state",
    },
    Method {
        name: "openTerminal",
        does: Does::Call,
        channel: "open:terminal",
    },
    Method {
        name: "runCommand",
        does: Does::Call,
        channel: "run:start",
    },
    Method {
        name: "killRun",
        does: Does::Call,
        channel: "run:kill",
    },
    Method {
        name: "currentRun",
        does: Does::Call,
        channel: "run:current",
    },
    Method {
        name: "clearRun",
        does: Does::Call,
        channel: "run:clear",
    },
    Method {
        name: "liveRunProjects",
        does: Does::Call,
        channel: "run:live",
    },
    Method {
        name: "computerOverview",
        does: Does::Call,
        channel: "computer:overview",
    },
    Method {
        name: "respondComputer",
        does: Does::Call,
        channel: "computer:respond",
    },
    Method {
        name: "stopComputer",
        does: Does::Call,
        channel: "computer:stop",
    },
    Method {
        name: "resumeComputer",
        does: Does::Call,
        channel: "computer:resume",
    },
    Method {
        name: "resetComputerProfile",
        does: Does::Call,
        channel: "computer:reset-profile",
    },
    Method {
        name: "openComputerAudit",
        does: Does::Call,
        channel: "computer:open-audit",
    },
    Method {
        name: "requestComputerPermission",
        does: Does::Call,
        channel: "computer:request-permission",
    },
    Method {
        name: "openComputerPrivacy",
        does: Does::Call,
        channel: "computer:open-privacy",
    },
    Method {
        name: "resumeComputerApp",
        does: Does::Call,
        channel: "computer:resume-app",
    },
    Method {
        name: "watchComputer",
        does: Does::Send,
        channel: "computer:watch",
    },
    Method {
        name: "pairedComputerView",
        does: Does::Call,
        channel: "computer:paired-view",
    },
    Method {
        name: "endPairedComputer",
        does: Does::Call,
        channel: "computer:paired-end",
    },
    Method {
        name: "pairedComputerPreview",
        does: Does::Call,
        channel: "computer:paired-preview",
    },
    Method {
        name: "computerLog",
        does: Does::Call,
        channel: "computer:log",
    },
    Method {
        name: "pauseComputer",
        does: Does::Call,
        channel: "computer:pause",
    },
    Method {
        name: "takeOverComputer",
        does: Does::Call,
        channel: "computer:take-over",
    },
    Method {
        name: "handBackComputer",
        does: Does::Call,
        channel: "computer:hand-back",
    },
    Method {
        name: "computerInput",
        does: Does::Send,
        channel: "computer:input",
    },
    Method {
        name: "captureComputerKeys",
        does: Does::Send,
        channel: "computer:capture-keys",
    },
    Method {
        name: "popOutComputer",
        does: Does::Call,
        channel: "computer:pop-out",
    },
    Method {
        name: "sendBackComputer",
        does: Does::Call,
        channel: "computer:send-back",
    },
    Method {
        name: "installComputerBrowser",
        does: Does::Call,
        channel: "computer:browser-install",
    },
    Method {
        name: "uninstallComputerBrowser",
        does: Does::Call,
        channel: "computer:browser-uninstall",
    },
    Method {
        name: "openBrowserExtensions",
        does: Does::Call,
        channel: "computer:browser-extensions",
    },
    Method {
        name: "showComputerTab",
        does: Does::Call,
        channel: "computer:show-tab",
    },
    Method {
        name: "computerOmarchy",
        does: Does::Call,
        channel: "computer:omarchy",
    },
    Method {
        name: "addComputerStopBind",
        does: Does::Call,
        channel: "computer:add-stop-bind",
    },
    Method {
        name: "installComputerPlugin",
        does: Does::Call,
        channel: "computer:install-plugin",
    },
    Method {
        name: "saveLayout",
        does: Does::Call,
        channel: "layout:save",
    },
    Method {
        name: "installUpdate",
        does: Does::Call,
        channel: "update:install",
    },
    Method {
        name: "installCli",
        does: Does::Call,
        channel: "cli:install",
    },
    Method {
        name: "reload",
        does: Does::Call,
        channel: "window:reload",
    },
    Method {
        name: "about",
        does: Does::Call,
        channel: "app:about",
    },
    Method {
        name: "openIssueDraft",
        does: Does::Call,
        channel: "app:report-issue",
    },
    Method {
        name: "openFeedbackDraft",
        does: Does::Call,
        channel: "app:feedback",
    },
    Method {
        name: "fetchUsage",
        does: Does::Call,
        channel: "usage:fetch",
    },
    Method {
        name: "fetchPlans",
        does: Does::Call,
        channel: "usage:plans",
    },
    Method {
        name: "mcpStanding",
        does: Does::Call,
        channel: "mcp:standing",
    },
    Method {
        name: "checkForUpdates",
        does: Does::Call,
        channel: "update:check",
    },
    Method {
        name: "quit",
        does: Does::Call,
        channel: "app:quit",
    },
    Method {
        name: "onWorkspaceChanged",
        does: Does::Event,
        channel: "klein:workspace",
    },
    Method {
        name: "onEvent",
        does: Does::Event,
        channel: "klein:event",
    },
    Method {
        name: "onEvents",
        does: Does::Event,
        channel: "klein:events",
    },
    Method {
        name: "onSideEvent",
        does: Does::Event,
        channel: "klein:side",
    },
    Method {
        name: "onConnection",
        does: Does::Event,
        channel: "klein:connection",
    },
    Method {
        name: "onRemoteWorkspace",
        does: Does::Event,
        channel: "klein:remote-workspace",
    },
    Method {
        name: "onMobileStatus",
        does: Does::Event,
        channel: "klein:mobile",
    },
    Method {
        name: "onAgentIdle",
        does: Does::Event,
        channel: "klein:agent-idle",
    },
    Method {
        name: "onSessionLost",
        does: Does::Event,
        channel: "klein:session-lost",
    },
    Method {
        name: "onSessionRestored",
        does: Does::Event,
        channel: "klein:session-restored",
    },
    Method {
        name: "onMenuCommand",
        does: Does::Event,
        channel: "klein:menu",
    },
    Method {
        name: "onUpdateReady",
        does: Does::Event,
        channel: "klein:update",
    },
    Method {
        name: "onUsageUpdate",
        does: Does::Event,
        channel: "klein:usage",
    },
    Method {
        name: "onUpdateStatus",
        does: Does::Event,
        channel: "klein:update-status",
    },
    Method {
        name: "onThemes",
        does: Does::Event,
        channel: "klein:themes",
    },
    Method {
        name: "onPets",
        does: Does::Event,
        channel: "klein:pets",
    },
    Method {
        name: "onTurnChanges",
        does: Does::Event,
        channel: "klein:turn-changes",
    },
    Method {
        name: "onFocusTab",
        does: Does::Event,
        channel: "klein:focus-tab",
    },
    Method {
        name: "onChatTitle",
        does: Does::Event,
        channel: "klein:chat-title",
    },
    Method {
        name: "onStoreError",
        does: Does::Event,
        channel: "klein:store-error",
    },
    Method {
        name: "onFlush",
        does: Does::Event,
        channel: "klein:flush",
    },
    Method {
        name: "onOpenProjects",
        does: Does::Event,
        channel: "klein:open-projects",
    },
    Method {
        name: "onOpenChat",
        does: Does::Event,
        channel: "klein:open-chat",
    },
    Method {
        name: "onThreadRequest",
        does: Does::Event,
        channel: "klein:thread-request",
    },
    Method {
        name: "onThreadReport",
        does: Does::Event,
        channel: "klein:thread-report",
    },
    Method {
        name: "onRunOutput",
        does: Does::Event,
        channel: "klein:run",
    },
    Method {
        name: "onComputer",
        does: Does::Event,
        channel: "klein:computer",
    },
    Method {
        name: "onComputerFrame",
        does: Does::Event,
        channel: "klein:computer-frame",
    },
    Method {
        name: "onRunStarted",
        does: Does::Event,
        channel: "klein:run-started",
    },
    Method {
        name: "onChatChanged",
        does: Does::Event,
        channel: "klein:chat-changed",
    },
    Method {
        name: "onSettingsChanged",
        does: Does::Event,
        channel: "klein:settings",
    },
    Method {
        name: "sites.list",
        does: Does::Call,
        channel: "sites:list",
    },
    Method {
        name: "sites.answer",
        does: Does::Call,
        channel: "sites:answer",
    },
    Method {
        name: "sites.unpublish",
        does: Does::Call,
        channel: "sites:unpublish",
    },
    Method {
        name: "sites.changePassword",
        does: Does::Call,
        channel: "sites:change-password",
    },
    Method {
        name: "sites.password",
        does: Does::Call,
        channel: "sites:password",
    },
    Method {
        name: "sites.onEvent",
        does: Does::Event,
        channel: "klein:sites",
    },
    Method {
        name: "remote.overview",
        does: Does::Call,
        channel: "remote:overview",
    },
    Method {
        name: "remote.setAccess",
        does: Does::Call,
        channel: "remote:set-access",
    },
    Method {
        name: "remote.requestPermissions",
        does: Does::Call,
        channel: "remote:permissions",
    },
    Method {
        name: "remote.stop",
        does: Does::Call,
        channel: "remote:stop",
    },
    Method {
        name: "remote.computers",
        does: Does::Call,
        channel: "remote:computers",
    },
    Method {
        name: "remote.open",
        does: Does::Call,
        channel: "remote:open",
    },
    Method {
        name: "remote.close",
        does: Does::Send,
        channel: "remote:close",
    },
    Method {
        name: "remote.send",
        does: Does::Send,
        channel: "remote:send",
    },
    Method {
        name: "remote.onEvent",
        does: Does::Event,
        channel: "klein:remote",
    },
    Method {
        name: "remote.onFrame",
        does: Does::Event,
        channel: "klein:remote-frame",
    },
    Method {
        name: "checklists.get",
        does: Does::Call,
        channel: "checklist:get",
    },
    Method {
        name: "checklists.set",
        does: Does::Call,
        channel: "checklist:set",
    },
    Method {
        name: "checklists.setTitle",
        does: Does::Call,
        channel: "checklist:set-title",
    },
    Method {
        name: "checklists.setAutoTrack",
        does: Does::Call,
        channel: "checklist:auto-track",
    },
    Method {
        name: "checklists.addItem",
        does: Does::Call,
        channel: "checklist:add-item",
    },
    Method {
        name: "checklists.updateItem",
        does: Does::Call,
        channel: "checklist:update-item",
    },
    Method {
        name: "checklists.toggleItem",
        does: Does::Call,
        channel: "checklist:toggle-item",
    },
    Method {
        name: "checklists.removeItem",
        does: Does::Call,
        channel: "checklist:remove-item",
    },
    Method {
        name: "checklists.reorder",
        does: Does::Call,
        channel: "checklist:reorder",
    },
    Method {
        name: "checklists.importMarkdown",
        does: Does::Call,
        channel: "checklist:import-markdown",
    },
    Method {
        name: "checklists.clear",
        does: Does::Call,
        channel: "checklist:clear",
    },
    Method {
        name: "checklists.clone",
        does: Does::Call,
        channel: "checklist:clone",
    },
    Method {
        name: "checklists.adopt",
        does: Does::Call,
        channel: "checklist:adopt",
    },
    Method {
        name: "checklists.onChange",
        does: Does::Event,
        channel: "klein:checklist",
    },
];

impl Klein {
    pub fn machines_subscribe(
        &self,
        listener: impl Fn(MachineSnapshot) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:machines", listener)
    }

    pub fn agent_setup_state(&self) -> Reply<Option<AgentSetupState>> {
        self.ask("agent-setup:state", Args::new())
    }

    /// Runs the command that was confirmed; refuses one that isn't what Klein would run.
    pub fn agent_setup_start(&self, request: &AgentSetupRequest) -> Reply<()> {
        self.ask_done("agent-setup:start", Args::new().with(request))
    }

    pub fn agent_setup_stop(&self) -> Reply<()> {
        self.ask_done("agent-setup:stop", Args::new())
    }

    pub fn agent_setup_subscribe(
        &self,
        listener: impl Fn(AgentSetupState) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:agent-setup", listener)
    }

    /// Asks an agent that detection can't tell about. Undefined when it won't say.
    pub fn agent_setup_signed_in(&self, provider: &ProviderId) -> Reply<Option<bool>> {
        self.ask(
            "agent-setup:signed-in",
            Args::new().object(|object| object.put("provider", provider)),
        )
    }

    /// Makes the next look for agents a real one, not the answer from a moment ago.
    pub fn agent_setup_forget(&self) -> Reply<()> {
        self.ask_done("agent-setup:forget", Args::new())
    }

    /// Every account of a provider, its own sign-in first, and how each stands. Starts nothing and uses no quota.
    pub fn accounts_list(&self, provider: &ProviderId) -> Reply<Vec<ProviderAccountStatus>> {
        self.ask(
            "accounts:list",
            Args::new().object(|object| object.put("provider", provider)),
        )
    }

    /// The same at once, without asking who is signed in.
    pub fn accounts_standing(&self, provider: &ProviderId) -> Reply<AccountsStanding> {
        self.ask(
            "accounts:standing",
            Args::new().object(|object| object.put("provider", provider)),
        )
    }

    pub fn accounts_set_switching(&self, switching: &AccountSwitching) -> Reply<()> {
        self.ask_done(
            "accounts:set-switching",
            Args::new().object(|object| object.put("switching", switching)),
        )
    }

    /// The account chats run on, but for those with one picked in them.
    pub fn accounts_prefer(&self, provider: &ProviderId, id: &str) -> Reply<()> {
        self.ask_done(
            "accounts:prefer",
            Args::new().object(|object| object.put("provider", provider).put("id", id)),
        )
    }

    /// Signs in to one more account, or again to the one named. Resolves once it is usable; undefined when stopped.
    pub fn accounts_sign_in(
        &self,
        provider: &ProviderId,
        id: Option<&str>,
    ) -> Reply<Option<ProviderAccountStatus>> {
        self.ask(
            "accounts:sign-in",
            Args::new().object(|object| object.put("provider", provider).put_some("id", id)),
        )
    }

    pub fn accounts_signing_in(&self) -> Reply<Option<AccountSignIn>> {
        self.ask("accounts:signing-in", Args::new())
    }

    pub fn accounts_stop(&self) -> Reply<()> {
        self.ask_done("accounts:stop", Args::new())
    }

    /// One that uses a key, or a profile of the user's own.
    pub fn accounts_add(&self, input: &AddProviderAccount) -> Reply<()> {
        self.ask_done("accounts:add", Args::new().with(input))
    }

    pub fn accounts_change(
        &self,
        provider: &ProviderId,
        id: &str,
        change: &ProviderAccountChange,
    ) -> Reply<()> {
        self.ask_done(
            "accounts:change",
            Args::new().object(|object| {
                object
                    .put("provider", provider)
                    .put("id", id)
                    .put("change", change)
            }),
        )
    }

    pub fn accounts_remove(&self, provider: &ProviderId, id: &str) -> Reply<()> {
        self.ask_done(
            "accounts:remove",
            Args::new().object(|object| object.put("provider", provider).put("id", id)),
        )
    }

    pub fn accounts_subscribe(
        &self,
        listener: impl Fn(AccountsUpdate) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:accounts", listener)
    }

    pub fn bootstrap(&self) -> Reply<Bootstrap> {
        self.ask("app:bootstrap", Args::new())
    }

    pub fn restart(&self) -> Reply<()> {
        self.ask_done("window:restart", Args::new())
    }

    pub fn window_ready(&self) -> Reply<()> {
        self.ask_done("window:ready", Args::new())
    }

    pub fn detect_providers(&self, connection_id: &str) -> Reply<Vec<ProviderStatus>> {
        self.ask(
            "providers:detect",
            Args::new().object(|object| object.put("connectionId", connection_id)),
        )
    }

    /// An agent's models before any chat with it exists, from a short-lived probe session.
    pub fn probe_models(
        &self,
        connection_id: &str,
        provider: &ProviderId,
        project_id: &str,
    ) -> Reply<ProviderModels> {
        self.ask(
            "providers:models",
            Args::new().object(|object| {
                object
                    .put("connectionId", connection_id)
                    .put("provider", provider)
                    .put("projectId", project_id)
            }),
        )
    }

    /// Opens a folder picker; returns the project for the chosen directory.
    pub fn add_project(&self) -> Reply<Option<Project>> {
        self.ask("projects:add", Args::new())
    }

    /// Registers a folder on a remote connection (picked in the in-app browser) as a project.
    pub fn add_remote_project(&self, connection_id: &str, path: &str) -> Reply<Project> {
        self.ask(
            "projects:add-remote",
            Args::new()
                .object(|object| object.put("connectionId", connection_id).put("path", path)),
        )
    }

    /// The same repository, in a folder of the same name, among the folders
    /// `connectionId` offers (added as a project there); null when it has none.
    pub fn project_counterpart(
        &self,
        project_id: &str,
        connection_id: &str,
    ) -> Reply<Option<Project>> {
        self.ask(
            "projects:counterpart",
            Args::new().object(|object| {
                object
                    .put("projectId", project_id)
                    .put("connectionId", connection_id)
            }),
        )
    }

    /// Folders a remote connection offers for new chats (projects.list); empty for this computer.
    pub fn list_server_folders(&self, connection_id: &str) -> Reply<Vec<ServerFolder>> {
        self.ask(
            "folders:server",
            Args::new().object(|object| object.put("connectionId", connection_id)),
        )
    }

    /// A remote connection's subfolders of `path` (default: its home, or its projects).
    pub fn list_folders(&self, connection_id: &str, path: Option<&str>) -> Reply<FolderListing> {
        self.ask(
            "folders:list",
            Args::new().object(|object| {
                object
                    .put("connectionId", connection_id)
                    .put_some("path", path)
            }),
        )
    }

    /// Creates `name` inside `parent` on a remote connection; returns the new folder's path.
    pub fn make_folder(&self, connection_id: &str, parent: &str, name: &str) -> Reply<String> {
        self.ask(
            "folders:make",
            Args::new().object(|object| {
                object
                    .put("connectionId", connection_id)
                    .put("parent", parent)
                    .put("name", name)
            }),
        )
    }

    pub fn rename_project(&self, id: &str, name: &str) -> Reply<()> {
        self.ask_done(
            "projects:rename",
            Args::new().object(|object| object.put("id", id).put("name", name)),
        )
    }

    pub fn recolor_project(&self, id: &str, color: &ProjectColor) -> Reply<()> {
        self.ask_done(
            "projects:recolor",
            Args::new().object(|object| object.put("id", id).put("color", color)),
        )
    }

    pub fn pin_project(&self, id: &str, pinned: bool) -> Reply<()> {
        self.ask_done(
            "projects:pin",
            Args::new().object(|object| object.put("id", id).put("pinned", pinned)),
        )
    }

    /// Saves what the project settings changed; returns the project as it now is.
    pub fn update_project(&self, id: &str, changes: &ProjectChanges) -> Reply<Project> {
        self.ask(
            "projects:update",
            Args::new().object(|object| object.put("id", id).put("changes", changes)),
        )
    }

    /// Opens a folder picker on this computer; the chosen folder's path, or null.
    pub fn pick_folder(&self) -> Reply<Option<String>> {
        self.ask("folders:pick", Args::new())
    }

    /// Opens an image picker; the chosen image scaled to an icon, as a data URL, or null.
    pub fn pick_project_image(&self) -> Reply<Option<String>> {
        self.ask("projects:pick-image", Args::new())
    }

    /// Takes the project out of the lists, stops its agents and archives its chats. Nothing is deleted.
    pub fn remove_project(&self, id: &str) -> Reply<()> {
        self.ask_done(
            "projects:delete",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// A removed project back, with the chats its removal archived; null when there is no such project.
    pub fn restore_project(&self, id: &str) -> Reply<Option<Project>> {
        self.ask(
            "projects:restore",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// The project's automatic icon, the GitHub avatar of its `origin` owner, as
    /// a data URL; with `file`, the image icon kept under that name. Null when
    /// there isn't one.
    pub fn project_avatar(&self, id: &str, file: Option<&str>) -> Reply<Option<String>> {
        self.ask(
            "projects:avatar",
            Args::new().object(|object| object.put("id", id).put_some("file", file)),
        )
    }

    /// How the project's new worktrees are set up: its own settings, the repository's file, and the result.
    pub fn project_setup(&self, id: &str) -> Reply<ProjectSetupInfo> {
        self.ask(
            "projects:setup",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// Set the project's own worktree setup; null goes back to the repository's
    /// file (or the default). `allowed` is the file's command to let run (null
    /// takes that back); left out, it stays as it was.
    pub fn save_project_setup(
        &self,
        id: &str,
        setup: Option<&WorktreeSetup>,
        allowed: Option<Option<&str>>,
    ) -> Reply<ProjectSetupInfo> {
        self.ask(
            "projects:save-setup",
            Args::new().object(|object| {
                object
                    .put("id", id)
                    .put("setup", setup)
                    .put_some("allowed", allowed)
            }),
        )
    }

    /// Worktrees Klein made that nothing uses any more.
    pub fn list_orphan_worktrees(&self) -> Reply<Vec<OrphanWorktree>> {
        self.ask("worktrees:orphans", Args::new())
    }

    /// Remove an orphaned worktree and its branch. Without `force` it refuses
    /// one with uncommitted work or unmerged commits, which `force` throws away.
    pub fn remove_orphan_worktree(&self, path: &str, force: bool) -> Reply<()> {
        self.ask_done(
            "worktrees:remove-orphan",
            Args::new().object(|object| object.put("path", path).put("force", force)),
        )
    }

    /// Start a worktree chat's setup command as its project's setup has it now
    /// (a repository command just allowed, say), in the Run panel's slot for
    /// the worktree. Nothing to run says so with no `command`.
    pub fn run_worktree_setup(&self, chat_id: &str) -> Reply<RunWorktreeSetupAnswer> {
        self.ask(
            "worktrees:run-setup",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    pub fn list_chats(&self) -> Reply<Vec<ChatSummary>> {
        self.ask("chats:list", Args::new())
    }

    /// Full-text search over stored transcripts; titles are matched in the renderer.
    pub fn search_chats(&self, query: &str) -> Reply<Vec<ChatSearchHit>> {
        self.ask(
            "chats:search",
            Args::new().object(|object| object.put("query", query)),
        )
    }

    /// What the user typed in the project's chats other than `chatId`, newest first, each text once.
    pub fn earlier_prompts(&self, project_id: &str, chat_id: &str) -> Reply<Vec<EarlierPrompt>> {
        self.ask(
            "chats:earlier-prompts",
            Args::new().object(|object| object.put("projectId", project_id).put("chatId", chat_id)),
        )
    }

    /// Claude Code and Codex chats saved on this computer that Klein can import.
    pub fn list_importable_chats(&self) -> Reply<ImportList> {
        self.ask("chats:importable", Args::new())
    }

    /// Import chats as Klein chats that go on in the same agent session.
    pub fn import_chats(&self, requests: &[ImportRequest]) -> Reply<ImportResult> {
        self.ask(
            "chats:import",
            Args::new().object(|object| object.put("requests", requests)),
        )
    }

    pub fn rename_chat(&self, id: &str, title: &str) -> Reply<()> {
        self.ask_done(
            "chats:rename",
            Args::new().object(|object| object.put("id", id).put("title", title)),
        )
    }

    pub fn pin_chat(&self, id: &str, pinned: bool) -> Reply<()> {
        self.ask_done(
            "chats:pin",
            Args::new().object(|object| object.put("id", id).put("pinned", pinned)),
        )
    }

    /// Archives a chat with its subthreads, or brings them back. An agent at work goes on, and brings its chat back when it is done.
    pub fn archive_chat(&self, id: &str, archived: bool) -> Reply<()> {
        self.ask_done(
            "chats:archive",
            Args::new().object(|object| object.put("id", id).put("archived", archived)),
        )
    }

    /// Makes a subthread a top-level thread of its own: it stops working for the chat that started it.
    pub fn promote_thread(&self, id: &str) -> Reply<()> {
        self.ask_done(
            "chats:promote-thread",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// Moves a project-less local chat (and any project-less subthreads under it) into a local project.
    pub fn move_chat_to_project(&self, id: &str, project_id: &str) -> Reply<MoveChatResult> {
        self.ask(
            "chats:move-project",
            Args::new().object(|object| object.put("id", id).put("projectId", project_id)),
        )
    }

    /// The answer to an agent's thread request (onThreadRequest).
    pub fn thread_reply(&self, id: &str, reply: &ThreadReply) -> Reply<()> {
        self.ask_done(
            "threads:reply",
            Args::new().object(|object| object.put("id", id).put("reply", reply)),
        )
    }

    /// Resolves with notes on anything kept on disk (a worktree with work in it, an unmerged branch).
    pub fn delete_chat(&self, id: &str) -> Reply<Vec<String>> {
        self.ask(
            "chats:delete",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    pub fn add_server(&self, request: &AddServerRequest) -> Reply<ConnectionInfo> {
        self.ask("servers:add", Args::new().with(request))
    }

    /// Exchange a short Tailscale Pair Code (`XXXXX-XXXXX`) for permanent credentials and connect immediately.
    pub fn pair_with_code(&self, code: &str, label: Option<&str>) -> Reply<ConnectionInfo> {
        self.ask(
            "servers:pair-code",
            Args::new().object(|object| object.put("code", code).put_some("label", label)),
        )
    }

    /// Discover online computers on your Tailscale network and probe which ones are running Klein.
    pub fn discover_tailscale_peers(&self) -> Reply<TailscaleDiscovery> {
        self.ask("servers:discover-tailscale", Args::new())
    }

    /// Fetch a remote computer's live projects and sessions, mirroring its own Klein workspace.
    pub fn remote_workspace(&self, connection_id: &str) -> Reply<RemoteWorkspaceSnapshot> {
        self.ask(
            "servers:workspace",
            Args::new().object(|object| object.put("connectionId", connection_id)),
        )
    }

    /// Open (or refresh & open) an existing session hosted on a remote computer.
    pub fn open_remote_session(&self, connection_id: &str, session_id: &str) -> Reply<LinkedChat> {
        self.ask(
            "servers:open-hosted",
            Args::new().object(|object| {
                object
                    .put("connectionId", connection_id)
                    .put("sessionId", session_id)
            }),
        )
    }

    pub fn update_server(&self, request: &UpdateServerRequest) -> Reply<ConnectionInfo> {
        self.ask("servers:update", Args::new().with(request))
    }

    pub fn remove_server(&self, id: &str) -> Reply<()> {
        self.ask_done(
            "servers:remove",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    pub fn reconnect_server(&self, id: &str) -> Reply<()> {
        self.ask_done(
            "servers:reconnect",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// Read or change the MCP endpoint a server hosts, and its API keys. Remote servers only.
    pub fn mcp_host(&self, connection_id: &str, action: &McpHostAction) -> Reply<McpHostResult> {
        self.ask(
            "servers:mcp",
            Args::new().object(|object| {
                object
                    .put("connectionId", connection_id)
                    .put("action", action)
            }),
        )
    }

    /// Starts the embedded Tailscale remote server if needed and returns its QR & Pair Code.
    pub fn connect_mobile(&self) -> Reply<MobilePairing> {
        self.ask("mobile:pairing", Args::new())
    }

    /// Generate a fresh short-lived PC/Mac Pair Code without revoking existing devices.
    pub fn refresh_mobile_pair_code(&self) -> Reply<MobilePairing> {
        self.ask("mobile:refresh-code", Args::new())
    }

    /// Stops the remote server; it stays off across launches until started again.
    pub fn stop_mobile(&self) -> Reply<()> {
        self.ask_done("mobile:stop", Args::new())
    }

    /// Mints a new token, disconnecting every paired device. Returns the new pairing.
    pub fn revoke_mobile_devices(&self) -> Reply<Option<MobilePairing>> {
        self.ask("mobile:revoke", Args::new())
    }

    pub fn save_settings(&self, settings: &Settings) -> Reply<Settings> {
        self.ask("settings:save", Args::new().with(settings))
    }

    pub fn analytics_link(
        &self,
        action: &AnalyticsLinkAction,
        code: Option<&str>,
    ) -> Reply<AnalyticsLinkAnswer> {
        self.ask("analytics:link", Args::new().with(action).with_some(code))
    }

    /// Applies a partial settings update atomically against current settings in main (deep-merges backdrop/pet/computer).
    pub fn patch_settings(&self, patch: &PatchSettingsPatch) -> Reply<Settings> {
        self.ask("settings:patch", Args::new().with(patch))
    }

    pub fn search_wallhaven(&self, request: &WallhavenSearch) -> Reply<WallhavenPage> {
        self.ask("backdrops:search", Args::new().with(request))
    }

    pub fn list_backdrops(&self) -> Reply<Vec<BackdropEntry>> {
        self.ask("backdrops:list", Args::new())
    }

    /// Opens the folder custom theme files go in.
    pub fn open_themes_folder(&self) -> Reply<()> {
        self.ask_done("themes:open-folder", Args::new())
    }

    /// Main process picks the destination. No path or message contents cross IPC.
    pub fn export_chat_history(&self) -> Reply<Option<ExportChatHistoryAnswer>> {
        self.ask("history:export", Args::new())
    }

    pub fn restore_chat_history(&self) -> Reply<Option<f64>> {
        self.ask("history:restore", Args::new())
    }

    /// The pets as last read (bootstrap and onPets carry them too).
    pub fn list_pets(&self) -> Reply<Vec<PetInfo>> {
        self.ask("pets:list", Args::new())
    }

    /// A pet's sprite sheet; null when it's gone or can't be used.
    pub fn read_pet_sheet(&self, id: &str) -> Reply<Option<Bytes>> {
        self.ask(
            "pets:sheet",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// Pick a pet (its folder, pet.json, a zip, or a sheet) into Klein's folder; its id, or null when cancelled.
    pub fn import_pet(&self) -> Reply<Option<String>> {
        self.ask("pets:import", Args::new())
    }

    /// Move one of Klein's pets to the trash.
    pub fn remove_pet(&self, id: &str) -> Reply<()> {
        self.ask_done(
            "pets:remove",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// Opens Klein's pets folder.
    pub fn open_pets_folder(&self) -> Reply<()> {
        self.ask_done("pets:open-folder", Args::new())
    }

    /// A folder for an agent to hatch a new pet in, and what it needs to know to do it.
    pub fn prepare_pet_hatch(&self, name: &str) -> Reply<PetHatch> {
        self.ask(
            "pets:hatch",
            Args::new().object(|object| object.put("name", name)),
        )
    }

    /// Download a wallhaven image to try as the background, without starring it; returns its id.
    pub fn preview_wallhaven(&self, wallpaper: &WallhavenWallpaper) -> Reply<String> {
        self.ask(
            "backdrops:preview",
            Args::new().object(|object| object.put("wallpaper", wallpaper)),
        )
    }

    /// Star a wallhaven image: keep it in the library.
    pub fn star_wallhaven(&self, wallpaper: &WallhavenWallpaper) -> Reply<BackdropEntry> {
        self.ask(
            "backdrops:star",
            Args::new().object(|object| object.put("wallpaper", wallpaper)),
        )
    }

    /// Pick an image from disk into the library; null when the dialog is cancelled.
    pub fn import_backdrop(&self) -> Reply<Option<BackdropEntry>> {
        self.ask("backdrops:import", Args::new())
    }

    /// Unstar: remove from the library.
    pub fn remove_backdrop(&self, id: &str) -> Reply<()> {
        self.ask_done(
            "backdrops:remove",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    pub fn read_backdrop(&self, id: &str) -> Reply<Option<Bytes>> {
        self.ask(
            "backdrops:read",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// Keep a thumbnail the renderer made for a library image the main process can't decode.
    pub fn save_backdrop_thumb(
        &self,
        id: &str,
        jpeg: &Bytes,
        resolution: &str,
    ) -> Reply<Option<BackdropEntry>> {
        self.ask(
            "backdrops:thumb",
            Args::new().object(|object| {
                object
                    .put("id", id)
                    .put("jpeg", jpeg)
                    .put("resolution", resolution)
            }),
        )
    }

    pub fn start_session(&self, request: &StartSessionRequest) -> Reply<StartSessionResult> {
        self.ask("session:start", Args::new().with(request))
    }

    /// Speculatively pre-warm a local or remote provider session while the user types in a draft.
    pub fn warm_session(&self, request: &WarmSessionRequest) -> Reply<bool> {
        self.ask("session:warm", Args::new().with(request))
    }

    /// Start a new session, adopt any draft checklist/attachments, and dispatch its first prompt in one IPC.
    pub fn start_and_prompt(&self, request: &StartAndPromptRequest) -> Reply<StartAndPromptResult> {
        self.ask("session:start-and-prompt", Args::new().with(request))
    }

    pub fn prepare_dictation(&self) -> Reply<()> {
        self.ask_done("dictation:prepare", Args::new())
    }

    pub fn set_dictation_recording(&self, recording: bool) {
        self.tell("dictation:recording", Args::new().with(recording));
    }

    pub fn cancel_dictation(&self) {
        self.tell("dictation:cancel", Args::new());
    }

    pub fn pick_attachments(&self, owner: &AttachmentOwner) -> Reply<Vec<Attachment>> {
        self.ask(
            "attachments:pick",
            Args::new().object(|object| object.put("owner", owner)),
        )
    }

    pub fn stage_attachment(
        &self,
        owner: &AttachmentOwner,
        upload: &AttachmentUpload,
    ) -> Reply<Attachment> {
        self.ask(
            "attachments:stage",
            Args::new().object(|object| object.put("owner", owner).put("upload", upload)),
        )
    }

    /// Copy files a file manager put on the clipboard; absolute local paths only.
    pub fn import_attachments(
        &self,
        owner: &AttachmentOwner,
        paths: &[String],
    ) -> Reply<Vec<Attachment>> {
        self.ask(
            "attachments:import",
            Args::new().object(|object| object.put("owner", owner).put("paths", paths)),
        )
    }

    /// Move a new chat's draft files into the chat its first prompt just started.
    pub fn adopt_attachments(
        &self,
        draft_id: &str,
        session_id: &str,
        attachments: &[Attachment],
    ) -> Reply<Vec<Attachment>> {
        self.ask(
            "attachments:adopt",
            Args::new().object(|object| {
                object
                    .put("draftId", draft_id)
                    .put("sessionId", session_id)
                    .put("attachments", attachments)
            }),
        )
    }

    /// `chatId` is the chat, or the new chat's draft id, the file was staged for.
    pub fn discard_attachment(&self, chat_id: &str, attachment: &Attachment) -> Reply<()> {
        self.ask_done(
            "attachments:discard",
            Args::new()
                .object(|object| object.put("chatId", chat_id).put("attachment", attachment)),
        )
    }

    /// Copies another chat's attachments into this session's chat, staged for its composer.
    pub fn copy_attachments(
        &self,
        session_id: &str,
        attachments: &[Attachment],
    ) -> Reply<Vec<Attachment>> {
        self.ask(
            "attachments:copy",
            Args::new().object(|object| {
                object
                    .put("sessionId", session_id)
                    .put("attachments", attachments)
            }),
        )
    }

    pub fn prompt(&self, session_id: &str, input: &PromptInput) -> Reply<()> {
        self.ask_done(
            "session:prompt",
            Args::new().object(|object| object.put("sessionId", session_id).put("input", input)),
        )
    }

    pub fn retry(
        &self,
        session_id: &str,
        turn_id: &str,
        effort: Option<Option<&ReasoningEffort>>,
        fast_mode: Option<bool>,
    ) -> Reply<()> {
        self.ask_done(
            "session:retry",
            Args::new().object(|object| {
                object
                    .put("sessionId", session_id)
                    .put("turnId", turn_id)
                    .put_some("effort", effort)
                    .put_some("fastMode", fast_mode)
            }),
        )
    }

    pub fn cancel_queued(&self, session_id: &str, turn_id: &str) -> Reply<()> {
        self.ask_done(
            "session:cancel-queued",
            Args::new().object(|object| object.put("sessionId", session_id).put("turnId", turn_id)),
        )
    }

    /// Keeps a queued prompt (and those behind it) from starting while its words
    /// are edited, or lets it go. False when it is no longer queued. Rejects
    /// where the server or background service is too old to.
    pub fn hold_queued(&self, session_id: &str, turn_id: &str, held: bool) -> Reply<bool> {
        self.ask(
            "session:hold-queued",
            Args::new().object(|object| {
                object
                    .put("sessionId", session_id)
                    .put("turnId", turn_id)
                    .put("held", held)
            }),
        )
    }

    /// Gives a queued prompt new words at its place, and lets it go. False when it is no longer queued.
    pub fn replace_queued(
        &self,
        session_id: &str,
        turn_id: &str,
        input: &PromptInput,
    ) -> Reply<bool> {
        self.ask(
            "session:replace-queued",
            Args::new().object(|object| {
                object
                    .put("sessionId", session_id)
                    .put("turnId", turn_id)
                    .put("input", input)
            }),
        )
    }

    /// Takes a queued prompt back to edit where it can't be held: its files are staged again for the
    /// composer, or `problem` says why they couldn't be. Null when its turn
    /// started first.
    pub fn edit_queued(&self, session_id: &str, turn_id: &str) -> Reply<Option<EditQueuedAnswer>> {
        self.ask(
            "session:edit-queued",
            Args::new().object(|object| object.put("sessionId", session_id).put("turnId", turn_id)),
        )
    }

    /// Sends a queued prompt now: into the running turn where the agent can
    /// take it mid-turn, otherwise by stopping that turn so this one runs next.
    /// With `join` it never stops the turn: the prompt stays queued instead.
    /// With nothing running it starts, and the others a Stop left waiting follow.
    /// Returns false when the turn was no longer queued (e.g. already started),
    /// or stays there.
    pub fn steer_queued(&self, session_id: &str, turn_id: &str, join: Option<bool>) -> Reply<bool> {
        self.ask(
            "session:steer-queued",
            Args::new().object(|object| {
                object
                    .put("sessionId", session_id)
                    .put("turnId", turn_id)
                    .put_some("join", join)
            }),
        )
    }

    /// The user's Stop. What is queued stays there until they send something.
    pub fn interrupt(&self, session_id: &str) -> Reply<()> {
        self.ask_done(
            "session:interrupt",
            Args::new().object(|object| object.put("sessionId", session_id)),
        )
    }

    pub fn close_session(&self, session_id: &str) -> Reply<()> {
        self.ask_done(
            "session:close",
            Args::new().object(|object| object.put("sessionId", session_id)),
        )
    }

    /// Answers onAgentIdle. True once an idle agent whose chat the window let go of has ended; false while it still runs.
    pub fn release_session(&self, session_id: &str, agreed: bool) -> Reply<bool> {
        self.ask(
            "session:release",
            Args::new().object(|object| object.put("sessionId", session_id).put("agreed", agreed)),
        )
    }

    pub fn set_permission_mode(&self, session_id: &str, mode: &PermissionMode) -> Reply<()> {
        self.ask_done(
            "session:set-mode",
            Args::new().object(|object| object.put("sessionId", session_id).put("mode", mode)),
        )
    }

    /// Run this chat on another of the provider's accounts from its next message on.
    pub fn set_account(&self, session_id: &str, account: &str) -> Reply<()> {
        self.ask_done(
            "session:set-account",
            Args::new()
                .object(|object| object.put("sessionId", session_id).put("account", account)),
        )
    }

    /// Go on with a turn that stopped at a usage limit, on another account.
    pub fn continue_with(
        &self,
        session_id: &str,
        account: &str,
        turn_id: &str,
        effort: Option<Option<&ReasoningEffort>>,
        fast_mode: Option<bool>,
    ) -> Reply<()> {
        self.ask_done(
            "session:continue-with",
            Args::new().object(|object| {
                object
                    .put("sessionId", session_id)
                    .put("account", account)
                    .put("turnId", turn_id)
                    .put_some("effort", effort)
                    .put_some("fastMode", fast_mode)
            }),
        )
    }

    pub fn set_model(&self, session_id: &str, model: &str) -> Reply<()> {
        self.ask_done(
            "session:set-model",
            Args::new().object(|object| object.put("sessionId", session_id).put("model", model)),
        )
    }

    pub fn list_models(&self, session_id: &str) -> Reply<Vec<ModelInfo>> {
        self.ask(
            "session:list-models",
            Args::new().object(|object| object.put("sessionId", session_id)),
        )
    }

    pub fn respond_permission(
        &self,
        session_id: &str,
        request_id: &str,
        response: &PermissionResponse,
    ) -> Reply<()> {
        self.ask_done(
            "permission:respond",
            Args::new().object(|object| {
                object
                    .put("sessionId", session_id)
                    .put("requestId", request_id)
                    .put("response", response)
            }),
        )
    }

    /// Allow a pending check once, and the same command without asking in this project's chats from now on.
    pub fn allow_in_project(&self, session_id: &str, request_id: &str) -> Reply<()> {
        self.ask_done(
            "permission:allow-in-project",
            Args::new().object(|object| {
                object
                    .put("sessionId", session_id)
                    .put("requestId", request_id)
            }),
        )
    }

    /// Keep an unsent message and its stash; null once there's nothing unsent.
    pub fn save_draft(&self, key: &str, draft: Option<&SavedDraft>) -> Reply<()> {
        self.ask_done(
            "draft:save",
            Args::new().object(|object| object.put("key", key).put("draft", draft)),
        )
    }

    /// Persist a chat's rendered timeline so a restored chat shows its tool calls and diffs.
    pub fn save_timeline(&self, chat_id: &str, timeline: &[Value]) -> Reply<()> {
        self.ask_done(
            "timeline:save",
            Args::new().object(|object| object.put("chatId", chat_id).put("timeline", timeline)),
        )
    }

    /// Persist what changed in a timeline since its rows were read or saved; resolves with the row each sent row is in now.
    pub fn change_timeline(&self, chat_id: &str, change: &TimelineChange) -> Reply<Vec<f64>> {
        self.ask(
            "timeline:change",
            Args::new().object(|object| object.put("chatId", chat_id).put("change", change)),
        )
    }

    /// The long texts cut from saved timeline items, by the ids those give.
    pub fn timeline_bodies(&self, ids: &[f64]) -> Reply<ById<Body>> {
        self.ask(
            "timeline:bodies",
            Args::new().object(|object| object.put("ids", ids)),
        )
    }

    /// Boil a reply down with the text model, on this computer.
    pub fn summarize_reply(&self, text: &str) -> Reply<ReplySummary> {
        self.ask(
            "reply:summarize",
            Args::new().object(|object| object.put("text", text)),
        )
    }

    pub fn suggest_follow_up(&self, prompt: &str, reply: &str) -> Reply<Option<String>> {
        self.ask(
            "reply:suggest",
            Args::new().object(|object| object.put("prompt", prompt).put("reply", reply)),
        )
    }

    /// A stored chat's conversation, read without starting its agent; null when the chat is gone.
    pub fn chat_history(&self, chat_id: &str) -> Reply<Option<ChatHistory>> {
        self.ask(
            "chats:history",
            Args::new().object(|object| object.put("chatId", chat_id).put("light", true)),
        )
    }

    /// Branch a chat into a new one that carries the conversation up to a turn.
    pub fn fork_chat(&self, request: &ForkRequest) -> Reply<ChatSummary> {
        self.ask("chats:fork", Args::new().with(request))
    }

    /// Start a copy of a chat to ask side questions, under the renderer's own id for it.
    pub fn open_side(&self, side_id: &str, chat_id: &str) -> Reply<SideOpened> {
        self.ask(
            "side:open",
            Args::new().object(|object| object.put("sideId", side_id).put("chatId", chat_id)),
        )
    }

    /// Ask the side copy a question; its answer comes as events (`onSideEvent`).
    pub fn ask_side(&self, side_id: &str, text: &str) -> Reply<()> {
        self.ask_done(
            "side:ask",
            Args::new().object(|object| object.put("sideId", side_id).put("text", text)),
        )
    }

    pub fn stop_side(&self, side_id: &str) -> Reply<()> {
        self.ask_done(
            "side:stop",
            Args::new().object(|object| object.put("sideId", side_id)),
        )
    }

    pub fn close_side(&self, side_id: &str) -> Reply<()> {
        self.ask_done(
            "side:close",
            Args::new().object(|object| object.put("sideId", side_id)),
        )
    }

    /// What `restoreCheckpoint` would put back, and what it would overwrite.
    pub fn plan_restore(&self, chat_id: &str, turn_id: &str) -> Reply<RestorePlan> {
        self.ask(
            "checkpoints:plan",
            Args::new().object(|object| object.put("chatId", chat_id).put("turnId", turn_id)),
        )
    }

    /// Put the files the chat changed from `turnId` on back as they were before it started.
    pub fn restore_checkpoint(&self, chat_id: &str, turn_id: &str) -> Reply<()> {
        self.ask_done(
            "checkpoints:restore",
            Args::new().object(|object| object.put("chatId", chat_id).put("turnId", turn_id)),
        )
    }

    /// Files the chat's last restore put back that were edited since; undoing it overwrites them.
    pub fn plan_undo_restore(&self, chat_id: &str) -> Reply<Vec<String>> {
        self.ask(
            "checkpoints:plan-undo",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    /// Undo the chat's last restore, putting those files back as they were before it.
    pub fn undo_restore(&self, chat_id: &str) -> Reply<()> {
        self.ask_done(
            "checkpoints:undo-restore",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    pub fn notify(&self, request: &NotifyRequest) -> Reply<()> {
        self.ask_done("app:notify", Args::new().with(request))
    }

    /// Withdraws the approval notifications for anything not in `approvals`.
    pub fn pending_approvals(&self, approvals: &[PendingApproval]) -> Reply<()> {
        self.ask_done("app:pending-approvals", Args::new().with(approvals))
    }

    /// Git status for the folder a chat runs in (its worktree, or the project).
    pub fn git_status(&self, target: &DirTarget) -> Reply<GitStatus> {
        self.ask(
            "git:status",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    /// Whether a chat's own copy of the files (its worktree) holds uncommitted work; true when git can't tell.
    pub fn git_uncommitted(&self, target: &DirTarget) -> Reply<bool> {
        self.ask(
            "git:uncommitted",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    /// The branch the chat works on and its PR; null when that isn't a git repo or isn't reachable.
    pub fn git_branch(&self, target: &DirTarget) -> Reply<Option<BranchInfo>> {
        self.ask(
            "git:branch",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    /// Working-tree diff against HEAD, untracked files included.
    pub fn git_diff(&self, target: &DirTarget) -> Reply<Vec<FileDiff>> {
        self.ask(
            "git:diff",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    pub fn git_stage(&self, target: &DirTarget, paths: &[String], stage: bool) -> Reply<()> {
        self.ask_done(
            "git:stage",
            Args::new().object(|object| {
                object
                    .put("target", target)
                    .put("paths", paths)
                    .put("stage", stage)
            }),
        )
    }

    pub fn git_discard(&self, target: &DirTarget, paths: &[String]) -> Reply<()> {
        self.ask_done(
            "git:discard",
            Args::new().object(|object| object.put("target", target).put("paths", paths)),
        )
    }

    pub fn git_commit(&self, target: &DirTarget, message: &str, all: bool) -> Reply<()> {
        self.ask_done(
            "git:commit",
            Args::new().object(|object| {
                object
                    .put("target", target)
                    .put("message", message)
                    .put("all", all)
            }),
        )
    }

    /// Pushes the current branch, setting its upstream on first push; returns the branch.
    pub fn git_push(&self, target: &DirTarget) -> Reply<String> {
        self.ask(
            "git:push",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    /// Opens a pull request with `gh`, returning its URL.
    pub fn git_create_pr(&self, target: &DirTarget, title: &str, body: &str) -> Reply<CreatedPr> {
        self.ask(
            "git:pr",
            Args::new().object(|object| {
                object
                    .put("target", target)
                    .put("title", title)
                    .put("body", body)
            }),
        )
    }

    /// Merge a chat's worktree branch into the branch it was cut from.
    pub fn merge_worktree(&self, target: &DirTarget) -> Reply<String> {
        self.ask(
            "git:merge-worktree",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    /// That merge, previewed: the two lanes of commits, and conflicts, without merging.
    pub fn merge_preview(&self, target: &DirTarget) -> Reply<MergePreview> {
        self.ask(
            "git:merge-preview",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    pub fn list_files(&self, target: &DirTarget, query: &str) -> Reply<Vec<FileMatch>> {
        self.ask(
            "files:list",
            Args::new().object(|object| object.put("target", target).put("query", query)),
        )
    }

    /// How a message names folders dropped on it; without a target, the chat has no folder of its own.
    pub fn place_folders(
        &self,
        target: Option<&DirTarget>,
        folders: &[String],
    ) -> Reply<Vec<DroppedFolder>> {
        self.ask(
            "files:place-folders",
            Args::new().object(|object| object.put("target", target).put("paths", folders)),
        )
    }

    /// Every file of the target's folder, for the side panel's Files tree.
    pub fn list_all_files(&self, target: &DirTarget) -> Reply<PanelFileList> {
        self.ask(
            "files:all",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    /// A file inside the target's folder, as text for the side panel's viewer.
    pub fn read_panel_file(&self, target: &DirTarget, path: &str) -> Reply<PanelFile> {
        self.ask(
            "files:read",
            Args::new().object(|object| object.put("target", target).put("path", path)),
        )
    }

    pub fn panel_browser_open(&self, id: &str, url: &str) -> Reply<PanelBrowserState> {
        self.ask(
            "panel-browser:open",
            Args::new().object(|object| object.put("id", id).put("url", url)),
        )
    }

    pub fn panel_browser_place(&self, id: &str, bounds: Option<&PanelBrowserBounds>) {
        self.tell(
            "panel-browser:place",
            Args::new().object(|object| object.put("id", id).put("bounds", bounds)),
        );
    }

    pub fn panel_browser_act(
        &self,
        id: &str,
        action: &PanelBrowserAction,
        url: Option<&str>,
    ) -> Reply<Option<PanelBrowserState>> {
        self.ask(
            "panel-browser:act",
            Args::new().object(|object| {
                object
                    .put("id", id)
                    .put("action", action)
                    .put_some("url", url)
            }),
        )
    }

    pub fn panel_browser_close(&self, id: &str) {
        self.tell(
            "panel-browser:close",
            Args::new().object(|object| object.put("id", id)),
        );
    }

    pub fn panel_browser_on_state(
        &self,
        listener: impl Fn(PanelBrowserState) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:panel-browser", listener)
    }

    pub fn list_commands(&self, project_id: &str) -> Reply<Vec<CustomCommand>> {
        self.ask(
            "commands:list",
            Args::new().object(|object| object.put("projectId", project_id)),
        )
    }

    pub fn open_in_editor(&self, target: &DirTarget, path: Option<&str>) -> Reply<()> {
        self.ask_done(
            "open:editor",
            Args::new().object(|object| object.put("target", target).put_some("path", path)),
        )
    }

    /// A file link in a reply, opened or acted on (see FileLinkAction); a program is never run by it.
    pub fn open_file_link(
        &self,
        target: &DirTarget,
        path: &str,
        action: Option<&FileLinkAction>,
    ) -> Reply<()> {
        self.ask_done(
            "open:file-link",
            Args::new().object(|object| {
                object
                    .put("target", target)
                    .put("path", path)
                    .put_some("action", action)
            }),
        )
    }

    /// An image a tool call read, relative to the chat's folder, on the computer the chat runs on; null unless it's a PNG, JPEG, GIF or WebP.
    pub fn read_tool_image(&self, target: &DirTarget, path: &str) -> Reply<Option<ToolImage>> {
        self.ask(
            "files:tool-image",
            Args::new().object(|object| object.put("target", target).put("path", path)),
        )
    }

    /// Fetches a picture, video or page that a reply of a chat on a paired computer shows, so its
    /// klein-media: or klein-viz: URL works here. False when that computer doesn't have it.
    pub fn load_remote_media(&self, chat_id: &str, id: &str) -> Reply<bool> {
        self.ask(
            "media:load-remote",
            Args::new().object(|object| object.put("chatId", chat_id).put("id", id)),
        )
    }

    /// A PDF or local HTML file for the document pane: absolute, `~/`, or relative to the target's
    /// folder (null target: absolute only).
    pub fn read_document(
        &self,
        target: Option<&DirTarget>,
        path: &str,
    ) -> Reply<ReadDocumentAnswer> {
        self.ask(
            "documents:read",
            Args::new().object(|object| object.put("target", target).put("path", path)),
        )
    }

    /// The documents in the target's folder, relative to it, for the document pane's list.
    pub fn list_documents(&self, target: &DirTarget) -> Reply<Vec<String>> {
        self.ask(
            "documents:list",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    /// A document picked in the system's open dialog; null when cancelled.
    pub fn pick_document(&self) -> Reply<Option<String>> {
        self.ask("documents:pick", Args::new())
    }

    /// What a visualization saved (window.klein.setState), by its frame's URL; null when nothing.
    pub fn viz_state(&self, key: &str) -> Reply<Value> {
        self.ask(
            "viz:state",
            Args::new().object(|object| object.put("key", key)),
        )
    }

    pub fn set_viz_state(&self, key: &str, state: &Value) -> Reply<()> {
        self.ask_done(
            "viz:set-state",
            Args::new().object(|object| object.put("key", key).put("state", state)),
        )
    }

    pub fn open_terminal(&self, target: &DirTarget) -> Reply<()> {
        self.ask_done(
            "open:terminal",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    pub fn run_command(&self, target: &DirTarget, command: &str) -> Reply<String> {
        self.ask(
            "run:start",
            Args::new().object(|object| object.put("target", target).put("command", command)),
        )
    }

    /// Stops a run: SIGTERM first, SIGKILL after a grace period or on a second call.
    pub fn kill_run(&self, run_id: &str) -> Reply<()> {
        self.ask_done(
            "run:kill",
            Args::new().object(|object| object.put("runId", run_id)),
        )
    }

    /// The latest run in the target's folder, if any; it outlives the panel that started it.
    pub fn current_run(&self, target: &DirTarget) -> Reply<Option<RunState>> {
        self.ask(
            "run:current",
            Args::new().object(|object| object.put("target", target)),
        )
    }

    /// Forgets a finished run, so its output doesn't come back.
    pub fn clear_run(&self, run_id: &str) -> Reply<()> {
        self.ask_done(
            "run:clear",
            Args::new().object(|object| object.put("runId", run_id)),
        )
    }

    /// The projects with a Run panel command still running somewhere in them.
    pub fn live_run_projects(&self) -> Reply<Vec<String>> {
        self.ask("run:live", Args::new())
    }

    /// Klein Computer's dependencies, state, apps and profiles, for Settings > Computer.
    pub fn computer_overview(&self) -> Reply<ComputerOverview> {
        self.ask("computer:overview", Args::new())
    }

    /// Answers a computer card.
    pub fn respond_computer(&self, prompt_id: &str, answer: &PromptAnswer) -> Reply<()> {
        self.ask_done(
            "computer:respond",
            Args::new().object(|object| object.put("promptId", prompt_id).put("answer", answer)),
        )
    }

    /// The kill switch: ends every computer call (of one chat, or all) until resumed; `close` also ends the desktops.
    pub fn stop_computer(&self, chat_id: Option<&str>, close: Option<bool>) -> Reply<()> {
        self.ask_done(
            "computer:stop",
            Args::new().object(|object| {
                object
                    .put_some("chatId", chat_id)
                    .put("close", close == Some(true))
            }),
        )
    }

    pub fn resume_computer(&self, chat_id: Option<&str>) -> Reply<()> {
        self.ask_done(
            "computer:resume",
            Args::new().object(|object| object.put_some("chatId", chat_id)),
        )
    }

    /// Deletes an agent profile (the agent's logins and history in that app).
    pub fn reset_computer_profile(&self, profile: &str) -> Reply<()> {
        self.ask_done(
            "computer:reset-profile",
            Args::new().object(|object| object.put("profile", profile)),
        )
    }

    pub fn open_computer_audit(&self) -> Reply<()> {
        self.ask_done("computer:open-audit", Args::new())
    }

    /// macOS: shows macOS's prompt for Klein Computer's Accessibility or Screen Recording permission; resolves with whether it is granted.
    pub fn request_computer_permission(
        &self,
        permission: &RequestComputerPermissionPermission,
    ) -> Reply<bool> {
        self.ask(
            "computer:request-permission",
            Args::new().object(|object| object.put("permission", permission)),
        )
    }

    /// macOS: opens System Settings at that permission's list.
    pub fn open_computer_privacy(&self, permission: &OpenComputerPrivacyPermission) -> Reply<()> {
        self.ask_done(
            "computer:open-privacy",
            Args::new().object(|object| object.put("permission", permission)),
        )
    }

    /// macOS: lets agents act again on an app Klein suspended (`pid`), or on every one.
    pub fn resume_computer_app(&self, pid: Option<f64>) -> Reply<()> {
        self.ask_done(
            "computer:resume-app",
            Args::new().object(|object| object.put_some("pid", pid)),
        )
    }

    /// What the renderer shows of Klein Computer now (undefined: nothing), and which chat is on screen.
    pub fn watch_computer(&self, watch: Option<&ComputerWatch>, active_chat_id: Option<&str>) {
        self.tell(
            "computer:watch",
            Args::new().object(|object| {
                object
                    .put_some("watch", watch)
                    .put_some("activeChatId", active_chat_id)
            }),
        );
    }

    /// The chat's recent actions, for a pane that (re)opens.
    pub fn paired_computer_view(
        &self,
        chat_id: &str,
        machine: &str,
        viewer: &str,
        action: &PairedComputerViewAction,
    ) -> Reply<PairedComputerViewAnswer> {
        self.ask(
            "computer:paired-view",
            Args::new().object(|object| {
                object
                    .put("chatId", chat_id)
                    .put("machine", machine)
                    .put("viewer", viewer)
                    .put("action", action)
            }),
        )
    }

    pub fn end_paired_computer(&self, chat_id: &str, machine: &str) -> Reply<()> {
        self.ask_done(
            "computer:paired-end",
            Args::new().object(|object| object.put("chatId", chat_id).put("machine", machine)),
        )
    }

    pub fn paired_computer_preview(&self, chat_id: &str, machine: &str) -> Reply<Option<String>> {
        self.ask(
            "computer:paired-preview",
            Args::new().object(|object| object.put("chatId", chat_id).put("machine", machine)),
        )
    }

    pub fn computer_log(&self, chat_id: &str) -> Reply<Vec<ComputerAction>> {
        self.ask(
            "computer:log",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    /// Pause holds the agent's next step; resumeComputer lets it go on.
    pub fn pause_computer(&self, chat_id: &str) -> Reply<()> {
        self.ask_done(
            "computer:pause",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    pub fn take_over_computer(&self, chat_id: &str) -> Reply<()> {
        self.ask_done(
            "computer:take-over",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    /// Gives the desktop back to the agent (answering its handoff card, if one waits).
    pub fn hand_back_computer(&self, chat_id: &str) -> Reply<()> {
        self.ask_done(
            "computer:hand-back",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    /// Input over a taken-over live view.
    pub fn computer_input(&self, chat_id: &str, input: &ComputerInput) {
        self.tell(
            "computer:input",
            Args::new().object(|object| object.put("chatId", chat_id).put("input", input)),
        );
    }

    /// While a taken-over live view has focus, Klein's menu shortcuts (⌘W, ⌘T...) go to the agent desktop too.
    pub fn capture_computer_keys(&self, capture: bool) {
        self.tell(
            "computer:capture-keys",
            Args::new().object(|object| object.put("capture", capture)),
        );
    }

    /// Moves the agent desktop onto the user's watch workspace (or `workspace`;
    /// `here`: the one they are on, when they have not chosen one); resolves with it.
    pub fn pop_out_computer(
        &self,
        chat_id: &str,
        workspace: Option<f64>,
        here: Option<bool>,
    ) -> Reply<f64> {
        self.ask(
            "computer:pop-out",
            Args::new().object(|object| {
                object
                    .put("chatId", chat_id)
                    .put_some("workspace", workspace)
                    .put_some("here", here.filter(|on| *on))
            }),
        )
    }

    pub fn send_back_computer(&self, chat_id: &str) -> Reply<()> {
        self.ask_done(
            "computer:send-back",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    /// Sets the Klein extension's native-messaging host up for the browsers here (Linux).
    pub fn install_computer_browser(&self) -> Reply<Option<BrowserOverview>> {
        self.ask("computer:browser-install", Args::new())
    }

    pub fn uninstall_computer_browser(&self) -> Reply<Option<BrowserOverview>> {
        self.ask("computer:browser-uninstall", Args::new())
    }

    /// Opens a browser's extensions page, where the user loads the Klein extension.
    pub fn open_browser_extensions(&self, browser_id: &str) -> Reply<()> {
        self.ask_done(
            "computer:browser-extensions",
            Args::new().object(|object| object.put("browserId", browser_id)),
        )
    }

    /// A card's Show tab: the chat's agent tab, in front in the user's browser.
    pub fn show_computer_tab(&self, chat_id: &str, tab: f64) -> Reply<()> {
        self.ask_done(
            "computer:show-tab",
            Args::new().object(|object| object.put("chatId", chat_id).put("tab", tab)),
        )
    }

    pub fn computer_omarchy(&self) -> Reply<ComputerOmarchy> {
        self.ask("computer:omarchy", Args::new())
    }

    /// Adds the stop key to the user's Hyprland bindings (only after they confirmed the lines).
    pub fn add_computer_stop_bind(&self) -> Reply<ComputerOmarchy> {
        self.ask("computer:add-stop-bind", Args::new())
    }

    pub fn install_computer_plugin(&self) -> Reply<ComputerOmarchy> {
        self.ask("computer:install-plugin", Args::new())
    }

    pub fn save_layout(&self, layout: &Layout) -> Reply<()> {
        self.ask_done("layout:save", Args::new().with(layout))
    }

    /// Winds the app down and restarts into the downloaded update.
    pub fn install_update(&self) -> Reply<()> {
        self.ask_done("update:install", Args::new())
    }

    /// Puts the `klein` command on the user's PATH; says what it did.
    pub fn install_cli(&self) -> Reply<InstallCliAnswer> {
        self.ask("cli:install", Args::new())
    }

    /// Reloads the page; main first stops what the old page's tabs were running.
    pub fn reload(&self) -> Reply<()> {
        self.ask_done("window:reload", Args::new())
    }

    pub fn about(&self) -> Reply<AboutInfo> {
        self.ask("app:about", Args::new())
    }

    /// Opens an editable GitHub issue in the default browser with the app version and platform.
    pub fn open_issue_draft(&self) -> Reply<()> {
        self.ask_done("app:report-issue", Args::new())
    }

    /// Opens an unsent draft in the system mail app. No workspace data is passed.
    pub fn open_feedback_draft(&self) -> Reply<()> {
        self.ask_done("app:feedback", Args::new())
    }

    /// Every agent's plan limits and this machine's last 30 days of tokens, for the Usage page.
    pub fn fetch_usage(&self) -> Reply<Vec<ProviderUsage>> {
        self.ask("usage:fetch", Args::new())
    }

    /// The same without reading any logs: only how much of each plan is used.
    pub fn fetch_plans(&self) -> Reply<Vec<ProviderUsage>> {
        self.ask("usage:plans", Args::new())
    }

    /// The MCP servers in Settings that don't connect, per agent.
    pub fn mcp_standing(&self) -> Reply<Vec<McpStanding>> {
        self.ask("mcp:standing", Args::new())
    }

    /// Checks for an update now; resolves with the outcome.
    pub fn check_for_updates(&self) -> Reply<UpdateStatus> {
        self.ask("update:check", Args::new())
    }

    /// Quits the app, winding sessions down the same way closing the window does.
    pub fn quit(&self) -> Reply<()> {
        self.ask_done("app:quit", Args::new())
    }

    pub fn on_workspace_changed(
        &self,
        listener: impl Fn(WorkspaceChange) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:workspace", listener)
    }

    pub fn on_event(
        &self,
        listener: impl Fn(EventEnvelope) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:event", listener)
    }

    pub fn on_events(
        &self,
        listener: impl Fn(Vec<EventEnvelope>) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:events", listener)
    }

    pub fn on_side_event(
        &self,
        listener: impl Fn(SideEnvelope) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:side", listener)
    }

    pub fn on_connection(
        &self,
        listener: impl Fn(ConnectionInfo) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:connection", listener)
    }

    /// Live push-sync update of a remote computer's projects or sessions.
    pub fn on_remote_workspace(
        &self,
        listener: impl Fn(RemoteWorkspaceUpdate) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:remote-workspace", listener)
    }

    pub fn on_mobile_status(
        &self,
        listener: impl Fn(MobileStatus) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:mobile", listener)
    }

    /// An agent could end (see AgentIdle): let go of its chat and say so with `releaseSession`, or refuse.
    pub fn on_agent_idle(
        &self,
        listener: impl Fn(AgentIdle) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:agent-idle", listener)
    }

    pub fn on_session_lost(
        &self,
        listener: impl Fn(SessionLost) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:session-lost", listener)
    }

    /// A lost remote session was reattached under the same id; it is live again.
    pub fn on_session_restored(
        &self,
        listener: impl Fn(SessionRestored) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:session-restored", listener)
    }

    /// Menu commands: tab shortcuts live in the app menu so macOS doesn't eat ⌘W.
    pub fn on_menu_command(
        &self,
        listener: impl Fn(MenuCommand) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:menu", listener)
    }

    /// A downloaded update is ready; offer a restart.
    pub fn on_update_ready(
        &self,
        listener: impl Fn(UpdateReady) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:update", listener)
    }

    /// Pieces of a fetch in flight, each as it's read: a provider's install state, plan or activity.
    pub fn on_usage_update(
        &self,
        listener: impl Fn(ProviderUsageUpdate) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:usage", listener)
    }

    pub fn on_update_status(
        &self,
        listener: impl Fn(UpdateStatus) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:update-status", listener)
    }

    /// A theme file was added, changed or removed, or Omarchy switched themes.
    pub fn on_themes(
        &self,
        listener: impl Fn(Vec<ThemeInfo>) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:themes", listener)
    }

    /// A pet was added, changed or removed, in Klein's folder or Codex's.
    pub fn on_pets(&self, listener: impl Fn(Vec<PetInfo>) + Send + Sync + 'static) -> Subscription {
        self.listen("klein:pets", listener)
    }

    pub fn on_turn_changes(
        &self,
        listener: impl Fn(TurnChanges) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:turn-changes", listener)
    }

    /// A notification was clicked: bring its tab forward.
    pub fn on_focus_tab(&self, listener: impl Fn(String) + Send + Sync + 'static) -> Subscription {
        self.listen("klein:focus-tab", listener)
    }

    /// The text model named a new chat.
    pub fn on_chat_title(
        &self,
        listener: impl Fn(OnChatTitleEvent) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:chat-title", listener)
    }

    /// Saving the workspace started failing (why), or works again (null).
    pub fn on_store_error(
        &self,
        listener: impl Fn(Option<String>) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:store-error", listener)
    }

    /// Folders passed to a second `klein <folder>…` launch, as projects to open a chat in each.
    pub fn on_open_projects(
        &self,
        listener: impl Fn(Vec<Project>) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:open-projects", listener)
    }

    /// A klein:// link named this chat: open it in front (its project may be new).
    pub fn on_open_chat(
        &self,
        listener: impl Fn(LinkedChat) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:open-chat", listener)
    }

    /// An agent's thread tools want a chat started or sent to; answer with threadReply.
    pub fn on_thread_request(
        &self,
        listener: impl Fn(OnThreadRequestEvent) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:thread-request", listener)
    }

    /// A started thread that reports back moved on: its card in the chat that started it follows.
    pub fn on_thread_report(
        &self,
        listener: impl Fn(ThreadReport) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:thread-report", listener)
    }

    pub fn on_run_output(
        &self,
        listener: impl Fn(RunOutput) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:run", listener)
    }

    pub fn on_computer(
        &self,
        listener: impl Fn(ComputerEvent) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:computer", listener)
    }

    pub fn on_computer_frame(
        &self,
        listener: impl Fn(ComputerFrame) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:computer-frame", listener)
    }

    /// Klein started a command itself (a worktree's setup): Run panels and indicators look again.
    pub fn on_run_started(
        &self,
        listener: impl Fn(String) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:run-started", listener)
    }

    /// A paired phone pinned or archived a chat, or an archived one is back: its tab follows.
    pub fn on_chat_changed(
        &self,
        listener: impl Fn(ChatChange) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:chat-changed", listener)
    }

    /// Settings changed from outside the Settings UI.
    pub fn on_settings_changed(
        &self,
        listener: impl Fn(Settings) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:settings", listener)
    }

    pub fn sites_list(&self) -> Reply<Vec<SiteSummary>> {
        self.ask("sites:list", Args::new())
    }

    /// Answers a Klein question card; null skips it.
    pub fn sites_answer(&self, id: &str, answers: Option<&Map<Vec<String>>>) -> Reply<()> {
        self.ask_done(
            "sites:answer",
            Args::new().object(|object| object.put("id", id).put("answers", answers)),
        )
    }

    /// Takes it down; the note says what Klein couldn't remove (a GitHub repository without the delete_repo scope).
    pub fn sites_unpublish(&self, id: &str) -> Reply<SitesUnpublishAnswer> {
        self.ask(
            "sites:unpublish",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    /// A new password (or a generated one, with none): every page is encrypted again and republished. Returns the password if Klein made it.
    pub fn sites_change_password(
        &self,
        id: &str,
        password: Option<&str>,
    ) -> Reply<SitesChangePasswordAnswer> {
        self.ask(
            "sites:change-password",
            Args::new().object(|object| object.put("id", id).put_some("password", password)),
        )
    }

    /// The password Klein generated for it, when the keyring keeps it.
    pub fn sites_password(&self, id: &str) -> Reply<Option<String>> {
        self.ask(
            "sites:password",
            Args::new().object(|object| object.put("id", id)),
        )
    }

    pub fn sites_on_event(
        &self,
        listener: impl Fn(SitesEvent) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:sites", listener)
    }

    pub fn remote_overview(&self) -> Reply<RemoteControlOverview> {
        self.ask("remote:overview", Args::new())
    }

    /// Only this window can, and more access is asked for first: nothing remote and no agent tool reaches it.
    pub fn remote_set_access(&self, level: &AccessLevel) -> Reply<RemoteControlOverview> {
        self.ask(
            "remote:set-access",
            Args::new().object(|object| object.put("level", level)),
        )
    }

    /// macOS: shows the system's prompts for the permissions that are missing.
    pub fn remote_request_permissions(&self) -> Reply<RemoteControlOverview> {
        self.ask("remote:permissions", Args::new())
    }

    /// Ends one device's session, or all of them.
    pub fn remote_stop(&self, id: Option<&str>) -> Reply<()> {
        self.ask_done(
            "remote:stop",
            Args::new().object(|object| object.put_some("id", id)),
        )
    }

    /// The screens of paired computers that offer theirs.
    pub fn remote_computers(&self) -> Reply<Vec<RemoteComputer>> {
        self.ask("remote:computers", Args::new())
    }

    pub fn remote_open(&self, request: &RemoteOpenRequest) -> Reply<()> {
        self.ask_done("remote:open", Args::new().with(request))
    }

    pub fn remote_close(&self, viewer: &str) {
        self.tell(
            "remote:close",
            Args::new().object(|object| object.put("viewer", viewer)),
        );
    }

    pub fn remote_send(&self, viewer: &str, message: &RemoteClientMessage) {
        self.tell(
            "remote:send",
            Args::new().object(|object| object.put("viewer", viewer).put("message", message)),
        );
    }

    pub fn remote_on_event(
        &self,
        listener: impl Fn(RemoteEvent) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:remote", listener)
    }

    pub fn remote_on_frame(
        &self,
        listener: impl Fn(RemoteFrame) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:remote-frame", listener)
    }

    pub fn checklists_get(&self, chat_id: &str) -> Reply<Option<ChatChecklist>> {
        self.ask(
            "checklist:get",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    pub fn checklists_set(
        &self,
        chat_id: &str,
        input: &ChecklistsSetInput,
    ) -> Reply<ChatChecklist> {
        self.ask(
            "checklist:set",
            Args::new().object(|object| object.put("chatId", chat_id).put("input", input)),
        )
    }

    pub fn checklists_set_title(&self, chat_id: &str, title: &str) -> Reply<Option<ChatChecklist>> {
        self.ask(
            "checklist:set-title",
            Args::new().object(|object| object.put("chatId", chat_id).put("title", title)),
        )
    }

    pub fn checklists_set_auto_track(&self, chat_id: &str, enabled: bool) -> Reply<ChatChecklist> {
        self.ask(
            "checklist:auto-track",
            Args::new().object(|object| object.put("chatId", chat_id).put("enabled", enabled)),
        )
    }

    pub fn checklists_add_item(
        &self,
        chat_id: &str,
        item: &ChecklistStepInput,
    ) -> Reply<ChatChecklist> {
        self.ask(
            "checklist:add-item",
            Args::new().object(|object| object.put("chatId", chat_id).put("item", item)),
        )
    }

    pub fn checklists_update_item(
        &self,
        chat_id: &str,
        item_id: &str,
        patch: &ChecklistStepPatch,
    ) -> Reply<Option<ChatChecklist>> {
        self.ask(
            "checklist:update-item",
            Args::new().object(|object| {
                object
                    .put("chatId", chat_id)
                    .put("itemId", item_id)
                    .put("patch", patch)
            }),
        )
    }

    pub fn checklists_toggle_item(
        &self,
        chat_id: &str,
        item_id: &str,
        status: Option<&ChecklistStatus>,
    ) -> Reply<Option<ChatChecklist>> {
        self.ask(
            "checklist:toggle-item",
            Args::new().object(|object| {
                object
                    .put("chatId", chat_id)
                    .put("itemId", item_id)
                    .put_some("status", status)
            }),
        )
    }

    pub fn checklists_remove_item(
        &self,
        chat_id: &str,
        item_id: &str,
    ) -> Reply<Option<ChatChecklist>> {
        self.ask(
            "checklist:remove-item",
            Args::new().object(|object| object.put("chatId", chat_id).put("itemId", item_id)),
        )
    }

    pub fn checklists_reorder(
        &self,
        chat_id: &str,
        ordered_ids: &[String],
    ) -> Reply<Option<ChatChecklist>> {
        self.ask(
            "checklist:reorder",
            Args::new()
                .object(|object| object.put("chatId", chat_id).put("orderedIds", ordered_ids)),
        )
    }

    pub fn checklists_import_markdown(
        &self,
        chat_id: &str,
        markdown: &str,
        title: Option<&str>,
    ) -> Reply<ChatChecklist> {
        self.ask(
            "checklist:import-markdown",
            Args::new().object(|object| {
                object
                    .put("chatId", chat_id)
                    .put("markdown", markdown)
                    .put_some("title", title)
            }),
        )
    }

    pub fn checklists_clear(&self, chat_id: &str) -> Reply<()> {
        self.ask_done(
            "checklist:clear",
            Args::new().object(|object| object.put("chatId", chat_id)),
        )
    }

    pub fn checklists_clone(
        &self,
        from_chat_id: &str,
        to_chat_id: &str,
        options: Option<&ChecklistsCloneOptions>,
    ) -> Reply<Option<ChatChecklist>> {
        self.ask(
            "checklist:clone",
            Args::new().object(|object| {
                object
                    .put("fromChatId", from_chat_id)
                    .put("toChatId", to_chat_id)
                    .put_some("options", options)
            }),
        )
    }

    pub fn checklists_adopt(
        &self,
        from_id: &str,
        to_chat_id: &str,
    ) -> Reply<Option<ChatChecklist>> {
        self.ask(
            "checklist:adopt",
            Args::new().object(|object| object.put("fromId", from_id).put("toChatId", to_chat_id)),
        )
    }

    pub fn checklists_on_change(
        &self,
        listener: impl Fn(ChecklistChangeEvent) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:checklist", listener)
    }

    /// `machines.call("terminal.open", …)`
    pub fn machines_terminal_open(
        &self,
        params: &MachineTerminalOpenParams,
    ) -> Reply<MachineTerminalOpenResult> {
        self.ask(
            "machines:call",
            Args::new().with("terminal.open").with(params),
        )
    }

    /// `machines.call("files", …)`
    pub fn machines_files(&self, params: &BrowseLocation) -> Reply<MachineFilesResult> {
        self.ask("machines:call", Args::new().with("files").with(params))
    }

    /// `machines.call("file", …)`
    pub fn machines_file(&self, params: &BrowseLocation) -> Reply<MachineFileResult> {
        self.ask("machines:call", Args::new().with("file").with(params))
    }

    /// `machines.call("download", …)`
    pub fn machines_download(&self, params: &BrowseLocation) -> Reply<Option<String>> {
        self.ask("machines:call", Args::new().with("download").with(params))
    }

    /// `machines.call("snapshot", …)`
    pub fn machines_snapshot(&self) -> Reply<MachineSnapshot> {
        self.ask(
            "machines:call",
            Args::new().with("snapshot").object(|object| object),
        )
    }

    /// `machines.call("refresh", …)`
    pub fn machines_refresh(&self) -> Reply<MachineSnapshot> {
        self.ask(
            "machines:call",
            Args::new().with("refresh").object(|object| object),
        )
    }

    /// Where a chat's work could go, and why it couldn't.
    pub fn machines_preview(
        &self,
        params: &MachinePreviewParams,
    ) -> Reply<Vec<MachinePreviewResult>> {
        self.ask("machines:call", Args::new().with("preview").with(params))
    }

    /// Answers for a worktree's withheld files, and for this project on that computer from now on.
    pub fn machines_secrets(&self, params: &MachineSecretsParams) -> Reply<MachineSecretsResult> {
        self.ask("machines:call", Args::new().with("secrets").with(params))
    }

    /// Ask again about a project's files that look like secrets.
    pub fn machines_forget_secrets(
        &self,
        params: &MachineForgetSecretsParams,
    ) -> Reply<MachineSnapshot> {
        self.ask(
            "machines:call",
            Args::new().with("forget-secrets").with(params),
        )
    }

    /// `machines.call("job", …)`
    pub fn machines_job(&self, params: &MachineJobParams) -> Reply<CommandResult> {
        self.ask("machines:call", Args::new().with("job").with(params))
    }

    /// `machines.call("artifact", …)`
    pub fn machines_artifact(&self, params: &MachineArtifactParams) -> Reply<Option<String>> {
        self.ask("machines:call", Args::new().with("artifact").with(params))
    }

    /// `machines.call("review", …)`
    pub fn machines_review(&self, params: &MachineReviewParams) -> Reply<MachineReviewResult> {
        self.ask("machines:call", Args::new().with("review").with(params))
    }

    /// `machines.call("apply", …)`
    pub fn machines_apply(&self, params: &MachineApplyParams) -> Reply<WorkspaceReview> {
        self.ask("machines:call", Args::new().with("apply").with(params))
    }

    /// `machines.call("discard", …)`
    pub fn machines_discard(&self, params: &MachineDiscardParams) -> Reply<()> {
        self.ask_done("machines:call", Args::new().with("discard").with(params))
    }

    /// `machines.call("move", …)`
    pub fn machines_move(&self, params: &MachineMove) -> Reply<MachineMoveResult> {
        self.ask("machines:call", Args::new().with("move").with(params))
    }

    /// `machines.call("terminal.read", …)`
    pub fn machines_terminal_read(
        &self,
        params: &MachineTerminalReadParams,
    ) -> Reply<MachineTerminalReadResult> {
        self.ask(
            "machines:call",
            Args::new().with("terminal.read").with(params),
        )
    }

    /// `machines.call("terminal.write", …)`
    pub fn machines_terminal_write(&self, params: &MachineTerminalWriteParams) -> Reply<Value> {
        self.ask(
            "machines:call",
            Args::new().with("terminal.write").with(params),
        )
    }

    /// `machines.call("terminal.resize", …)`
    pub fn machines_terminal_resize(&self, params: &MachineTerminalResizeParams) -> Reply<Value> {
        self.ask(
            "machines:call",
            Args::new().with("terminal.resize").with(params),
        )
    }

    /// `machines.call("terminal.close", …)`
    pub fn machines_terminal_close(&self, params: &MachineTerminalCloseParams) -> Reply<Value> {
        self.ask(
            "machines:call",
            Args::new().with("terminal.close").with(params),
        )
    }
}

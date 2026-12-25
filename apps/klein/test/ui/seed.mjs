import { readFileSync, writeFileSync } from "node:fs";

// The store is an atomically replaced JSON snapshot. Never open the live
// profile in Electron or carry over server, pairing or automation settings.
const { version, projects, chats, layout, settings } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const tab = layout.tabs.find(t => t.chatId && chats.some(c => c.id === t.chatId && c.connectionId === "local"));
if (!tab) throw new Error("Choose a workspace with an open local chat.");
layout.activeTabId = tab.id;
// Start visible, even when the snapshot was taken in focus mode.
layout.chatsHidden = false;
layout.collapsed = layout.collapsed?.filter(id => id !== tab.projectId);
const seed = {
  version, projects, chats, layout,
  settings: {
    theme: process.env.UI_THEME ?? settings.theme,
    colorTheme: settings.colorTheme,
    composerVimMode: true,
    telemetryEnabled: false,
  },
};
writeFileSync(process.argv[3], JSON.stringify(seed), { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ projects: projects.length, chats: chats.length, tabs: layout.tabs.length }));

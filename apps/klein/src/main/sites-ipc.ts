// Klein Sites' Electron side: the keyring the keys are kept in, the question
// cards Klein puts in a chat (sent to the window, answered over sites:answer),
// and what Settings › Sites and the site cards call.

import { randomUUID } from "node:crypto";
import { ipcMain as electronIpc, safeStorage } from "electron";
import type { SiteQuestion, SitesEvent } from "../shared/sites.js";
import { SitesHost, type SecretBox } from "./sites.js";

/** The keyring through safeStorage; nothing kept where it would only be obfuscated (Linux's basic_text). */
export const keyringBox: SecretBox = {
  seal(text) {
    try {
      if (!safeStorage.isEncryptionAvailable()) return undefined;
      if (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text") return undefined;
      return safeStorage.encryptString(text).toString("base64");
    } catch {
      return undefined;
    }
  },
  open(sealed) {
    try {
      if (!safeStorage.isEncryptionAvailable()) return undefined;
      return safeStorage.decryptString(Buffer.from(sealed, "base64"));
    } catch {
      return undefined;
    }
  },
};

export interface StartSitesOptions {
  ipc?: Pick<typeof electronIpc, "handle">;
  root: string;
  mcpScript: string;
  /** dist/site-server.mjs, for the site service. */
  serverScript: string;
  version: string;
  send: (channel: string, payload: unknown) => void;
  /** The window can show a card now (it's open and has loaded the chats). */
  windowReady: () => boolean;
  looksOnly: (chatId: string) => boolean;
}

/** The sites host, its IPC handlers registered. Call once, after app `ready`. */
export function startSites(options: StartSitesOptions): SitesHost {
  const ipcMain = options.ipc ?? electronIpc;
  const pending = new Map<string, (answers: Record<string, string[]> | null) => void>();
  const emit = (event: SitesEvent) => options.send("klein:sites", event);
  const host = new SitesHost({
    root: options.root,
    mcpScript: options.mcpScript,
    serverScript: options.serverScript,
    version: options.version,
    secrets: keyringBox,
    looksOnly: options.looksOnly,
    onChange: (sites) => emit({ type: "list", sites }),
    ask: (question, signal) => {
      if (!options.windowReady()) return Promise.reject(new Error("Klein's window isn't open, so it can't ask where to publish. Ask the user to open Klein and try again."));
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const finish = (answers: Record<string, string[]> | null, error?: Error) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", cancel);
          if (!pending.delete(id)) return;
          if (error !== undefined) {
            emit({ type: "question-closed", id });
            reject(error);
          } else {
            resolve(answers);
          }
        };
        const timer = setTimeout(() => finish(null, new Error("The user didn't answer where to publish it in time, so it wasn't published.")), 20 * 60 * 1000);
        const cancel = () => finish(null, new Error("The call was cancelled."));
        signal.addEventListener("abort", cancel, { once: true });
        pending.set(id, (answers) => finish(answers));
        emit({ type: "question", question: { ...question, id } satisfies SiteQuestion });
      });
    },
  });
  ipcMain.handle("sites:list", () => host.list());
  ipcMain.handle("sites:answer", (_event, { id, answers }: { id: string; answers: Record<string, string[]> | null }) => {
    pending.get(String(id))?.(answers !== null && typeof answers === "object" ? answers : null);
  });
  ipcMain.handle("sites:unpublish", async (_event, { id }: { id: string }) => {
    const note = await host.unpublish(String(id));
    return note !== undefined ? { note } : {};
  });
  ipcMain.handle("sites:change-password", (_event, { id, password }: { id: string; password?: string }) =>
    host.changePassword(String(id), typeof password === "string" ? password : undefined),
  );
  ipcMain.handle("sites:password", (_event, { id }: { id: string }) => host.password(String(id)));
  void host.start().catch(() => console.warn("klein sites: start failed."));
  return host;
}

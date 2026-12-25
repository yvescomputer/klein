// The island page's only reach into Klein (main/island.ts listens).
import { contextBridge, ipcRenderer } from "electron";
import type { IslandBridge, IslandToast } from "../shared/island.js";

const bridge: IslandBridge = {
  onShow: (listener) => {
    ipcRenderer.on("island:show", (_event, toast: IslandToast) => listener(toast));
  },
  onWithdraw: (listener) => {
    ipcRenderer.on("island:withdraw", (_event, id: string) => listener(id));
  },
  action: (id, action) => ipcRenderer.send("island:action", id, action),
  interactive: (value) => ipcRenderer.send("island:interactive", value),
  shapes: (shapes) => ipcRenderer.send("island:shapes", shapes),
  empty: (last) => ipcRenderer.send("island:empty", last),
};

contextBridge.exposeInMainWorld("island", bridge);

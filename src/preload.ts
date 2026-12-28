import { contextBridge, ipcRenderer } from "electron";

import type { ReaderMessage } from "./reader/process.ts";

const bridge = {
  read: (onMessage: (message: ReaderMessage) => void) => {
    ipcRenderer.removeAllListeners("reader");
    ipcRenderer.on("reader", (_event, message: ReaderMessage) => onMessage(message));
    ipcRenderer.send("read-year");
  },
  saveCard: (png: ArrayBuffer): Promise<boolean> => ipcRenderer.invoke("save-card", png),
  quit: () => ipcRenderer.send("quit"),
};

export type Bridge = typeof bridge;

contextBridge.exposeInMainWorld("wrapped", bridge);

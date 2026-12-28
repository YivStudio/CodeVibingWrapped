import * as fs from "node:fs";
import * as path from "node:path";

import { app, BrowserWindow, dialog, ipcMain, Menu, session, utilityProcess } from "electron";

import { CARD_FILE, WINDOW_TITLE } from "./brand.ts";
import type { ReaderMessage } from "./reader/process.ts";

app.setPath("userData", path.join(app.getPath("appData"), "code-vibing-wrapped-2026"));
app.setAppUserModelId("codes.codevibing.wrapped2026");

let window: BrowserWindow | null = null;

function openWindow() {
  window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 420,
    minHeight: 560,
    title: WINDOW_TITLE,
    backgroundColor: "#D5C4FF",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.once("ready-to-show", () => window?.show());
  window.on("closed", () => {
    window = null;
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  void window.loadFile(path.join(__dirname, "index.html"));
}

let reading = false;
ipcMain.on("read-year", (event) => {
  if (reading) return;
  const reader = utilityProcess.fork(path.join(__dirname, "reader.cjs"), [], {
    serviceName: "Session reader",
  });
  reading = true;
  const stop = () => reader.kill();
  event.sender.once("destroyed", stop);
  let answered = false;
  const send = (message: ReaderMessage) => {
    if (!event.sender.isDestroyed()) event.sender.send("reader", message);
  };
  reader.on("message", (message: ReaderMessage) => {
    if (answered) return;
    if (message.type !== "progress") {
      reading = false;
      answered = true;
    }
    send(message);
    if (answered) stop();
  });
  reader.on("exit", (code) => {
    event.sender.off("destroyed", stop);
    if (!answered) {
      reading = false;
      send({ type: "failed", message: `The reader stopped (${code}).` });
    }
  });
});
ipcMain.handle("save-card", async (_event, png: ArrayBuffer) => {
  if (window === null) return false;
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    defaultPath: path.join(app.getPath("pictures"), CARD_FILE),
    filters: [{ name: "PNG", extensions: ["png"] }],
  });
  if (canceled || filePath === "") return false;
  await fs.promises.writeFile(filePath, new Uint8Array(png));
  return true;
});
ipcMain.on("quit", () => app.quit());

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    session.defaultSession.webRequest.onBeforeRequest(({ url }, respond) =>
      respond({ cancel: !/^(?:file|blob|data|devtools):/u.test(url) }),
    );
    openWindow();
  });
  app.on("window-all-closed", () => app.quit());
}

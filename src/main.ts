import * as path from "node:path";

import { app, BrowserWindow, ipcMain, Menu, session, utilityProcess } from "electron";

import { CARD_FILE, WINDOW_TITLE } from "./brand.ts";
import type { ReaderMessage } from "./reader/process.ts";

// The default folder has the package name, which changes with a rename.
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

ipcMain.on("read-year", (event) => {
  const reader = utilityProcess.fork(path.join(__dirname, "reader.cjs"), [], {
    serviceName: "Session reader",
  });
  let answered = false;
  const send = (message: ReaderMessage) => {
    if (!event.sender.isDestroyed()) event.sender.send("reader", message);
  };
  reader.on("message", (message: ReaderMessage) => {
    send(message);
    if (message.type === "progress") return;
    answered = true;
    reader.kill();
  });
  reader.on("exit", (code) => {
    if (!answered) send({ type: "failed", message: `The reader stopped (${code}).` });
  });
  event.sender.once("destroyed", () => reader.kill());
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
    // Nothing this app reads may leave the computer, so its page has no network.
    session.defaultSession.webRequest.onBeforeRequest(({ url }, respond) =>
      respond({ cancel: !/^(?:file|blob|data|devtools):/u.test(url) }),
    );
    session.defaultSession.on("will-download", (_event, item) => {
      item.setSaveDialogOptions({
        defaultPath: path.join(app.getPath("pictures"), CARD_FILE),
        filters: [{ name: "PNG", extensions: ["png"] }],
      });
    });
    openWindow();
  });
  app.on("window-all-closed", () => app.quit());
}

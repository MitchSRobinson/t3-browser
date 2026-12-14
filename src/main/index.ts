import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { z } from "zod";
import type { Command } from "../shared";
import { Storage } from "./storage";
import { Workspace } from "./workspace";

app.setName("T3 Browser");
if (process.env.T3_BROWSER_DATA_DIR)
  app.setPath("userData", resolve(process.env.T3_BROWSER_DATA_DIR));
app.enableSandbox();
const shellPage = pathToFileURL(join(__dirname, "index.html")).href;
const backgroundLaunch = process.argv.includes("--background");
const requestedLink = process.argv
  .find((arg) => arg.startsWith("--connect-linked="))
  ?.slice("--connect-linked=".length);
let window: BrowserWindow | undefined;
let workspace: Workspace | undefined;
let shellReady = false;

function shellOnly(event: IpcMainEvent | IpcMainInvokeEvent) {
  if (
    !window ||
    !workspace ||
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame ||
    event.senderFrame.url !== shellPage
  ) {
    throw new Error("Only the browser shell can use this action.");
  }
  return workspace;
}

const bounds = z
  .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
  .nullable();

function registerBridge() {
  ipcMain.on("shell-ready", (event) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame.url !== shellPage
    )
      return;
    shellReady = true;
    workspace?.start();
  });
  ipcMain.handle("initial", (event) => shellOnly(event).snapshot());
  ipcMain.handle("screenshot", (event, id) => shellOnly(event).screenshot(id));
  ipcMain.handle("command", async (event, command: Command) => {
    try {
      await shellOnly(event).command(command);
    } catch (error) {
      return error instanceof Error ? error.message : "Couldn’t complete the action.";
    }
  });
  ipcMain.handle(
    "threads",
    (event, id, filter) =>
      shellOnly(event).connections.get(id)?.directory.search(String(filter).slice(0, 200)) ?? [],
  );
  ipcMain.on("bounds", (event, tabId, area) => {
    if (!window || event.sender !== window.webContents) return;
    const result = bounds.safeParse(area);
    if (
      result.success &&
      event.senderFrame === window.webContents.mainFrame &&
      event.senderFrame.url === shellPage
    ) {
      workspace?.previews.bounds(tabId, result.data);
    }
  });
  ipcMain.handle("picked", (event, element) => {
    if (event.senderFrame === event.sender.mainFrame)
      return workspace?.previews.picked(event.sender, element);
  });
}

function reloadShell() {
  if (!window || window.isDestroyed()) return;
  workspace?.previews.bounds(null, null);
  shellReady = false;
  void window.loadURL(shellPage).catch(() => {
    // did-fail-load handles failed navigations and ignores superseded ones.
  });
}

function open(background = false) {
  if (window) {
    if (background) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return;
  }
  const mac = process.platform === "darwin";
  const win = (window = new BrowserWindow({
    title: "T3 Browser",
    width: 1440,
    height: 940,
    minWidth: 920,
    minHeight: 620,
    show: false,
    backgroundColor: "#121315",
    autoHideMenuBar: !mac,
    ...(mac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 21 } } : {}),
    webPreferences: {
      preload: join(__dirname, "shell.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      navigateOnDragDrop: false,
    },
  }));
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => {
    e.preventDefault();
    if (e.url === shellPage) reloadShell();
  });
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
  win.webContents.on("preload-error", (_event, _path, error) => {
    console.error("Browser interface preload failed", error.name);
  });
  workspace = new Workspace(win, new Storage(app.getPath("userData")), requestedLink);
  win.once("ready-to-show", () => {
    if (background) win.showInactive();
    else win.show();
  });
  // Recover once if the renderer fails before mounting, including when
  // the document loads but the preload or UI bundle fails silently.
  let retry: NodeJS.Timeout | undefined;
  let retried = false;
  function recover() {
    if (win.isDestroyed() || window !== win || retried) return;
    retried = true;
    reloadShell();
  }
  win.webContents.on("did-finish-load", () => {
    clearTimeout(retry);
    retry = setTimeout(() => {
      if (!shellReady) recover();
    }, 8_000);
  });
  win.webContents.on("render-process-gone", () => {
    if (shellReady) retried = false;
    recover();
  });
  win.on("closed", () => {
    clearTimeout(retry);
    workspace?.close();
    workspace = undefined;
    window = undefined;
  });
  win.webContents.on("did-fail-load", (_e, code, description, _url, main) => {
    if (!main || code === -3) return;
    console.error("Browser interface failed to load", description);
    recover();
  });
  reloadShell();
}

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    if (app.isReady()) open();
  });
  app.on("window-all-closed", () => app.quit());
  void app.whenReady().then(() => {
    registerBridge();
    const icon = nativeImage.createFromPath(join(__dirname, "icon.png"));
    if (!icon.isEmpty()) app.dock?.setIcon(icon);
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: "appMenu" },
        { role: "editMenu" },
        {
          label: "View",
          submenu: [
            { label: "Reload Browser Interface", click: reloadShell },
            { role: "togglefullscreen" },
          ],
        },
        { role: "windowMenu" },
      ]),
    );
    open(backgroundLaunch);
    app.on("activate", () => {
      if (!window || window.isMinimized() || (!window.isVisible() && shellReady)) open();
    });
  });
} else app.quit();

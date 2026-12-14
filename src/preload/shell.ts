import { contextBridge, ipcRenderer } from "electron";
import type { Bridge, ShellEvent } from "../shared";

const bridge: Bridge = {
  mac: process.platform === "darwin",
  ready: () => ipcRenderer.send("shell-ready"),
  initial: () => ipcRenderer.invoke("initial"),
  screenshot: (id) => ipcRenderer.invoke("screenshot", id),
  command: async (command) => {
    const message = await ipcRenderer.invoke("command", command);
    if (message) throw new Error(message);
  },
  bounds: (id, rect) => ipcRenderer.send("bounds", id, rect),
  searchThreads: (id, filter) => ipcRenderer.invoke("threads", id, filter),
  listen(fn) {
    const receive = (_: unknown, event: ShellEvent) => fn(event);
    ipcRenderer.on("shell", receive);
    return () => {
      ipcRenderer.removeListener("shell", receive);
    };
  },
};

contextBridge.exposeInMainWorld("browser", bridge);

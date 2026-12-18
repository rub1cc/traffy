/// <reference lib="dom" />
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { MenuCommand, TraffyBridge } from "../shared/api";

// The engine's MessagePort can't cross contextBridge; hand it to the page with postMessage.
ipcRenderer.on("engine-port", (e) => window.postMessage("engine-port", "*", e.ports));

const api: TraffyBridge = {
  platform: process.platform,
  setCapture: (on) => ipcRenderer.invoke("capture:set", on),
  installCert: () => ipcRenderer.invoke("cert:install"),
  removeCert: () => ipcRenderer.invoke("cert:remove"),
  regenerateCert: () => ipcRenderer.invoke("cert:regenerate"),
  refreshSystem: () => ipcRenderer.invoke("system:refresh"),
  revealPath: (p) => ipcRenderer.invoke("shell:reveal", p),
  openExternal: (url) => ipcRenderer.invoke("shell:open", url),
  pickFile: () => ipcRenderer.invoke("dialog:file"),
  saveFile: (name, data) => ipcRenderer.invoke("dialog:save", name, data),
  appIcon: (p) => ipcRenderer.invoke("app:icon", p),
  copy: (text) => ipcRenderer.send("clipboard:write", text),
  onMenu: (listener) => {
    const wrapped = (_e: IpcRendererEvent, cmd: MenuCommand) => listener(cmd);
    ipcRenderer.on("menu", wrapped);
    return () => ipcRenderer.removeListener("menu", wrapped);
  },
};

contextBridge.exposeInMainWorld("traffy", api);

/* eslint-disable @typescript-eslint/no-require-imports -- Electron sandbox preload is loaded as CommonJS */
const { contextBridge, ipcRenderer } = require("electron");

async function invoke(channel, value) {
  const response = await ipcRenderer.invoke(channel, value);
  if (response?.ok) return response.value;
  const error = new Error(response?.error || "Dayflow 操作失败");
  error.code = response?.code || "INTERNAL";
  throw error;
}

contextBridge.exposeInMainWorld("dayflowDesktop", Object.freeze({
  environment: () => ipcRenderer.invoke("dayflow:environment"),
  readState: () => invoke("dayflow:data-state"),
  execute: (command) => invoke("dayflow:data-execute", command),
  onState: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("dayflow:data-state-changed", handler);
    return () => ipcRenderer.removeListener("dayflow:data-state-changed", handler);
  },
  wallpaperSource: () => ipcRenderer.invoke("dayflow:wallpaper-source"),
  wallpaperPlaybackStatus: (status) => ipcRenderer.send("dayflow:wallpaper-playback-status", status),
  lockStatus: () => invoke("dayflow:lock-status"),
  unlock: (password) => invoke("dayflow:unlock", password),
  setLockPassword: (input) => invoke("dayflow:set-lock-password", input),
  windowDragStart: (point) => ipcRenderer.send("dayflow:window-drag-start", point),
  windowDragMove: (point) => ipcRenderer.send("dayflow:window-drag-move", point),
  windowDragEnd: () => ipcRenderer.send("dayflow:window-drag-end"),
  toggleMaximize: () => ipcRenderer.invoke("dayflow:toggle-maximize"),
  onWindowState: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("dayflow:window-state", handler);
    return () => ipcRenderer.removeListener("dayflow:window-state", handler);
  },
  minimize: () => ipcRenderer.send("dayflow:minimize"),
  close: () => ipcRenderer.send("dayflow:close"),
  onCloseRequested: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = () => listener();
    ipcRenderer.on("dayflow:close-requested", handler);
    return () => ipcRenderer.removeListener("dayflow:close-requested", handler);
  },
  respondToClose: (input) => invoke("dayflow:respond-to-close", input),
  recoveryAction: (action) => ipcRenderer.invoke("dayflow:recovery-action", action),
  diagnostics: () => invoke("dayflow:diagnostics"),
  openDirectory: (kind) => invoke("dayflow:open-directory", kind),
  selectPhotoDirectory: () => invoke("dayflow:select-photo-directory"),
  exportDiagnostics: () => invoke("dayflow:export-diagnostics"),
  completeFirstRun: () => invoke("dayflow:complete-first-run"),
}));

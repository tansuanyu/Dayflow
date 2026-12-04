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
  cloudStatus: () => invoke("dayflow:cloud-status"),
  cloudTest: (input) => invoke("dayflow:cloud-test", input),
  cloudConfigure: (input) => invoke("dayflow:cloud-configure", input),
  cloudDisconnect: () => invoke("dayflow:cloud-disconnect"),
  cloudSwitchToLocal: () => invoke("dayflow:cloud-switch-local"),
  cloudRetry: () => invoke("dayflow:cloud-retry"),
  onCloudStatus: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = (_event, status) => listener(status);
    ipcRenderer.on("dayflow:cloud-status-changed", handler);
    return () => ipcRenderer.removeListener("dayflow:cloud-status-changed", handler);
  },
  onCloseRequested: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = () => listener();
    ipcRenderer.on("dayflow:close-requested", handler);
    return () => ipcRenderer.removeListener("dayflow:close-requested", handler);
  },
  onShowCover: (listener) => {
    if (typeof listener !== "function") return () => undefined;
    const handler = (_event, status) => listener(status);
    ipcRenderer.on("dayflow:show-cover", handler);
    return () => ipcRenderer.removeListener("dayflow:show-cover", handler);
  },
  respondToClose: (input) => invoke("dayflow:respond-to-close", input),
  recoveryAction: (action) => ipcRenderer.invoke("dayflow:recovery-action", action),
  diagnostics: () => invoke("dayflow:diagnostics"),
  openDirectory: (kind) => invoke("dayflow:open-directory", kind),
  selectPhotoDirectory: () => invoke("dayflow:select-photo-directory"),
  exportDiagnostics: () => invoke("dayflow:export-diagnostics"),
  completeFirstRun: () => invoke("dayflow:complete-first-run"),
}));

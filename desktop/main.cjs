/* eslint-disable @typescript-eslint/no-require-imports -- Electron main process uses CommonJS for broad Windows runtime compatibility */
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, safeStorage, session, shell, Tray } = require("electron");
const { createHash } = require("node:crypto");
const { createServer } = require("node:net");
const { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pathToFileURL } = require("node:url");
const { currentWallpaperMedia } = require("./wallpaper-engine.cjs");
const { imageProcessor } = require("../server/image-processor.cjs");
const { createDataService, createDataBackendManager, createCloudBackend, createCloudConfigStore, errorCode } = require("./generated/data-ipc.cjs");
const { initializeDataDirectory } = require("./runtime-data.cjs");
const { completeFirstRun, shouldShowFirstRun } = require("./preferences.cjs");
const { hasPassword, removePassword, setPassword, verifyPassword } = require("./app-lock.cjs");
const { mapContentType, parseByteRange, resolveMapResource } = require("./map-resource.cjs");
const {
  appendRotatingLog,
  isAllowedRendererUrl,
  isPathInside,
  safeRemoveFile,
} = require("./runtime-support.cjs");

app.setName("Dayflow");
app.setPath("userData", process.env.DAYFLOW_USER_DATA_DIR ? path.resolve(process.env.DAYFLOW_USER_DATA_DIR) : path.join(app.getPath("appData"), "Dayflow"));
const root = path.resolve(__dirname, "..");
const userDataRoot = app.getPath("userData");
const logsDir = path.join(userDataRoot, "logs");
const runtimeDir = path.join(userDataRoot, "runtime");
const backupsDir = path.join(userDataRoot, "backups");
const diagnosticsDir = path.join(userDataRoot, "diagnostics");
const preferencesPath = path.join(userDataRoot, "preferences.json");
const appLockPath = path.join(userDataRoot, "lock.json");
const webRoot = app.isPackaged ? path.join(process.resourcesPath, "web") : path.join(root, "dist");
const defaultDataDir = app.isPackaged ? path.join(process.resourcesPath, "default-data") : path.join(root, "resources", "default-data");
const mapRoot = app.isPackaged ? path.join(process.resourcesPath, "map") : path.join(root, "resources", "map");
const iconPath = app.isPackaged ? path.join(process.resourcesPath, "dayflow-icon.ico") : path.join(root, "dayflow-icon.ico");
mkdirSync(logsDir, { recursive: true });
mkdirSync(runtimeDir, { recursive: true });
const developmentUrl = process.env.DAYFLOW_DEV_URL;
const appUrl = developmentUrl ? `${developmentUrl.replace(/\/$/, "")}/?desktop=1` : "dayflow-app://app/?desktop=1";
const windowPidPath = path.join(runtimeDir, "dayflow-window.pid");
const windowLogPath = path.join(logsDir, "dayflow-window.log");
const controlPipe = `\\\\.\\pipe\\dayflow-desktop-${createHash("sha256").update(userDataRoot.toLowerCase()).digest("hex").slice(0, 12)}`;
let mainWindow;
let tray;
let controlServer;
let activeWallpaperMedia = null;
let dataService = null;
let rendererWorker = null;
let unsubscribeData = null;
let unsubscribeCloudStatus = null;
let initialDataReadLogged = false;
let isQuitting = false;
let closePromptPending = false;
let runtimeReady = false;
let startupError = null;
let activeDataDir = path.join(userDataRoot, "data");
let firstRunVisible = false;
let sessionUnlocked = !hasPassword(appLockPath);
let failedUnlockAttempts = 0;
let unlockBlockedUntil = 0;

const rendererContentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: dayflow-asset: dayflow-wallpaper: dayflow-map:",
  "media-src 'self' blob: dayflow-wallpaper:",
  "connect-src 'self' dayflow-app: dayflow-asset: dayflow-wallpaper: dayflow-map:",
  "font-src 'self' data: dayflow-map:",
  "worker-src 'self' blob:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

protocol.registerSchemesAsPrivileged([
  { scheme: "dayflow-app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: "dayflow-asset", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: "dayflow-wallpaper", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: "dayflow-map", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

function logWindow(message) {
  appendRotatingLog(windowLogPath, `${new Date().toISOString()} ${message}\n`);
}

function currentLockStatus() {
  const enabled = hasPassword(appLockPath);
  if (!enabled) sessionUnlocked = true;
  return { enabled, locked: enabled && !sessionUnlocked };
}

function unlockApp(password) {
  const status = currentLockStatus();
  if (!status.enabled) return status;
  const now = Date.now();
  if (unlockBlockedUntil > now) {
    const seconds = Math.max(1, Math.ceil((unlockBlockedUntil - now) / 1000));
    const error = new Error(`尝试次数过多，请在 ${seconds} 秒后重试`);
    error.code = "RATE_LIMIT";
    throw error;
  }
  if (!verifyPassword(appLockPath, password)) {
    failedUnlockAttempts += 1;
    if (failedUnlockAttempts >= 5) {
      failedUnlockAttempts = 0;
      unlockBlockedUntil = now + 30_000;
    }
    const error = new Error("密码不正确");
    error.code = "AUTHENTICATION";
    throw error;
  }
  failedUnlockAttempts = 0;
  unlockBlockedUntil = 0;
  sessionUnlocked = true;
  return currentLockStatus();
}

function updateLockPassword(input) {
  if (!input || typeof input !== "object" || !(typeof input.newPassword === "string" || input.newPassword === null)) {
    const error = new Error("密码设置格式无效");
    error.code = "VALIDATION";
    throw error;
  }
  if (hasPassword(appLockPath) && !verifyPassword(appLockPath, input.currentPassword)) {
    const error = new Error("当前密码不正确");
    error.code = "AUTHENTICATION";
    throw error;
  }
  if (input.newPassword === null) removePassword(appLockPath);
  else setPassword(appLockPath, input.newPassword);
  failedUnlockAttempts = 0;
  unlockBlockedUntil = 0;
  sessionUnlocked = true;
  return currentLockStatus();
}

function senderIsMain(event, allowRecoveryPage = false) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return false;
  const senderUrl = event.senderFrame?.url || event.sender.getURL();
  return isAllowedRendererUrl(senderUrl, developmentUrl) || (allowRecoveryPage && senderUrl.startsWith("data:text/html"));
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  const lock = currentLockStatus();
  if (lock.locked) mainWindow.webContents.send("dayflow:show-cover", lock);
}

function quitDayflow() {
  isQuitting = true;
  app.quit();
}

function ensureTray() {
  if (tray && !tray.isDestroyed()) return tray;
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.setToolTip("Dayflow");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "打开 Dayflow", click: showMainWindow },
    { type: "separator" },
    { label: "退出 Dayflow", click: quitDayflow },
  ]));
  tray.on("double-click", showMainWindow);
  return tray;
}

function minimizeToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (hasPassword(appLockPath) && dataService?.getState().settings.passwordPromptMode === "tray_restore") {
    sessionUnlocked = false;
  }
  ensureTray();
  mainWindow.hide();
}

function requestWindowClose() {
  if (!mainWindow || mainWindow.isDestroyed() || isQuitting) return;
  const behavior = dataService?.getState().settings.closeBehavior || "ask";
  if (behavior === "tray") {
    minimizeToTray();
    return;
  }
  if (behavior === "quit") {
    quitDayflow();
    return;
  }
  if (closePromptPending) return;
  closePromptPending = true;
  mainWindow.webContents.send("dayflow:close-requested");
}

function configureWindowSecurity(window, isAllowedUrl) {
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });
  window.webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (isMainFrame) logWindow(`Renderer failed: code=${code} url=${url} ${description}`);
  });
  window.webContents.on("console-message", (_event, details) => {
    if (details.level === "warning" || details.level === "error") {
      logWindow(`Renderer console ${details.level}: ${details.message} (${details.sourceId || "unknown"}:${details.lineNumber || 0})`);
    }
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    logWindow(`Renderer process gone: reason=${details.reason} exitCode=${details.exitCode}`);
    if (isQuitting || details.reason === "clean-exit") return;
    setTimeout(() => {
      if (window !== mainWindow) return;
      mainWindow = undefined;
      if (!window.isDestroyed()) window.destroy();
      createStartupErrorWindow(new Error("页面进程意外退出，请重启 Dayflow。"));
    }, 100);
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]);
}

function startupErrorUrl(error) {
  const message = escapeHtml(error instanceof Error ? error.message : String(error));
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dayflow 启动异常</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f6f5;color:#20312f;font-family:'Microsoft YaHei',system-ui,sans-serif}.card{width:min(620px,calc(100% - 48px));padding:34px;border:1px solid #dfe7e4;border-radius:18px;background:#fff;box-shadow:0 22px 65px rgba(23,58,52,.12)}h1{margin:0 0 12px;font-size:24px}p{color:#687773;line-height:1.7}pre{overflow:auto;margin:20px 0;padding:14px;border-radius:10px;background:#f5f7f6;color:#8b3d38;white-space:pre-wrap}.actions{display:flex;flex-wrap:wrap;gap:10px}button{padding:10px 14px;border:1px solid #cfdbd7;border-radius:9px;background:#fff;color:#31534d;cursor:pointer}button.primary{border-color:#167d72;background:#167d72;color:#fff}</style></head><body><main class="card"><h1>Dayflow 暂时无法启动</h1><p>任务数据没有被覆盖。可以先查看日志，修复问题后重启应用。</p><pre>${message}</pre><div class="actions"><button class="primary" data-action="restart">重新启动</button><button data-action="logs">打开日志目录</button><button data-action="data">打开数据目录</button><button data-action="quit">退出</button></div></main><script>document.addEventListener('click',event=>{const action=event.target&&event.target.dataset&&event.target.dataset.action;if(action)window.dayflowDesktop?.recoveryAction(action)})</script></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function createStartupErrorWindow(error) {
  logWindow(`Startup recovery page: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = new BrowserWindow({
      title: "Dayflow 启动异常",
      icon: iconPath,
      width: 760,
      height: 560,
      minWidth: 640,
      minHeight: 460,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: "#f3f6f5",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });
    mainWindow.setMenuBarVisibility(false);
    configureWindowSecurity(mainWindow, (url) => url.startsWith("data:text/html"));
    mainWindow.once("ready-to-show", () => mainWindow?.show());
    mainWindow.on("closed", () => { mainWindow = undefined; });
  }
  void mainWindow.loadURL(startupErrorUrl(error));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: "Dayflow",
    icon: iconPath,
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#00000000", symbolColor: "#ffffff", height: 46 },
    transparent: false,
    fullscreen: false,
    backgroundColor: "#f5f7f5",
    autoHideMenuBar: true,
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  configureWindowSecurity(mainWindow, (url) => isAllowedRendererUrl(url, developmentUrl));
  mainWindow.webContents.on("did-finish-load", () => {
    closePromptPending = false;
    logWindow(`Renderer loaded: ${mainWindow?.webContents.getURL()}`);
  });
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key !== "F11") return;
    event.preventDefault();
    if (!input.isAutoRepeat) mainWindow.setFullScreen(!mainWindow.isFullScreen());
  });
  mainWindow.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    requestWindowClose();
  });
  mainWindow.once("ready-to-show", () => {
    mainWindow?.maximize();
    mainWindow?.show();
    setImmediate(() => logWindow(`Window state ready: maximized=${mainWindow?.isMaximized()} fullscreen=${mainWindow?.isFullScreen()}`));
  });
  void mainWindow.loadURL(appUrl);
  mainWindow.on("closed", () => { mainWindow = undefined; });
}

function configureWallpaperProtocol() {
  protocol.handle("dayflow-wallpaper", (request) => {
    const url = new URL(request.url);
    if ((request.method !== "GET" && request.method !== "HEAD") || url.hostname !== "current" || url.pathname !== "/media" || !activeWallpaperMedia?.available || !existsSync(activeWallpaperMedia.path)) {
      return new Response("Not found", { status: 404 });
    }
    return net.fetch(pathToFileURL(activeWallpaperMedia.path).toString(), { headers: request.headers });
  });
}

function configureMapProtocol() {
  protocol.handle("dayflow-map", (request) => {
    try {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
      const target = resolveMapResource(mapRoot, request.url);
      if (!target || !existsSync(target)) return new Response("Not found", { status: 404 });
      const stat = statSync(target);
      if (!stat.isFile()) return new Response("Not found", { status: 404 });
      const range = parseByteRange(request.headers.get("range"), stat.size);
      if (!range) return new Response("Range not satisfiable", { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
      const etag = `W/\"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}\"`;
      const headers = new Headers({
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-Length": String(range.end - range.start + 1),
        "Content-Type": mapContentType(target),
        ETag: etag,
      });
      if (range.partial) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${stat.size}`);
      const body = request.method === "HEAD" ? null : Readable.toWeb(createReadStream(target, { start: range.start, end: range.end }));
      return new Response(body, { status: range.partial ? 206 : 200, headers });
    } catch (error) {
      logWindow(`Map protocol error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
      return new Response("Map resource error", { status: 500 });
    }
  });
}

async function configureRendererProtocol() {
  if (developmentUrl) return;
  const workerPath = path.join(webRoot, "server", "index.js");
  rendererWorker = (await import(pathToFileURL(workerPath).href)).default;
  const clientRoot = path.resolve(webRoot, "client");
  protocol.handle("dayflow-app", async (request) => {
    const url = new URL(request.url);
    if (url.hostname !== "app" || (request.method !== "GET" && request.method !== "HEAD")) return new Response("Not found", { status: 404 });
    if (url.pathname.startsWith("/assets/")) {
      const target = path.resolve(clientRoot, `.${decodeURIComponent(url.pathname)}`);
      if (!isPathInside(clientRoot, target)) return new Response("Forbidden", { status: 403 });
      return net.fetch(pathToFileURL(target).href, { headers: request.headers });
    }
    const targetUrl = `http://dayflow.local${url.pathname}${url.search}`;
    const response = await rendererWorker.fetch(new Request(targetUrl, { method: request.method, headers: request.headers }), {}, {
      waitUntil() {},
      passThroughOnException() {},
    });
    const headers = new Headers(response.headers);
    headers.set("Content-Security-Policy", rendererContentSecurityPolicy);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  });
}

function configureDataProtocol() {
  protocol.handle("dayflow-asset", async (request) => {
    try {
      const url = new URL(request.url);
      const kind = url.hostname;
      const filename = decodeURIComponent(url.pathname.slice(1));
      if ((request.method !== "GET" && request.method !== "HEAD") || (kind !== "achievement" && kind !== "photo" && kind !== "cover") || !filename || filename.includes("/") || filename.includes("\\")) {
        return new Response("Not found", { status: 404 });
      }
      const previewVersion = url.searchParams.get("preview") || url.searchParams.get("thumbnail");
      const asset = await dataService.readAsset(kind, filename, ["1", "crop-v1", "crop-v2", "crop-v3", "crop-v4", "grid-v2"].includes(previewVersion));
      return new Response(asset.content, { headers: { "Content-Type": asset.contentType, "Cache-Control": asset.cacheControl } });
    } catch (error) {
      const status = errorCode(error) === "NOT_FOUND" ? 404 : 500;
      return new Response(status === 404 ? "Not found" : "Asset error", { status });
    }
  });
}

function ipcResult(operation) {
  return Promise.resolve().then(operation).then(
    (value) => ({ ok: true, value }),
    (error) => {
      const knownCodes = ["VALIDATION", "AUTHENTICATION", "RATE_LIMIT", "CONFLICT", "NOT_FOUND", "NETWORK", "INTERNAL", "FORBIDDEN"];
      const appCode = error && typeof error === "object" && typeof error.code === "string" && knownCodes.includes(error.code) ? error.code : null;
      const code = appCode || errorCode(error);
      if (code === "INTERNAL") logWindow(`Data IPC error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
      return { ok: false, code, error: error instanceof Error ? error.message : "Dayflow 数据操作失败" };
    },
  );
}

function collectDiagnostics() {
  let wallpaper;
  try {
    const source = currentWallpaperMedia();
    wallpaper = { available: source.available === true, sourceType: source.sourceType || "unknown", ...(source.reason ? { reason: source.reason } : {}) };
  } catch (error) {
    wallpaper = { available: false, sourceType: "error", reason: error instanceof Error ? error.message : "壁纸检测失败" };
  }
  return {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron || "unknown",
    chromiumVersion: process.versions.chrome || "unknown",
    platform: process.platform,
    architecture: process.arch,
    packaged: app.isPackaged,
    dataDir: activeDataDir,
    logsDir,
    backupsDir,
    backendMode: dataService?.mode || "local",
    storageEngine: dataService?.storageMode || "yaml",
    storageSource: dataService?.storageSource || "default",
    databasePath: dataService?.mode === "remote" ? "" : dataService?.databasePath || path.join(activeDataDir, "dayflow.sqlite3"),
    cloud: dataService ? (() => {
      const status = dataService.getStatus();
      return { endpoint: status.endpoint, connection: status.connection, lastError: status.lastError };
    })() : undefined,
    directWallpaperPlayback: true,
    appLockEnabled: hasPassword(appLockPath),
    wallpaper,
  };
}

function recentRuntimeLog(maximumLines = 120) {
  if (!existsSync(windowLogPath)) return [];
  try { return readFileSync(windowLogPath, "utf8").split(/\r?\n/).filter(Boolean).slice(-maximumLines); }
  catch { return ["无法读取运行日志"]; }
}

function configureDataIpc() {
  ipcMain.handle("dayflow:data-state", (event) => senderIsMain(event)
    ? ipcResult(async () => {
      const state = await dataService.readState();
      if (!initialDataReadLogged) {
        initialDataReadLogged = true;
        logWindow(`Data IPC ready: version=${state.version} mode=${dataService.mode}`);
      }
      return state;
    })
    : { ok: false, code: "FORBIDDEN", error: "无权读取 Dayflow 数据" });
  ipcMain.handle("dayflow:data-execute", (event, command) => senderIsMain(event)
    ? ipcResult(() => {
      if (command?.type === "settings.showLaunchCover" && command.enabled === false && hasPassword(appLockPath)) {
        const error = new Error("启用进入密码时必须保留启动封面");
        error.code = "VALIDATION";
        throw error;
      }
      return dataService.execute(command);
    })
    : { ok: false, code: "FORBIDDEN", error: "无权修改 Dayflow 数据" });
  unsubscribeData = dataService.subscribe((state) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("dayflow:data-state-changed", state);
  });
  unsubscribeCloudStatus = dataService.subscribeStatus((status) => {
    logWindow(`Cloud status: ${status.mode}/${status.connection}${status.lastError ? ` (${status.lastError})` : ""}`);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("dayflow:cloud-status-changed", status);
  });
}

function startControlServer() {
  controlServer = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.setTimeout(1_500, () => socket.destroy());
    socket.once("data", (message) => {
      if (message.length > 32 || message.trim() !== "close") {
        socket.end("invalid");
        return;
      }
      socket.end("closing", () => app.quit());
    });
  });
  controlServer.on("error", (error) => logWindow(`Control pipe error: ${error.message}`));
  controlServer.listen(controlPipe);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  safeRemoveFile(windowPidPath);
  writeFileSync(windowPidPath, String(process.pid), "utf8");
  app.setAppUserModelId("Dayflow.LocalPlanner");
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (runtimeReady) createWindow();
      else if (startupError) createStartupErrorWindow(startupError);
      return;
    }
    showMainWindow();
  });

  ipcMain.handle("dayflow:environment", (event) => senderIsMain(event) && mainWindow ? { maximized: mainWindow.isMaximized(), fullscreen: mainWindow.isFullScreen(), firstRun: firstRunVisible, lock: currentLockStatus(), backendMode: dataService?.mode || "local", platform: "desktop" } : null);
  ipcMain.handle("dayflow:lock-status", (event) => senderIsMain(event)
    ? ipcResult(() => currentLockStatus())
    : { ok: false, code: "FORBIDDEN", error: "无权读取锁定状态" });
  ipcMain.handle("dayflow:unlock", (event, password) => senderIsMain(event)
    ? ipcResult(() => unlockApp(password))
    : { ok: false, code: "FORBIDDEN", error: "无权解除应用锁定" });
  ipcMain.handle("dayflow:set-lock-password", (event, input) => senderIsMain(event)
    ? ipcResult(async () => {
      const status = updateLockPassword(input);
      if (status.enabled) {
        const current = dataService.getState();
        if (!current.settings.showLaunchCover) {
          await dataService.execute({ type: "settings.showLaunchCover", enabled: true, version: current.version });
        }
      }
      return currentLockStatus();
    })
    : { ok: false, code: "FORBIDDEN", error: "无权修改应用密码" });
  function cloudInput(input) {
    if (!input || typeof input !== "object" || typeof input.endpoint !== "string" || typeof input.token !== "string") {
      const error = new Error("云端连接参数无效");
      error.code = "VALIDATION";
      throw error;
    }
    return { endpoint: input.endpoint, token: input.token };
  }
  ipcMain.handle("dayflow:cloud-status", (event) => senderIsMain(event)
    ? ipcResult(() => dataService.getStatus())
    : { ok: false, code: "FORBIDDEN", error: "无权读取云端状态" });
  ipcMain.handle("dayflow:cloud-test", (event, input) => senderIsMain(event)
    ? ipcResult(() => dataService.testCloud(cloudInput(input)))
    : { ok: false, code: "FORBIDDEN", error: "无权测试云端连接" });
  ipcMain.handle("dayflow:cloud-configure", (event, input) => senderIsMain(event)
    ? ipcResult(() => dataService.configureCloud(cloudInput(input)))
    : { ok: false, code: "FORBIDDEN", error: "无权配置云端连接" });
  ipcMain.handle("dayflow:cloud-disconnect", (event) => senderIsMain(event)
    ? ipcResult(() => dataService.disconnectCloud())
    : { ok: false, code: "FORBIDDEN", error: "无权断开云端连接" });
  ipcMain.handle("dayflow:cloud-switch-local", (event) => senderIsMain(event)
    ? ipcResult(() => dataService.switchToLocal())
    : { ok: false, code: "FORBIDDEN", error: "无权切换数据模式" });
  ipcMain.handle("dayflow:cloud-retry", (event) => senderIsMain(event)
    ? ipcResult(() => dataService.retryCloud())
    : { ok: false, code: "FORBIDDEN", error: "无权重试云端连接" });
  ipcMain.handle("dayflow:diagnostics", (event) => senderIsMain(event)
    ? ipcResult(() => collectDiagnostics())
    : { ok: false, code: "FORBIDDEN", error: "无权读取运行诊断" });
  ipcMain.handle("dayflow:open-directory", (event, kind) => senderIsMain(event)
    ? ipcResult(async () => {
      const directories = { data: activeDataDir, logs: logsDir, backups: backupsDir, diagnostics: diagnosticsDir };
      if (!Object.hasOwn(directories, kind)) throw new Error("目录类型无效");
      const directory = directories[kind];
      mkdirSync(directory, { recursive: true });
      const error = await shell.openPath(directory);
      if (error) throw new Error(error);
      return true;
    })
    : { ok: false, code: "FORBIDDEN", error: "无权打开目录" });
  ipcMain.handle("dayflow:select-photo-directory", (event) => senderIsMain(event)
    ? ipcResult(async () => {
      const selected = await dialog.showOpenDialog(mainWindow, { title: "选择要导入的图片目录", properties: ["openDirectory"] });
      return selected.canceled ? null : selected.filePaths[0] || null;
    })
    : { ok: false, code: "FORBIDDEN", error: "无权选择目录" });
  ipcMain.handle("dayflow:export-diagnostics", (event) => senderIsMain(event)
    ? ipcResult(() => {
      mkdirSync(diagnosticsDir, { recursive: true });
      const filename = path.join(diagnosticsDir, `Dayflow-diagnostics-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
      writeFileSync(filename, `${JSON.stringify({ generatedAt: new Date().toISOString(), diagnostics: collectDiagnostics(), recentRuntimeLog: recentRuntimeLog() }, null, 2)}\n`, "utf8");
      shell.showItemInFolder(filename);
      return { path: filename };
    })
    : { ok: false, code: "FORBIDDEN", error: "无权导出运行诊断" });
  ipcMain.handle("dayflow:complete-first-run", (event) => senderIsMain(event)
    ? ipcResult(() => {
      completeFirstRun(preferencesPath);
      firstRunVisible = false;
      return true;
    })
    : { ok: false, code: "FORBIDDEN", error: "无权更新首次启动状态" });
  ipcMain.handle("dayflow:recovery-action", async (event, action) => {
    if (!senderIsMain(event, true) || !["restart", "logs", "data", "quit"].includes(action)) return false;
    if (action === "restart") {
      app.relaunch();
      app.quit();
      return true;
    }
    if (action === "quit") {
      app.quit();
      return true;
    }
    const directory = action === "logs" ? logsDir : activeDataDir;
    const error = await shell.openPath(existsSync(directory) ? directory : userDataRoot);
    if (error) logWindow(`Unable to open ${action} directory: ${error}`);
    return !error;
  });
  ipcMain.handle("dayflow:wallpaper-source", async (event) => {
    if (!senderIsMain(event)) return null;
    activeWallpaperMedia = currentWallpaperMedia();
    if (!activeWallpaperMedia.available) {
      logWindow(`Wallpaper file unavailable: ${activeWallpaperMedia.reason}`);
      return activeWallpaperMedia;
    }
    logWindow(`Wallpaper file ready for direct playback: ${activeWallpaperMedia.kind} screen=${activeWallpaperMedia.monitorId || "unknown"}`);
    return { available: true, kind: activeWallpaperMedia.kind, url: `dayflow-wallpaper://current/media?v=${encodeURIComponent(activeWallpaperMedia.revision)}` };
  });
  ipcMain.on("dayflow:wallpaper-playback-status", (event, status) => {
    if (senderIsMain(event) && (status === "ready" || status === "error")) logWindow(`Wallpaper direct playback: ${status}`);
  });
  ipcMain.handle("dayflow:respond-to-close", (event, input) => senderIsMain(event)
    ? ipcResult(async () => {
      if (!input || !["tray", "quit", "cancel"].includes(input.action) || typeof input.remember !== "boolean") {
        const error = new Error("关闭操作无效");
        error.code = "VALIDATION";
        throw error;
      }
      closePromptPending = false;
      if (input.action === "cancel") return true;
      if (input.remember) {
        const current = dataService.getState();
        await dataService.execute({ type: "settings.closeBehavior", behavior: input.action, version: current.version });
      }
      if (input.action === "tray") minimizeToTray();
      else quitDayflow();
      return true;
    })
    : { ok: false, code: "FORBIDDEN", error: "无权处理窗口关闭操作" });

  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    const configuredDataDir = process.env.DAYFLOW_DATA_DIR;
    let dataDir = configuredDataDir ? path.resolve(configuredDataDir) : path.join(userDataRoot, "data");
    let initializationKind = "configured";
    if (!configuredDataDir) {
      try {
        const initialization = initializeDataDirectory({
          targetDir: dataDir,
          migrationSourceDir: app.isPackaged ? null : path.join(root, "data"),
          defaultSourceDir: defaultDataDir,
        });
        dataDir = initialization.dataDir;
        initializationKind = initialization.kind;
        logWindow(`User data ${initialization.kind}: ${dataDir}`);
      } catch (error) {
        initializationKind = "unavailable";
        logWindow(`Local data unavailable: ${error instanceof Error ? error.stack || error.message : String(error)}`);
      }
    }
    activeDataDir = dataDir;
    firstRunVisible = shouldShowFirstRun(preferencesPath, initializationKind === "initialized");
    const cloudConfigStore = createCloudConfigStore({ userDataRoot, safeStorage });
    dataService = createDataBackendManager({
      localServiceOptions: {
        dataDir,
        backupRoot: backupsDir,
        imageProcessor,
        storageMode: process.env.DAYFLOW_STORAGE === "sqlite" || process.env.DAYFLOW_STORAGE === "yaml" ? process.env.DAYFLOW_STORAGE : undefined,
      },
      createLocalService: createDataService,
      createRemoteClient: (input) => createCloudBackend({
        ...input,
        // Chromium's network stack handles this server's TLS path; Node's fetch can be reset by middleboxes.
        fetchImpl: (url, init) => net.fetch(url, { ...init, bypassCustomProtocolHandlers: true }),
      }),
      cloudConfig: {
        read: () => cloudConfigStore.read(),
        write: (input) => cloudConfigStore.write(input),
        clear: () => cloudConfigStore.clear(),
      },
      logger: (line) => logWindow(line),
    });
    await dataService.start();
    logWindow(`Data backend: mode=${dataService.mode} connection=${dataService.getStatus().connection}`);
    if (hasPassword(appLockPath) && !dataService.getState().settings.showLaunchCover) {
      const current = dataService.getState();
      await dataService.execute({ type: "settings.showLaunchCover", enabled: true, version: current.version });
    }
    await configureRendererProtocol();
    configureMapProtocol();
    configureDataProtocol();
    configureDataIpc();
    configureWallpaperProtocol();
    startControlServer();
    runtimeReady = true;
    createWindow();
  }).catch((error) => {
    startupError = error;
    logWindow(`Startup failed: ${error instanceof Error ? error.stack || error.message : String(error)}`);
    createStartupErrorWindow(error);
  });
  app.on("activate", () => {
    if (mainWindow && !mainWindow.isDestroyed()) { showMainWindow(); return; }
    if (runtimeReady) createWindow();
    else if (startupError) createStartupErrorWindow(startupError);
  });
  app.on("before-quit", () => {
    isQuitting = true;
    closePromptPending = false;
    tray?.destroy();
    tray = undefined;
    unsubscribeData?.();
    unsubscribeData = null;
    unsubscribeCloudStatus?.();
    unsubscribeCloudStatus = null;
    dataService?.dispose();
    dataService = null;
    controlServer?.close();
    controlServer = null;
    safeRemoveFile(windowPidPath);
  });
  app.on("window-all-closed", () => app.quit());
  process.once("exit", () => safeRemoveFile(windowPidPath));
  process.on("uncaughtException", (error) => {
    logWindow(`Uncaught exception: ${error.stack || error.message}`);
    safeRemoveFile(windowPidPath);
    app.exit(1);
  });
  process.on("unhandledRejection", (error) => logWindow(`Unhandled rejection: ${error instanceof Error ? error.stack || error.message : String(error)}`));
}

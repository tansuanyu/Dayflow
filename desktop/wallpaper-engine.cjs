/* eslint-disable @typescript-eslint/no-require-imports -- Electron helper uses CommonJS */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { isPathInside } = require("./runtime-support.cjs");

const videoTypes = new Map([
  [".mp4", "video/mp4"],
  [".m4v", "video/mp4"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
  [".ogv", "video/ogg"],
]);
const imageTypes = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".bmp", "image/bmp"],
]);

function existingFile(candidates) {
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null;
}

function readSmallJson(filename, maximumBytes = 8 * 1024 * 1024) {
  const stats = fs.statSync(filename);
  if (!stats.isFile() || stats.size > maximumBytes) throw new Error("JSON file is too large");
  return JSON.parse(fs.readFileSync(filename, "utf8"));
}

function wallpaperEngineExecutable() {
  if (process.platform !== "win32") return null;
  try {
    const processPath = execFileSync("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(Get-Process -Name wallpaper64,wallpaper32 -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path)",
    ], { encoding: "utf8", timeout: 2_000, windowsHide: true }).trim();
    if (processPath && fs.existsSync(processPath)) return processPath;
  } catch { /* Wallpaper Engine may not be running; installation paths are checked next. */ }

  return existingFile([
    "C:\\Game\\Steam\\steamapps\\common\\wallpaper_engine\\wallpaper64.exe",
    "C:\\Game\\Steam\\steamapps\\common\\wallpaper_engine\\wallpaper32.exe",
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Steam", "steamapps", "common", "wallpaper_engine", "wallpaper64.exe"),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Steam", "steamapps", "common", "wallpaper_engine", "wallpaper64.exe"),
  ]);
}

function activeWallpapersFromConfig(executable) {
  if (!executable) return [];
  try {
    const config = readSmallJson(path.join(path.dirname(executable), "config.json"));
    const profile = Object.values(config).find((value) => value?.general?.wallpaperconfig?.selectedwallpapers);
    const selected = profile?.general?.wallpaperconfig?.selectedwallpapers;
    if (!selected || typeof selected !== "object") return [];
    return Object.entries(selected)
      .map(([monitorId, entry], configIndex) => {
        const screenNumber = Number.parseInt(monitorId.match(/(?:monitor|display)\D*(\d+)$/i)?.[1] || "", 10);
        return { monitorId, entry, configIndex, screenNumber: Number.isFinite(screenNumber) ? screenNumber : null };
      })
      .sort((left, right) => {
        if (left.screenNumber !== null && right.screenNumber !== null) return left.screenNumber - right.screenNumber || left.configIndex - right.configIndex;
        if (left.screenNumber !== null) return -1;
        if (right.screenNumber !== null) return 1;
        return left.configIndex - right.configIndex;
      })
      .map(({ monitorId, entry }) => ({ monitorId, file: typeof entry?.file === "string" ? path.normalize(entry.file) : null }))
      .filter((candidate) => candidate.file && fs.existsSync(candidate.file));
  } catch { return []; }
}

function activeWallpaperFromConfig(executable) {
  return activeWallpapersFromConfig(executable)[0]?.file || null;
}

function playableFile(filePath, visited = new Set()) {
  const normalizedPath = path.resolve(filePath);
  if (visited.has(normalizedPath)) return null;
  visited.add(normalizedPath);
  const extension = path.extname(filePath).toLowerCase();
  if (videoTypes.has(extension)) return { path: filePath, kind: "video", mimeType: videoTypes.get(extension) };
  if (imageTypes.has(extension)) return { path: filePath, kind: "image", mimeType: imageTypes.get(extension) };

  if (extension === ".json" && path.basename(filePath).toLowerCase() === "project.json") {
    try {
      const project = readSmallJson(filePath, 2 * 1024 * 1024);
      const projectRoot = path.dirname(filePath);
      const referencedFile = typeof project.file === "string" ? path.resolve(projectRoot, project.file) : null;
      if (referencedFile && isPathInside(projectRoot, referencedFile) && fs.existsSync(referencedFile)) return playableFile(referencedFile, visited);
    } catch { return null; }
  }
  return null;
}

function wallpaperMediaFromExecutable(executable) {
  if (!executable) return { available: false, sourceType: "unavailable", reason: "未找到 Wallpaper Engine 安装目录" };
  const candidates = activeWallpapersFromConfig(executable);
  if (!candidates.length) return { available: false, sourceType: "unavailable", reason: "无法读取 Wallpaper Engine 当前壁纸文件" };
  const unsupportedTypes = new Set();
  for (const candidate of candidates) {
    const media = playableFile(candidate.file);
    if (!media) {
      const extension = path.extname(candidate.file).toLowerCase();
      unsupportedTypes.add(extension === ".pkg" ? "scene" : extension === ".exe" ? "application" : "unsupported");
      continue;
    }
    try {
      const stats = fs.statSync(media.path);
      return { available: true, sourceType: "media", monitorId: candidate.monitorId, ...media, revision: `${stats.size}-${Math.round(stats.mtimeMs)}` };
    } catch { /* The source may disappear while Wallpaper Engine switches projects; try the next screen. */ }
  }
  if (unsupportedTypes.size === 1 && unsupportedTypes.has("scene")) return { available: false, sourceType: "scene", reason: "所有屏幕当前使用的都是 Scene 壁纸，无法读取为普通媒体文件" };
  if (unsupportedTypes.size === 1 && unsupportedTypes.has("application")) return { available: false, sourceType: "application", reason: "所有屏幕当前使用的都是 Application 壁纸，无法直接播放" };
  return { available: false, sourceType: "unsupported", reason: "所有屏幕的当前壁纸都不支持直接播放" };
}

function currentWallpaperMedia() {
  return wallpaperMediaFromExecutable(wallpaperEngineExecutable());
}

module.exports = { activeWallpaperFromConfig, activeWallpapersFromConfig, currentWallpaperMedia, playableFile, wallpaperEngineExecutable, wallpaperMediaFromExecutable };

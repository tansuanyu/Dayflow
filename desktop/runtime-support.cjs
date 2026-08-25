/* eslint-disable @typescript-eslint/no-require-imports -- Shared by Electron and Node launch helpers. */
const { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } = require("node:fs");
const path = require("node:path");

const defaultLogOptions = Object.freeze({ maxBytes: 2 * 1024 * 1024, backups: 4 });

function safeRemoveFile(filename) {
  try {
    rmSync(filename, { force: true });
    return true;
  } catch {
    return false;
  }
}

function rotateLogFile(filename, options = {}) {
  const maxBytes = options.maxBytes ?? defaultLogOptions.maxBytes;
  const backups = options.backups ?? defaultLogOptions.backups;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(backups) || backups < 1) return false;
  try {
    if (!existsSync(filename) || statSync(filename).size < maxBytes) return false;
    safeRemoveFile(`${filename}.${backups}`);
    for (let index = backups - 1; index >= 1; index -= 1) {
      const source = `${filename}.${index}`;
      if (existsSync(source)) renameSync(source, `${filename}.${index + 1}`);
    }
    renameSync(filename, `${filename}.1`);
    return true;
  } catch {
    return false;
  }
}

function appendRotatingLog(filename, message, options = {}) {
  try {
    mkdirSync(path.dirname(filename), { recursive: true });
    rotateLogFile(filename, options);
    appendFileSync(filename, message, "utf8");
    return true;
  } catch {
    return false;
  }
}

function isPathInside(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return Boolean(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** @param {string} value @param {string | null} [developmentUrl] */
function isAllowedRendererUrl(value, developmentUrl = null) {
  try {
    const target = new URL(value);
    if (developmentUrl) return target.origin === new URL(developmentUrl).origin;
    return target.protocol === "dayflow-app:" && target.hostname === "app";
  } catch {
    return false;
  }
}

function isSafeScreenPoint(point) {
  return Number.isFinite(point?.x)
    && Number.isFinite(point?.y)
    && Math.abs(point.x) <= 100_000
    && Math.abs(point.y) <= 100_000;
}

module.exports = {
  appendRotatingLog,
  defaultLogOptions,
  isAllowedRendererUrl,
  isPathInside,
  isSafeScreenPoint,
  rotateLogFile,
  safeRemoveFile,
};

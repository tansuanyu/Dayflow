/* eslint-disable @typescript-eslint/no-require-imports -- Electron preferences are shared by CommonJS tests and runtime. */
const { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const path = require("node:path");

function readPreferences(filename) {
  if (!existsSync(filename)) return null;
  try {
    const value = JSON.parse(readFileSync(filename, "utf8"));
    return value && typeof value.firstRunCompleted === "boolean" ? value : null;
  } catch {
    return null;
  }
}

function shouldShowFirstRun(filename, freshInstallation) {
  const preferences = readPreferences(filename);
  if (preferences) return !preferences.firstRunCompleted;
  if (freshInstallation !== true) return false;
  writeFirstRunState(filename, false);
  return true;
}

function writeFirstRunState(filename, completed) {
  mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}-${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ version: 1, firstRunCompleted: completed }, null, 2)}\n`, "utf8");
    renameSync(temporary, filename);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return true;
}

function completeFirstRun(filename) {
  return writeFirstRunState(filename, true);
}

module.exports = { completeFirstRun, readPreferences, shouldShowFirstRun };

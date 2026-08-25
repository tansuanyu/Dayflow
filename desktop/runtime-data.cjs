/* eslint-disable @typescript-eslint/no-require-imports -- Shared by Electron and Node migration scripts. */
const { cpSync, existsSync, mkdirSync, renameSync, rmSync } = require("node:fs");
const path = require("node:path");

const requiredFiles = ["tasks.yaml", "projects.yaml", "settings.yaml", "history.yaml", "achievements.yaml"];

function isInitializedDataDirectory(directory) {
  return requiredFiles.every((filename) => existsSync(path.join(directory, filename)));
}

function copyDataDirectory(source, target) {
  cpSync(source, target, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: (sourcePath) => {
      const relative = path.relative(source, sourcePath);
      const firstSegment = relative.split(path.sep)[0];
      return firstSegment !== "backups" && firstSegment !== "cache";
    },
  });
}

function initializeDataDirectory({ targetDir, migrationSourceDir, defaultSourceDir }) {
  const target = path.resolve(targetDir);
  if (existsSync(target)) {
    if (!isInitializedDataDirectory(target)) throw new Error(`Dayflow 用户数据目录不完整：${target}`);
    return { kind: "existing", dataDir: target, sourceDir: null };
  }

  const migrationSource = migrationSourceDir ? path.resolve(migrationSourceDir) : null;
  const defaultSource = path.resolve(defaultSourceDir);
  const source = migrationSource && isInitializedDataDirectory(migrationSource) ? migrationSource : defaultSource;
  if (!isInitializedDataDirectory(source)) throw new Error(`Dayflow 初始数据模板不完整：${source}`);

  mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.migrating-${process.pid}-${Date.now()}`;
  rmSync(temporary, { recursive: true, force: true });
  try {
    copyDataDirectory(source, temporary);
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
  return { kind: source === migrationSource ? "migrated" : "initialized", dataDir: target, sourceDir: source };
}

module.exports = { initializeDataDirectory, isInitializedDataDirectory, requiredFiles };

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import runtimeSupport from "../desktop/runtime-support.cjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const userDataRoot = process.env.APPDATA ? path.join(process.env.APPDATA, "Dayflow") : null;
if (!userDataRoot) throw new Error("Windows APPDATA 目录不可用");
const logsDir = path.join(userDataRoot, "logs");
const userDataDir = path.join(userDataRoot, "data");
mkdirSync(logsDir, { recursive: true });
const windowLogPath = path.join(logsDir, "dayflow-window.log");
const backgroundLogPath = path.join(logsDir, "dayflow-background.log");

function runNpm(script, extraEnvironment = {}) {
  runtimeSupport.rotateLogFile(backgroundLogPath);
  const log = openSync(backgroundLogPath, "a");
  try {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const result = spawnSync(npm, ["run", script], { cwd: root, stdio: ["ignore", log, log], windowsHide: true, shell: process.platform === "win32", env: { ...process.env, ...extraEnvironment } });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${script} 失败，请查看 dayflow-background.log`);
  } finally {
    closeSync(log);
  }
}

function electronExecutable() {
  const executable = path.join(root, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
  return existsSync(executable) ? executable : null;
}

function main() {
  if (process.platform !== "win32") throw new Error("独立窗口启动器目前仅支持 Windows");
  const electron = electronExecutable();
  if (!electron) throw new Error("Electron 运行文件缺失，请在项目目录执行 npm install 后重试");

  runNpm("migrate:data");
  runNpm("validate:data", { DAYFLOW_DATA_DIR: userDataDir });
  runNpm("build");

  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [path.join(root, "desktop", "main.cjs")], {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    env: environment,
  });
  child.unref();
  runtimeSupport.appendRotatingLog(windowLogPath, `${new Date().toISOString()} Dayflow source launcher started\n`);
}

try { main(); }
catch (error) {
  runtimeSupport.appendRotatingLog(windowLogPath, `${new Date().toISOString()} ${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exitCode = 1;
}

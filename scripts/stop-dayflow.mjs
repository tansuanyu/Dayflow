import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import runtimeSupport from "../desktop/runtime-support.cjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const userDataRoot = process.env.APPDATA ? path.join(process.env.APPDATA, "Dayflow") : null;
if (!userDataRoot) throw new Error("Windows APPDATA 目录不可用");
const controlPipe = `\\\\.\\pipe\\dayflow-desktop-${createHash("sha256").update(userDataRoot.toLowerCase()).digest("hex").slice(0, 12)}`;
const controlTokenPath = path.join(userDataRoot, "runtime", "control-token");
const pidPath = path.join(userDataRoot, "runtime", "dayflow-window.pid");
const electronExecutable = path.join(root, "node_modules", "electron", "dist", "electron.exe");

function closeThroughPipe() {
  return new Promise((resolve) => {
    const socket = createConnection(controlPipe);
    let settled = false;
    let response = "";
    let token = null;
    try { token = readFileSync(controlTokenPath, "utf8").trim() || null; } catch { token = null; }
    const finish = (closed) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(closed);
    };
    const parseClosed = (text) => {
      if (text.trim() === "closing") return true;
      try {
        const parsed = JSON.parse(text);
        return Boolean(parsed && parsed.ok && parsed.closing);
      } catch {
        return false;
      }
    };
    const timer = setTimeout(() => finish(false), 2_000);
    socket.once("connect", () => {
      if (token) socket.write(`${JSON.stringify({ op: "close", token })}\n`);
      else socket.write("close");
      socket.end();
    });
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => { response += chunk; });
    socket.once("close", () => finish(parseClosed(response)));
    socket.once("error", () => finish(false));
  });
}

function closeRecordedProcess() {
  let pid;
  try { pid = Number(readFileSync(pidPath, "utf8").trim()); }
  catch { return false; }
  if (!Number.isInteger(pid) || pid <= 0) return false;

  const found = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid} -ErrorAction Stop).Path`], { encoding: "utf8", windowsHide: true });
  if (found.status !== 0) {
    runtimeSupport.safeRemoveFile(pidPath);
    return false;
  }
  const reportedPath = found.stdout.trim();
  if (!reportedPath) {
    runtimeSupport.safeRemoveFile(pidPath);
    return false;
  }
  const processPath = path.resolve(reportedPath);
  const isDevelopmentElectron = processPath.toLowerCase() === path.resolve(electronExecutable).toLowerCase();
  const isInstalledDayflow = path.basename(processPath).toLowerCase() === "dayflow.exe";
  if (!isDevelopmentElectron && !isInstalledDayflow) {
    runtimeSupport.safeRemoveFile(pidPath);
    return false;
  }
  const stopped = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).status === 0;
  if (stopped) runtimeSupport.safeRemoveFile(pidPath);
  return stopped;
}

if (process.platform !== "win32") {
  console.error("[Dayflow] This stop helper currently supports Windows only.");
  process.exitCode = 1;
} else {
  let closed = await closeThroughPipe();
  if (!closed) closed = closeRecordedProcess();
  console.log(closed ? "[Dayflow] Dayflow 已退出。" : "[Dayflow] Dayflow 当前没有运行。");
}

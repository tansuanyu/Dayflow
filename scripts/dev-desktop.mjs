import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const developmentCandidates = ["http://localhost:3000", "http://127.0.0.1:3000"];
const electron = path.join(root, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");

async function waitForWeb(timeout = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    for (const candidate of developmentCandidates) {
      try {
        const response = await fetch(candidate, { signal: AbortSignal.timeout(1_000) });
        if (response.ok) return candidate;
      } catch { /* Development server is still starting. */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error("页面开发服务未能在 60 秒内启动");
}

if (!existsSync(electron)) throw new Error("Electron 运行文件缺失，请先执行 npm install");
const developmentUrl = await waitForWeb();
const environment = { ...process.env, DAYFLOW_DEV_URL: developmentUrl };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [path.join(root, "desktop", "main.cjs")], { cwd: root, stdio: "inherit", windowsHide: true, env: environment });
const stop = () => { if (!child.killed) child.kill(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
child.on("exit", (code) => process.exit(code ?? 0));

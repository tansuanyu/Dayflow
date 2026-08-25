import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import runtimeData from "../desktop/runtime-data.cjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appData = process.env.APPDATA;
if (!appData) throw new Error("Windows APPDATA 目录不可用");

const result = runtimeData.initializeDataDirectory({
  targetDir: path.join(appData, "Dayflow", "data"),
  migrationSourceDir: path.join(root, "data"),
  defaultSourceDir: path.join(root, "resources", "default-data"),
});

console.log(result.kind === "existing"
  ? `[Dayflow] 用户数据已存在，保持不变：${result.dataDir}`
  : `[Dayflow] 用户数据已${result.kind === "migrated" ? "迁移" : "初始化"}：${result.dataDir}`);

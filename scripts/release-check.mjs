import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const npmCli = process.env.npm_execpath;

if (!npmCli) throw new Error("npm CLI path is unavailable");

function run(label, args) {
  process.stdout.write(`\n[Dayflow] ${label}\n`);
  const result = spawnSync(process.execPath, [npmCli, ...args], { cwd: root, stdio: "inherit", windowsHide: true, shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("校验运行时数据", ["run", "validate:data"]);
run("TypeScript 类型检查", ["exec", "--", "tsc", "--noEmit"]);
run("代码规范检查", ["run", "lint"]);
run("自动化测试", ["test"]);
run("构建 Web 与 IPC", ["run", "build"]);
run("生成 Windows x64 安装包", ["exec", "--", "electron-builder", "--win", "nsis", "--x64"]);

const artifactName = `${packageJson.productName}-${packageJson.version}-Windows-x64-Setup.exe`;
const artifactPath = path.join(root, "release", artifactName);
const stats = statSync(artifactPath);
if (!stats.isFile() || stats.size < 1024 * 1024) throw new Error(`安装包无效：${artifactPath}`);
const digest = createHash("sha256").update(readFileSync(artifactPath)).digest("hex").toUpperCase();
const checksumPath = `${artifactPath}.sha256`;
writeFileSync(checksumPath, `${digest}  ${artifactName}\n`, "utf8");

process.stdout.write(`\n[Dayflow] 发布检查完成\n安装包：${artifactPath}\n大小：${(stats.size / 1024 / 1024).toFixed(2)} MB\nSHA-256：${digest}\n校验文件：${checksumPath}\n`);

import { spawnSync } from "node:child_process";
import process from "node:process";
const root = process.cwd();
const npmCli = process.env.npm_execpath;

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", windowsHide: true, shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!npmCli) throw new Error("npm CLI path is unavailable");
run(process.execPath, [npmCli, "run", "build:web"]);
run(process.execPath, [npmCli, "run", "build:ipc"]);
